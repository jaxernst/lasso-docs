// Larger samples for the the guide rows that say "every read": 400 reads per line, 40 clients in parallel, 10 reads each,
// each client with its own provider object. Local fakes only. Run: node many-reads.mjs   (about 3 minutes)
// Output: one line per setup with a count per outcome. many-reads-output.txt is the run cited by the guide.
import http from "node:http";
import { createPublicClient, fallback, http as viemHttp } from "viem";
import { mainnet } from "viem/chains";
import { Contract, FallbackProvider, FetchRequest, JsonRpcProvider } from "ethers";
import { ethers as e5 } from "ethers5";
import { firstAnswer } from "./first-answer.mjs";

const CLIENTS = 40, READS = 10, CAP_MS = 5000;
const HEAD = 0x100;
const REVERT = "0x08c379a0" + "20".padStart(64, "0") + "2".padStart(64, "0") + "6e6f".padEnd(64, "0");
const CALL_ERRORS = {
  revert: { code: 3, message: "execution reverted: no", data: REVERT },
  "revert-nodata": { code: -32000, message: "execution reverted" },
  "revert-custom": { code: 3, message: "execution reverted", data: "0x12345678" + "7".padStart(64, "0") },
};

async function fake(delay) {
  const f = { mode: "ok", calls: 0, held: new Set() };
  const server = http.createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c;
    const body = JSON.parse(b), list = Array.isArray(body) ? body : [body];
    f.calls += list.length;
    if (f.mode === "hang") { f.held.add(res); return; }
    if (f.mode === "reset") return req.socket.destroy();
    if (f.mode === "500") { res.writeHead(500); return res.end(); }
    if (f.mode === "429") { res.writeHead(429, { "retry-after": "1" }); return res.end(); }
    if (f.mode === "429-no-header") { res.writeHead(429); return res.end(); }
    const one = (r) => {
      const out = { jsonrpc: "2.0", id: r.id };
      if (f.mode === "rpc429") { out.error = { code: -32005, message: "rate limit exceeded" }; return out; }
      const h = f.mode === "behind" ? HEAD - 5 : HEAD;
      if (r.method === "eth_chainId") out.result = "0x1";
      else if (r.method === "net_version") out.result = "1";
      else if (r.method === "eth_blockNumber") out.result = "0x" + h.toString(16);
      else if (r.method === "eth_getBalance") out.result = "0x" + h.toString(16);
      else if (r.method === "eth_getTransactionReceipt") out.result = f.mode === "empty" ? null : receipt(r.params[0]);
      else if (r.method === "eth_call") { if (CALL_ERRORS[f.mode]) out.error = CALL_ERRORS[f.mode]; else out.result = "0x" + "1".padStart(64, "0"); }
      else out.error = { code: -32601, message: "method not found" };
      return out;
    };
    setTimeout(() => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(Array.isArray(body) ? list.map(one) : one(body))); }, delay);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  f.url = `http://127.0.0.1:${server.address().port}`;
  f.close = () => { for (const res of f.held) res.socket.destroy(); server.closeAllConnections(); server.close(); };
  return f;
}
const receipt = (hash) => ({
  transactionHash: hash, transactionIndex: "0x0", blockHash: "0x" + "ab".repeat(32), blockNumber: "0xfe",
  from: "0x" + "11".repeat(20), to: "0x" + "22".repeat(20), cumulativeGasUsed: "0x5208", gasUsed: "0x5208",
  effectiveGasPrice: "0x1", contractAddress: null, logs: [], logsBloom: "0x" + "00".repeat(256), status: "0x1", type: "0x2",
});

let seq = 0x1000;
const addr = () => "0x" + (seq++).toString(16).padStart(40, "0");
const hash = () => "0x" + (seq++).toString(16).padStart(64, "0");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs CLIENTS x READS reads against fresh fakes A (10 ms), B (40 ms), C (80 ms), with A in `mode` after setup.
// `setup(urls)` builds one client and returns { read, done? }; `judge(value, ms)` names a good answer's outcome.
async function run(label, mode, setup, judge, n = 3) {
  const fakes = [await fake(10), await fake(40), await fake(80)].slice(0, n);
  const urls = fakes.map((f) => f.url);
  const clients = [];
  for (let i = 0; i < CLIENTS; i++) clients.push(await setup(urls));
  for (const c of clients) await c.warm?.();
  fakes[0].mode = mode; fakes[0].calls = 0; fakes[1].calls = 0;
  const out = {}, add = (k) => (out[k] = (out[k] ?? 0) + 1);
  const t = Date.now();
  await Promise.all(clients.map(async (c) => {
    for (let k = 0; k < READS; k++) {
      const t0 = Date.now();
      const r = await Promise.race([
        c.read().then((v) => ({ v }), (e) => ({ e })),
        sleep(CAP_MS).then(() => ({ stuck: true })),
      ]);
      const ms = Date.now() - t0;
      if (r.stuck) add(`no answer in ${CAP_MS / 1000} s`);
      else if (r.e) add(`threw ${(r.e.shortMessage ?? r.e.message).slice(0, 40)}`);
      else add(judge(r.v, ms));
    }
  }));
  for (const c of clients) c.done?.();
  const reads = CLIENTS * READS;
  console.log(`${label} | A ${mode} | ${JSON.stringify(out)} | A ${(fakes[0].calls / reads).toFixed(1)}, B ${(fakes[1].calls / reads).toFixed(1)} requests per read | ${((Date.now() - t) / 1000).toFixed(0)} s`);
  fakes.forEach((f) => f.close());
}
const within = (limit) => (v, ms) => (BigInt(v.toString()) === BigInt(HEAD) ? (ms <= limit ? `right within ${limit} ms` : `right, slower than ${limit} ms`) : `wrong ${v}`);

console.log(`${new Date().toISOString().slice(0, 10)}, node ${process.version}, viem 2.58.15, ethers 6.18.0, ethers 5.8.0; ${CLIENTS * READS} reads per line (${CLIENTS} clients in parallel, ${READS} reads each)`);

// viem, two URLs, as the page builds it.
console.log("\n# viem: fallback([http(A, { timeout: 2_000 }), http(B, { timeout: 2_000 })])");
const viemSetup = (urls) => {
  const c = createPublicClient({ chain: mainnet, transport: fallback(urls.map((u) => viemHttp(u, { timeout: 2_000 }))) });
  return { warm: () => c.getBalance({ address: addr() }), read: () => c.getBalance({ address: addr() }) };
};
await run("viem", "hang", viemSetup, within(2600), 2);
for (const mode of ["500", "reset", "429", "rpc429"]) await run("viem", mode, viemSetup, within(500), 2);

// The firstAnswer wrapper, as the page builds it.
console.log("\n# ethers v6, two URLs, firstAnswer() with make() from the guide");
const make = (url) => { const req = new FetchRequest(url); req.setThrottleParams({ maxAttempts: 1 }); return new JsonRpcProvider(req, 1, { staticNetwork: true }); };
const faSetup = (urls) => { const ps = urls.map(make); return { read: () => firstAnswer(ps, (p) => p.getBalance(addr())), done: () => ps.forEach((p) => p.destroy()) }; };
await run("firstAnswer getBalance", "hang", faSetup, within(2600), 2);
for (const mode of ["500", "reset", "429", "rpc429"]) await run("firstAnswer getBalance", mode, faSetup, within(500), 2);
const ABI = ["function f() view returns (uint256)"];
const faCall = (urls) => { const ps = urls.map(make); return { read: () => firstAnswer(ps, (p) => new Contract("0x" + "33".repeat(20), ABI, p).f()), done: () => ps.forEach((p) => p.destroy()) }; };
await run("firstAnswer contract read", "rpc429", faCall, (v, ms) => (v === 1n ? (ms <= 500 ? "right within 500 ms" : "right, slower than 500 ms") : `wrong ${v}`), 2);
for (const mode of ["revert", "revert-nodata", "revert-custom"]) await run("firstAnswer contract read", mode, faCall, (v) => `answered ${v} (should have thrown)`, 2);

// ethers v6, three URLs, as the page builds them.
console.log("\n# ethers v6, three URLs: FallbackProvider of JsonRpcProvider(url, 1, { staticNetwork: true })");
const v6Setup = (opts = {}) => (urls) => {
  const backends = urls.map((u) => {
    if (!opts.maxAttempts) return new JsonRpcProvider(u, 1, { staticNetwork: true });
    const req = new FetchRequest(u); req.setThrottleParams({ maxAttempts: opts.maxAttempts });
    return new JsonRpcProvider(req, 1, { staticNetwork: true });
  });
  const fp = new FallbackProvider(backends, 1);
  return { warm: () => fp.getBlockNumber(), read: () => fp.getBalance(addr()), done: () => fp.destroy() };
};
for (const mode of ["hang", "500", "reset", "429", "429-no-header", "behind"]) await run("v6 three", mode, v6Setup(), within(600));
await run("v6 three, maxAttempts: 1", "429", v6Setup({ maxAttempts: 1 }), within(600));
const v6Receipts = (urls) => {
  const fp = new FallbackProvider(urls.map((u) => new JsonRpcProvider(u, 1, { staticNetwork: true })), 1);
  return { warm: () => fp.getBlockNumber(), read: () => fp.getTransactionReceipt(hash()).then((r) => (r ? HEAD : "null")), done: () => fp.destroy() };
};
await run("v6 three getTransactionReceipt", "empty", v6Receipts, (v, ms) => (v === "null" ? "null receipt" : within(600)(v, ms)));

// ethers v5, StaticJsonRpcProvider backends.
console.log("\n# ethers v5: FallbackProvider of StaticJsonRpcProvider(url, 1)");
const v5Two = (urls) => {
  const fp = new e5.providers.FallbackProvider(urls.slice(0, 2).map((u, i) => ({ provider: new e5.providers.StaticJsonRpcProvider(u, 1), priority: i + 1, weight: 1 })));
  return { warm: () => fp.getBlockNumber(), read: () => fp.getBalance(addr()) };
};
const v5Three = (urls) => {
  const fp = new e5.providers.FallbackProvider(urls.map((u) => new e5.providers.StaticJsonRpcProvider(u, 1)));
  return { warm: () => fp.getBlockNumber(), read: () => fp.getBalance(addr()) };
};
for (const mode of ["hang", "500"]) await run("v5 two, A first", mode, v5Two, within(1500), 2);
for (const mode of ["hang", "500"]) await run("v5 three", mode, v5Three, within(1500));

// The cause of the v5 two-URL hang: the 750 ms stall timer can fire up to 1 ms early by Date.now(), so A still counts
// as in flight, B is never started, and A's staller is already gone. Delaying only 750 ms timers by 2 ms removes it.
console.log("\n# ethers v5, A hangs, with every 750 ms timer delayed by 2 ms");
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms === 750 ? 752 : ms, ...args);
await run("v5 two, A first, stall timer +2 ms", "hang", v5Two, within(1500), 2);
await run("v5 three, stall timer +2 ms", "hang", v5Three, within(1500));
globalThis.setTimeout = realSetTimeout;
let early = 0;
await Promise.all([...Array(400)].map(async (_, i) => { await sleep(i % 50); const s = Date.now(); await sleep(750); if (Date.now() - s < 750) early++; }));
console.log(`plain Node check: setTimeout(750) fired before 750 ms by Date.now() in ${early} of 400 tries`);
process.exit(0);
