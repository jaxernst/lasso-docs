// Reproduces every row of the guide against local fake providers and prints PASS or FAIL for each.
// No outside endpoints. Run: npm ci --ignore-scripts && node rerun.mjs   (about 7 minutes)
// Optional: node rerun.mjs viem   (or e6-2, e6-3, e6-wait, two-url, e5; comma-separated) to run some groups.
import http from "node:http";
import { createPublicClient, fallback, http as viemHttp } from "viem";
import { mainnet } from "viem/chains";
import { FallbackProvider, FetchRequest, JsonRpcProvider, Contract } from "ethers";
import { ethers as e5 } from "ethers5";
import { firstAnswer } from "./first-answer.mjs";

// ---------- fake providers ----------
// Each fake answers like a node at block 256 (0x100), after a fixed delay. Its balance for any address is the block height,
// so an answer from a node that is behind is visibly old. With chain.moving set, the head advances once a second
// (each fake sees a block lagMs after it is made) and balances become 1000 x height, so they change every block.
const HEAD = 0x100;
const chain = { moving: false, t0: 0, txs: new Map() }; // txs: hash -> block it is mined in
const hex = (n) => "0x" + n.toString(16);
const FROM = "0x" + "11".repeat(20), TO = "0x" + "22".repeat(20);
const blockHash = (n) => "0x" + n.toString(16).padStart(64, "a");
const RECEIPT = (hash, bn = 0xfe) => ({
  transactionHash: hash, transactionIndex: "0x0", blockHash: blockHash(bn), blockNumber: hex(bn),
  from: FROM, to: TO, cumulativeGasUsed: "0x5208", gasUsed: "0x5208",
  effectiveGasPrice: "0x1", contractAddress: null, logs: [], logsBloom: "0x" + "00".repeat(256), status: "0x1", type: "0x2",
});
const TX = (hash, bn) => ({
  hash, type: "0x2", blockHash: bn == null ? null : blockHash(bn), blockNumber: bn == null ? null : hex(bn),
  transactionIndex: bn == null ? null : "0x0", from: FROM, to: TO, value: "0x0", nonce: "0x5", gas: "0x5208",
  maxFeePerGas: "0x2", maxPriorityFeePerGas: "0x1", gasPrice: "0x2", input: "0x", chainId: "0x1", accessList: [],
  r: "0x" + "1".padStart(64, "0"), s: "0x" + "2".padStart(64, "0"), yParity: "0x0", v: "0x0",
});
const REVERT = "0x08c379a0" + "20".padStart(64, "0") + "2".padStart(64, "0") + "6e6f".padEnd(64, "0"); // Error("no")
const CUSTOM = "0x12345678" + "7".padStart(64, "0"); // a custom error with one uint argument
const CALL_ERRORS = {
  revert: { code: 3, message: "execution reverted: no", data: REVERT },
  "revert-nodata": { code: -32000, message: "execution reverted" },
  "revert-custom": { code: 3, message: "execution reverted", data: CUSTOM },
};

function fake(name, port, delay, lagMs = 0) {
  let mode = "ok";
  const calls = [];
  const firstParams = [];
  const held = new Set();
  const height = () => {
    const h = chain.moving ? HEAD + Math.floor((Date.now() - chain.t0 - lagMs) / 1000) : HEAD;
    return mode === "behind" ? h - 5 : h;
  };
  const handler = async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    const list = Array.isArray(body) ? body : [body];
    calls.push(...list.map((r) => r.method));
    firstParams.push(...list.map((r) => r.params?.[0]));
    if (mode === "hang") { held.add(res); res.on("close", () => held.delete(res)); return; }
    if (mode === "reset") return req.socket.destroy();
    if (mode === "500") { res.writeHead(500); return res.end("server error"); }
    if (mode === "429") { res.writeHead(429, { "retry-after": "1" }); return res.end("rate limited"); }
    if (mode === "429-no-header") { res.writeHead(429); return res.end("rate limited"); }
    const h = height();
    const one = (r) => {
      const out = { jsonrpc: "2.0", id: r.id };
      if (mode === "rpc429") { out.error = { code: -32005, message: "rate limit exceeded" }; return out; } // inside HTTP 200
      const mined = chain.txs.has(r.params?.[0]) ? chain.txs.get(r.params[0]) : 0xfe;
      switch (r.method) {
        case "eth_chainId": out.result = "0x1"; break;
        case "net_version": out.result = "1"; break;
        case "net_listening": out.result = true; break;
        case "eth_blockNumber": out.result = hex(h); break;
        case "eth_getBalance": out.result = hex(chain.moving ? h * 1000 : h); break;
        case "eth_getTransactionByHash": out.result = TX(r.params[0], h >= mined ? mined : null); break;
        case "eth_getTransactionReceipt": out.result = mode === "empty" || h < mined ? null : RECEIPT(r.params[0], mined); break;
        case "eth_call":
          if (CALL_ERRORS[mode]) out.error = CALL_ERRORS[mode];
          else out.result = "0x" + "1".padStart(64, "0");
          break;
        default: out.error = { code: -32601, message: "method not found" };
      }
      return out;
    };
    setTimeout(() => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(Array.isArray(body) ? list.map(one) : one(body)));
    }, delay);
  };
  let server = null;
  const listen = () => new Promise((resolve) => { server = http.createServer(handler); server.listen(port, "127.0.0.1", resolve); });
  const self = {
    name, url: `http://127.0.0.1:${port}`, calls, height,
    // Without a method, counts everything but net_listening: viem's rank pings keep running after its test ends.
    count: (method) => calls.filter((m) => (method ? m === method : m !== "net_listening")).length,
    // Requests for these addresses only, so a retry left over from an earlier row isn't counted.
    countFor: (addrs) => firstParams.filter((p) => addrs.includes(p)).length,
    // "down" means nothing is listening: the connection is refused.
    async set(m) {
      if (m === "down" && server) { await new Promise((r) => { server.close(r); server.closeAllConnections(); }); server = null; }
      if (m !== "down" && !server) await listen();
      mode = m;
    },
    release() { for (const res of held) res.socket.destroy(); held.clear(); },
  };
  return self;
}

// A is the fastest, as a first choice usually is, so latency ranking puts it first.
// C sees each new block 250 ms after A and B, which only matters while chain.moving is set.
const A = fake("A", 47101, 10), B = fake("B", 47102, 40), C = fake("C", 47103, 80, 250);
const ALL = [A, B, C];
// Stands in for A in the 429-without-Retry-After rows. ethers keeps retrying those reads in the background for minutes
// after the row ends, so they get a fake of their own and can't reach A in a later row.
const N = fake("N", 47106, 10);
async function reset() { chain.moving = false; for (const f of ALL) { f.release(); await f.set("ok"); f.calls.length = 0; } await sleep(20); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portFree = (port) => new Promise((resolve) => {
  const s = http.createServer().once("error", () => resolve(false)).listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
});

// Resolves to { ok, ms } | { err, ms } | { stuck: true, ms }; never rejects.
async function timed(p, capMs) {
  const t = Date.now();
  const r = await Promise.race([
    p.then((v) => ({ ok: v }), (e) => ({ err: e.shortMessage || e.code || e.message })),
    sleep(capMs).then(() => ({ stuck: true })),
  ]);
  return { ...r, ms: Date.now() - t };
}
let addrSeq = 0x1000;
const addr = () => "0x" + (addrSeq++).toString(16).padStart(40, "0"); // distinct: ethers v6 reuses identical requests for 250 ms
const hash = () => "0x" + (addrSeq++).toString(16).padStart(64, "0");

// ---------- reporting ----------
const results = [];
function check(id, claim, pass, detail) {
  results.push({ id, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${id}  ${claim}\n      ${detail}`);
}
const fmt = (r) => (r.ok !== undefined ? `answered ${r.ok}` : r.err ? `threw "${r.err}"` : "no answer") + ` in ${r.ms} ms`;

// ---------- client builders ----------
const viemClient = (fakes, { timeout, rank } = {}) => createPublicClient({
  chain: mainnet,
  transport: fallback(fakes.map((f) => viemHttp(f.url, timeout ? { timeout } : {})), rank ? { rank } : {}),
});
const backend6 = (f, { staticNetwork = true, maxAttempts } = {}) => {
  let conn = f.url;
  if (maxAttempts) { conn = new FetchRequest(f.url); conn.setThrottleParams({ maxAttempts }); }
  return staticNetwork ? new JsonRpcProvider(conn, 1, { staticNetwork: true }) : new JsonRpcProvider(conn);
};
const fallback6 = (fakes, opts) => new FallbackProvider(fakes.map((f) => backend6(f, opts)), 1);
const fallback5 = (fakes, { staticNetwork }) => new e5.providers.FallbackProvider(
  fakes.map((f) => (staticNetwork ? new e5.providers.StaticJsonRpcProvider(f.url, 1) : new e5.providers.JsonRpcProvider(f.url))),
);

// ---------- viem ----------
async function viemRows() {
  console.log("\n== viem 2.58.15, fallback([http(A), http(B)]) ==");
  await reset();
  {
    const c = viemClient([A, B]); await c.getBalance({ address: addr() });
    await A.set("hang");
    const r = [await timed(c.getBalance({ address: addr() }), 15000), await timed(c.getBalance({ address: addr() }), 15000)];
    check("viem-hang-default", "A hangs: every read waits the 10 s http timeout, then B answers",
      r.every((x) => x.ok === BigInt(HEAD) && x.ms >= 9900 && x.ms < 11000), r.map(fmt).join("; "));
  }
  await reset();
  {
    const c = viemClient([A, B], { timeout: 2000 }); await c.getBalance({ address: addr() });
    await A.set("hang");
    const r = [await timed(c.getBalance({ address: addr() }), 5000), await timed(c.getBalance({ address: addr() }), 5000)];
    check("viem-hang-timeout", "A hangs, http(url, { timeout: 2_000 }): every read waits about 2 s, then B answers",
      r.every((x) => x.ok === BigInt(HEAD) && x.ms >= 1900 && x.ms < 2600), r.map(fmt).join("; "));
  }
  await reset();
  {
    const c = viemClient([A, B], { rank: true }); await c.getBalance({ address: addr() });
    await A.set("hang");
    const first = await timed(c.getBalance({ address: addr() }), 15000);
    await sleep(4500);
    const later = await timed(c.getBalance({ address: addr() }), 15000);
    check("viem-hang-rank", "A hangs, rank: true: the first read waits 10 s; after a ranking round B goes first",
      first.ms >= 9900 && later.ok === BigInt(HEAD) && later.ms < 500, `first ${fmt(first)}; after ranking ${fmt(later)}`);
  }
  for (const [mode, id, what] of [["500", "viem-500", "HTTP 500"], ["reset", "viem-reset", "connection reset"], ["429", "viem-429", "HTTP 429"], ["rpc429", "viem-rpc429", "a rate-limit error inside HTTP 200"]]) {
    await reset();
    const c = viemClient([A, B]); await c.getBalance({ address: addr() });
    await A.set(mode); A.calls.length = 0; B.calls.length = 0;
    const r = await timed(c.getBalance({ address: addr() }), 5000);
    check(id, `A returns ${what}: B answers at once, one extra call`,
      r.ok === BigInt(HEAD) && r.ms < 500 && A.count("eth_getBalance") <= 1 && B.count("eth_getBalance") === 1,
      `${fmt(r)}; A got ${A.count("eth_getBalance")}, B got ${B.count("eth_getBalance")}`);
  }
  await reset();
  {
    const c = viemClient([A, B]); await c.getBalance({ address: addr() });
    await A.set("rpc429"); A.calls.length = 0; B.calls.length = 0;
    const r = await timed(c.readContract({ address: TO, abi: [{ type: "function", name: "f", inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" }], functionName: "f" }), 5000);
    check("viem-rpc429-call", "A returns a rate-limit error inside HTTP 200 for a contract read: B answers at once, one extra call",
      r.ok === 1n && r.ms < 500 && A.count("eth_call") === 1 && B.count("eth_call") === 1, `${fmt(r)}; A got ${A.count("eth_call")}, B got ${B.count("eth_call")}`);
  }
  await reset();
  {
    const c = viemClient([A, B], { timeout: 2000 }); await c.getBalance({ address: addr() });
    await A.set("hang"); await B.set("500"); A.calls.length = 0; B.calls.length = 0;
    const r = await timed(c.getBalance({ address: addr() }), 20000);
    check("viem-all-fail", "every URL fails (A hangs, B returns 500), timeout 2 s: viem tries the list 4 times, so the read throws after about 9 s",
      r.err !== undefined && r.ms > 7000 && r.ms < 12000 && A.count("eth_getBalance") === 4 && B.count("eth_getBalance") === 4,
      `${fmt(r)}; A got ${A.count("eth_getBalance")}, B got ${B.count("eth_getBalance")}`);
  }
  await reset();
  {
    const c = viemClient([A, B]); await A.set("behind"); B.calls.length = 0;
    const r = await timed(c.getBalance({ address: addr() }), 5000);
    check("viem-behind", "A is 5 blocks behind: its old answer is returned and B is never asked",
      r.ok === BigInt(HEAD - 5) && B.count() === 0, `${fmt(r)} (current is ${HEAD}); B got ${B.count()} calls`);
  }
  await reset();
  {
    // the guide's example is rank-ping-example.mjs, unchanged, with its own URLs: these two fakes serve them.
    // They are separate from A and B because viem 2 can't stop ranking pings, which would reach later rows.
    const busy = [];
    for (const port of [8545, 8546]) if (!(await portFree(port))) busy.push(port);
    if (busy.length) {
      check("viem-behind-rankping", "the page's rank.ping example as printed", false, `port ${busy.join(" and ")} in use: stop your local node and run again`);
    } else {
    const D = fake("D", 8545, 10), E = fake("E", 8546, 40);
    await D.set("behind"); await E.set("ok");
    const { client } = await import("./rank-ping-example.mjs");
    await sleep(1000); // one ranking round
    const r = []; for (let i = 0; i < 5; i++) r.push(await timed(client.getBalance({ address: addr() }), 5000));
    await sleep(4200);
    const pings = D.count("eth_blockNumber");
    check("viem-behind-rankping", "first URL 5 blocks behind, the page's rank.ping example as printed: after one ranking round every read is current; one eth_blockNumber per URL per 4 s",
      r.every((x) => x.ok === BigInt(HEAD)) && pings === 2, `${r.filter((x) => x.ok === BigInt(HEAD)).length}/5 current; the behind URL got ${pings} eth_blockNumber in about 5 s`);
    }
  }
  await reset();
  {
    const c = viemClient([A, B]); await A.set("empty"); B.calls.length = 0;
    const r = await timed(c.getTransactionReceipt({ hash: hash() }), 5000);
    check("viem-empty", "A returns null for a mined receipt: the app gets 'not found' and B is never asked",
      r.err !== undefined && /could not be found|not found/i.test(r.err) && B.count() === 0, `${fmt(r)}; B got ${B.count()} calls`);
  }
  await reset();
  {
    await A.set("down");
    const c = viemClient([A, B]);
    const down = [];
    for (let i = 0; i < 3; i++) down.push(await timed(c.getBalance({ address: addr() }), 5000));
    await A.set("ok"); A.calls.length = 0;
    const back = await timed(c.getBalance({ address: addr() }), 5000);
    check("viem-down-at-start", "A refuses connections at start-up: reads go to B; A is used again as soon as it is back",
      down.every((x) => x.ok === BigInt(HEAD) && x.ms < 500) && back.ok === BigInt(HEAD) && A.count("eth_getBalance") === 1,
      `while down: ${down.map(fmt).join("; ")}; after A is back, A got ${A.count("eth_getBalance")} of 1 read`);
  }
}

// ---------- ethers v6, two providers ----------
async function e6TwoRows() {
  console.log("\n== ethers 6.18.0, two providers, staticNetwork: true, default quorum (1) ==");
  await reset();
  {
    // priority puts A first; with equal priority ethers picks at random and about half the reads go to A first
    const fp = new FallbackProvider([{ provider: backend6(A), priority: 1 }, { provider: backend6(B), priority: 2 }], 1);
    await fp.getBlockNumber();
    await A.set("hang"); B.calls.length = 0;
    const r = [await timed(fp.getBalance(addr()), 5000), await timed(fp.getBalance(addr()), 5000)];
    check("e6-2-hang", "A hangs: a read that goes to A first gets no answer, though B is started and answers (#5248)",
      r.every((x) => x.stuck) && B.count("eth_getBalance") === 2, `${r.map(fmt).join("; ")}; B got ${B.count("eth_getBalance")} calls and answered each`);
    fp.destroy();
  }
  await reset();
  {
    const fp = fallback6([A, B]); await fp.getBlockNumber();
    await A.set("hang");
    const r = []; for (let i = 0; i < 12; i++) r.push(await timed(fp.getBalance(addr()), 1000));
    const stuck = r.filter((x) => x.stuck).length;
    check("e6-2-hang-random", "A hangs, equal priority: ethers picks the first backend at random, so some reads get stuck and some answer",
      stuck >= 1 && stuck <= 11, `${stuck} of 12 reads stuck past 1 s, ${12 - stuck} answered`);
    fp.destroy();
  }
  await reset();
  {
    const cut = new FetchRequest(A.url); cut.timeout = 2000;
    const fp = new FallbackProvider([
      { provider: new JsonRpcProvider(cut, 1, { staticNetwork: true }), priority: 1 },
      { provider: backend6(B), priority: 2 },
    ], 1);
    await fp.getBlockNumber();
    await A.set("hang");
    const r = await timed(fp.getBalance(addr()), 5000);
    check("e6-2-hang-timeout", "A hangs, A's FetchRequest timeout 2 s: the read throws A's timeout after 2 s, not B's answer",
      r.err !== undefined && /timeout/i.test(r.err) && r.ms >= 1900 && r.ms < 2600 && B.count("eth_getBalance") === 1,
      `${fmt(r)}; B got ${B.count("eth_getBalance")} call`);
    fp.destroy();
  }
  for (const [mode, id, what] of [["500", "e6-2-500", "HTTP 500"], ["reset", "e6-2-reset", "connection reset"]]) {
    await reset();
    const fp = new FallbackProvider([{ provider: backend6(A), priority: 1 }, { provider: backend6(B), priority: 2 }], 1);
    await fp.getBlockNumber();
    await A.set(mode); B.calls.length = 0;
    const r = await timed(fp.getBalance(addr()), 5000);
    check(id, `A returns ${what}: the read throws at once and B is never asked (#5248)`,
      r.err !== undefined && r.ms < 300 && B.count() === 0, `${fmt(r)}; B got ${B.count()} calls`);
    fp.destroy();
  }
  for (const [mode, id, what, opts] of [
    ["429", "e6-2-429", "429 with Retry-After: 1", {}],
    ["429", "e6-2-429-1attempt", "429, maxAttempts: 1", { maxAttempts: 1 }],
  ]) {
    await reset();
    const fp = new FallbackProvider([{ provider: backend6(A, opts), priority: 1 }, { provider: backend6(B), priority: 2 }], 1);
    await fp.getBlockNumber();
    await A.set(mode); A.calls.length = 0; B.calls.length = 0;
    const r = await timed(fp.getBalance(addr()), 5000);
    check(id, `A returns ${what}: the read throws and B is never asked`,
      r.err !== undefined && B.count() === 0, `${fmt(r)}; A got ${A.count()} requests, B got ${B.count()}`);
    fp.destroy();
  }
  for (const [id, what, opts] of [
    ["e6-2-429-noheader", "A returns 429 with no Retry-After: ethers keeps retrying with backoff; no answer after 8 s; B is started and ignored", {}],
    ["e6-2-429-noheader-1attempt", "same, maxAttempts: 1: the read throws at once and B is never asked", { maxAttempts: 1 }],
  ]) {
    await reset();
    await N.set("ok");
    const fp = new FallbackProvider([{ provider: backend6(N, opts), priority: 1 }, { provider: backend6(B), priority: 2 }], 1);
    await fp.getBlockNumber();
    await N.set("429-no-header"); N.calls.length = 0; B.calls.length = 0;
    const r = await timed(fp.getBalance(addr()), opts.maxAttempts ? 3000 : 8000);
    const pass = opts.maxAttempts ? r.err !== undefined && r.ms < 300 && B.count() === 0 : r.stuck === true && N.count() >= 2;
    check(id, what, pass, `${fmt(r)}; A got ${N.count()} requests, B got ${B.count()}`);
    fp.destroy();
  }
  await reset();
  {
    const fp = fallback6([A, B]); await fp.getBlockNumber(); await A.set("behind");
    const r = []; for (let i = 0; i < 20; i++) r.push(await timed(fp.getBalance(addr()), 3000));
    const old = r.filter((x) => x.ok === BigInt(HEAD - 5)).length, cur = r.filter((x) => x.ok === BigInt(HEAD)).length;
    check("e6-2-behind", "A is 5 blocks behind: reads that pick A return its old answer",
      old > 0 && old + cur === 20, `${old} of 20 reads old, ${cur} current`);
    fp.destroy();
  }
  await reset();
  {
    const fp = fallback6([A, B]); await fp.getBlockNumber(); await A.set("empty");
    const r = []; for (let i = 0; i < 20; i++) r.push(await timed(fp.getTransactionReceipt(hash()), 3000));
    const nulls = r.filter((x) => x.ok === null).length, found = r.filter((x) => x.ok && x.ok.blockNumber === 0xfe).length;
    check("e6-2-empty", "A returns null for a mined receipt: reads that pick A return null",
      nulls > 0 && nulls + found === 20, `${nulls} of 20 reads null, ${found} found`);
    fp.destroy();
  }
  await reset();
  {
    const fp = new FallbackProvider([backend6(A), backend6(B)], 1, { quorum: 2 }); await fp.getBlockNumber();
    await A.set("behind");
    const behind = await timed(fp.getBalance(addr()), 3000);
    await A.set("500");
    const err = await timed(fp.getBalance(addr()), 3000);
    check("e6-2-quorum2", "quorum: 2 with two providers: a behind A makes the read throw instead of answering old; so does a 500",
      behind.err !== undefined && err.err !== undefined, `A behind: ${fmt(behind)}; A 500: ${fmt(err)}`);
    fp.destroy();
  }
  await reset();
  {
    await A.set("down");
    const fp = fallback6([A, B]); const first = await timed(fp.getBlockNumber(), 5000);
    await A.set("ok");
    const ads = [...Array(11)].map(addr);
    const r = []; for (let i = 0; i < 10; i++) r.push(await timed(fp.getBalance(ads[i]), 3000));
    await B.set("500");
    const afterB = await timed(fp.getBalance(ads[10]), 3000);
    check("e6-2-down-at-start", "A down at start-up: A is never used again, so when B fails the read fails",
      first.ok !== undefined && r.every((x) => x.ok === BigInt(HEAD)) && A.countFor(ads) === 0 && afterB.err !== undefined,
      `start ${fmt(first)}; 10 reads after A is back: A got ${A.countFor(ads)} of them; then B 500: ${fmt(afterB)}`);
    fp.destroy();
  }
}

// ---------- ethers v6, three providers ----------
async function e6ThreeRows() {
  console.log("\n== ethers 6.18.0, three providers, staticNetwork: true, default quorum (2) ==");
  await reset();
  {
    const fp = fallback6([A, B, C]); await fp.getBlockNumber(); await A.set("hang");
    const r = []; for (let i = 0; i < 10; i++) r.push(await timed(fp.getBalance(addr()), 5000));
    const ms = r.map((x) => x.ms).sort((a, b) => a - b);
    check("e6-3-hang", "A hangs: every read answers, the slow ones after about 0.4 s (the stall timeout)",
      r.every((x) => x.ok === BigInt(HEAD) && x.ms < 1500), `10 of 10 needed; ${r.filter((x) => x.ok === BigInt(HEAD)).length} right; ms ${ms.join(",")}`);
    fp.destroy();
  }
  for (const [mode, id, what] of [["500", "e6-3-500", "HTTP 500"], ["reset", "e6-3-reset", "connection reset"]]) {
    await reset();
    const fp = fallback6([A, B, C]); await fp.getBlockNumber(); await A.set(mode);
    const r = []; for (let i = 0; i < 10; i++) r.push(await timed(fp.getBalance(addr()), 5000));
    check(id, `A returns ${what}: every read answers`,
      r.every((x) => x.ok === BigInt(HEAD) && x.ms < 1500), `${r.filter((x) => x.ok === BigInt(HEAD)).length} of 10 right; max ${Math.max(...r.map((x) => x.ms))} ms`);
    fp.destroy();
  }
  const rate = {};
  for (const [label, opts] of [["default", {}], ["maxAttempts: 1", { maxAttempts: 1 }]]) {
    await reset();
    // priority 1 for A so that every read asks A; otherwise ethers picks two of the three at random
    const fp = new FallbackProvider([A, B, C].map((f, i) => ({ provider: backend6(f, opts), priority: i === 0 ? 1 : 2 })), 1);
    await fp.getBlockNumber(); await A.set("429"); for (const f of ALL) f.calls.length = 0;
    const r = []; for (let i = 0; i < 10; i++) r.push(await timed(fp.getBalance(addr()), 5000));
    await sleep(200);
    rate[label] = { right: r.filter((x) => x.ok === BigInt(HEAD)).length, toA: A.count() / 10, aCalls: [...new Set(A.calls.filter((m) => m !== "net_listening"))].join("+"), max: Math.max(...r.map((x) => x.ms)) };
    fp.destroy();
  }
  check("e6-3-429", "A (asked first) returns 429 with Retry-After: 1: reads answer, but A gets 12 requests per read; maxAttempts: 1 cuts that to 1",
    rate.default.right === 10 && rate["maxAttempts: 1"].right === 10 && rate.default.toA === 12 && rate["maxAttempts: 1"].toA === 1,
    `default: ${rate.default.right}/10 right, ${rate.default.toA} requests to A per read (${rate.default.aCalls}), slowest ${rate.default.max} ms; maxAttempts 1: ${rate["maxAttempts: 1"].right}/10 right, ${rate["maxAttempts: 1"].toA} per read, slowest ${rate["maxAttempts: 1"].max} ms`);
  await reset();
  {
    await N.set("ok");
    const fp = fallback6([N, B, C]); await fp.getBlockNumber(); await N.set("429-no-header");
    const r = []; for (let i = 0; i < 10; i++) r.push(await timed(fp.getBalance(addr()), 5000));
    check("e6-3-429-noheader", "A returns 429 with no Retry-After: every read answers, like a hang",
      r.every((x) => x.ok === BigInt(HEAD) && x.ms < 1500), `${r.filter((x) => x.ok === BigInt(HEAD)).length} of 10 right; max ${Math.max(...r.map((x) => x.ms))} ms`);
    fp.destroy();
  }
  // getBlockNumber: the page's shape, no priority; ethers picks two of three at random, so test by condition over 20 calls.
  const blockNumbers = async (mode) => {
    await reset();
    const fp = new FallbackProvider([A, B, C].map((f) => backend6(f))); await fp.getBlockNumber(); await A.set(mode);
    const r = []; for (let i = 0; i < 20; i++) { r.push(await timed(fp.getBlockNumber(), 3000)); await sleep(300); } // 300 ms: past ethers' 250 ms reuse
    fp.destroy();
    return { ok: r.filter((x) => x.ok !== undefined).length, values: [...new Set(r.filter((x) => x.ok !== undefined).map((x) => x.ok))], errs: [...new Set(r.filter((x) => x.err).map((x) => x.err))] };
  };
  {
    const healthy = await blockNumbers("ok"), e500 = await blockNumbers("500"), reset_ = await blockNumbers("reset"), hang = await blockNumbers("hang");
    check("e6-3-blocknumber-500", "getBlockNumber(), A returns HTTP 500 or resets: at least 6 of 20 calls throw \"invalid numeric value\" (most do); healthy control and A hanging: all 20 answer",
      healthy.ok === 20 && hang.ok === 20 && e500.ok <= 14 && e500.errs.includes("invalid numeric value") && reset_.ok <= 14 && reset_.errs.includes("invalid numeric value"),
      `healthy ${healthy.ok}/20; A 500 ${e500.ok}/20 (${e500.errs.join(" | ")}); A reset ${reset_.ok}/20 (${reset_.errs.join(" | ")}); A hang ${hang.ok}/20`);
    check("e6-3-blocknumber-ahead", "getBlockNumber(), healthy, every node at 256: ethers returns 257",
      healthy.values.length === 1 && healthy.values[0] === HEAD + 1, `values returned: ${healthy.values.join(", ")}`);
    const rpc = await blockNumbers("rpc429");
    check("e6-3-blocknumber-rpc429", "getBlockNumber(), A returns a rate-limit error inside HTTP 200: same as a 500",
      rpc.ok < 20 && rpc.errs.includes("invalid numeric value"), `A rpc429 ${rpc.ok}/20 (${rpc.errs.join(" | ")})`);
  }
  // Values that change every block: 1 s blocks, C sees each block 250 ms late, balance = 1000 x height.
  const moving = async (mode) => {
    await reset(); chain.moving = true; chain.t0 = Date.now();
    const fp = new FallbackProvider([A, B, C].map((f) => backend6(f))); await fp.getBlockNumber(); await A.set(mode);
    const r = []; for (let i = 0; i < 30; i++) { r.push(await timed(fp.getBalance(addr()), 3000)); await sleep(100); }
    fp.destroy();
    return { ok: r.filter((x) => x.ok !== undefined).length, quorum: r.filter((x) => x.err === "quorum not met").length };
  };
  {
    const control = await moving("ok"), behind = await moving("behind");
    check("e6-3-behind-moving", "values change every block (1 s blocks), A 5 blocks behind: at least one read throws \"quorum not met\"; with no fault all 30 answer",
      control.ok === 30 && behind.quorum >= 1, `no fault: ${control.ok}/30 answered; A behind: ${behind.ok}/30 answered, ${behind.quorum} threw "quorum not met"`);
  }
  for (const [mode, id, what, read, good] of [
    ["behind", "e6-3-behind", "is 5 blocks behind", () => fp3.getBalance(addr()), (v) => v === BigInt(HEAD)],
    ["empty", "e6-3-empty", "returns null for a mined receipt", () => fp3.getTransactionReceipt(hash()), (v) => v && v.blockNumber === 0xfe],
  ]) {
    await reset();
    var fp3 = fallback6([A, B, C]); await fp3.getBlockNumber(); await A.set(mode);
    const r = []; for (let i = 0; i < 10; i++) r.push(await timed(read(), 3000));
    check(id, `A ${what}: every read returns the current answer`, r.every((x) => good(x.ok)), `${r.filter((x) => good(x.ok)).length} of 10 right`);
    fp3.destroy();
  }
  await reset();
  {
    await A.set("down");
    const fp = fallback6([A, B, C]); await timed(fp.getBlockNumber(), 5000);
    await A.set("ok");
    const ads = [...Array(11)].map(addr);
    const r = []; for (let i = 0; i < 10; i++) r.push(await timed(fp.getBalance(ads[i]), 3000));
    await B.set("500");
    const afterB = await timed(fp.getBalance(ads[10]), 3000);
    check("e6-3-down-at-start", "A down at start-up: A is never used again; quorum stays 2, so B failing now fails the read",
      r.every((x) => x.ok === BigInt(HEAD)) && A.countFor(ads) === 0 && afterB.err !== undefined,
      `10 reads after A is back: A got ${A.countFor(ads)} of them; then B 500: ${fmt(afterB)}`);
    fp.destroy();
  }
  await reset();
  {
    const plain = fallback6([A, B, C], { staticNetwork: false });
    await plain.getBlockNumber(); for (const f of ALL) f.calls.length = 0;
    for (let i = 0; i < 10; i++) await plain.getBalance(addr());
    const chainIdPlain = ALL.reduce((n, f) => n + f.count("eth_chainId"), 0) / 10;
    plain.destroy();
    await reset();
    const stat = fallback6([A, B, C]); await stat.getBlockNumber(); for (const f of ALL) f.calls.length = 0;
    for (let i = 0; i < 10; i++) await stat.getBalance(addr());
    const chainIdStatic = ALL.reduce((n, f) => n + f.count("eth_chainId"), 0) / 10;
    stat.destroy();
    check("e6-static-cost", "Healthy: plain JsonRpcProvider backends send an extra eth_chainId per read; staticNetwork: true sends none",
      chainIdPlain >= 1 && chainIdStatic === 0, `eth_chainId per read: plain ${chainIdPlain}, staticNetwork ${chainIdStatic}`);
  }
}

// ---------- ethers v6, two URLs, small wrapper instead of FallbackProvider ----------
async function e6TwoUrlRows() {
  console.log("\n== ethers 6.18.0, two URLs, firstAnswer() from first-answer.mjs ==");
  const make = () => [backend6(A, { maxAttempts: 1 }), backend6(B, { maxAttempts: 1 })];
  for (const [mode, id, what, maxMs] of [
    ["hang", "two-url-hang", "A hangs: B answers after the 2 s limit", 2600],
    ["500", "two-url-500", "A returns HTTP 500: B answers at once", 300],
    ["reset", "two-url-reset", "A resets the connection: B answers at once", 300],
    ["429", "two-url-429", "A returns 429: B answers at once", 300],
    ["rpc429", "two-url-rpc429", "A returns a rate-limit error inside HTTP 200: B answers at once", 300],
  ]) {
    await reset();
    const [a, b] = make(); await A.set(mode);
    const r = await timed(firstAnswer([a, b], (p) => p.getBalance(addr())), 5000);
    check(id, what, r.ok === BigInt(HEAD) && r.ms < maxMs, fmt(r));
    a.destroy(); b.destroy();
  }
  const token = (p) => new Contract(TO, ["function f() view returns (uint256)"], p);
  await reset();
  {
    // Why the wrapper checks for revert data: the error ethers raises for an in-band rate limit on eth_call.
    const [a, b] = make(); await A.set("rpc429");
    const r = await token(a).f().then(() => null, (e) => e);
    check("two-url-rpc429-is-call-exception", "ethers raises CALL_EXCEPTION, with no revert data, for a rate-limit error on eth_call",
      r?.code === "CALL_EXCEPTION" && r.data == null, `code ${r?.code}, data ${r?.data}, message "${r?.shortMessage}"`);
    a.destroy(); b.destroy();
  }
  for (const [mode, id, what, expectThrow] of [
    ["rpc429", "two-url-rpc429-call", "contract read, A returns a rate-limit error inside HTTP 200: B answers (ethers calls this CALL_EXCEPTION too)", false],
    ["revert", "two-url-revert", "contract read, A reverts with a reason: the revert is thrown and B is not asked", true],
    ["revert-nodata", "two-url-revert-nodata", "contract read, A says \"execution reverted\" with no data: thrown, B not asked", true],
    ["revert-custom", "two-url-revert-custom", "contract read, A reverts with a custom error: thrown, B not asked", true],
  ]) {
    await reset();
    const [a, b] = make(); await A.set(mode); B.calls.length = 0;
    const r = await timed(firstAnswer([a, b], (p) => token(p).f()), 5000);
    const pass = expectThrow ? r.err !== undefined && B.count() === 0 : r.ok === 1n && B.count("eth_call") === 1;
    check(id, what, pass, `${fmt(r)}; B got ${B.count()} calls`);
    a.destroy(); b.destroy();
  }
}

// ---------- ethers v6, three providers: transactions and block events ----------
// Read-only: the fakes know a transaction by hash and report it mined at a set block (1 s blocks). Each case runs
// with A healthy (control) and with A returning HTTP 500.
async function e6WaitRows() {
  console.log("\n== ethers 6.18.0, three providers, tx.wait() and provider.on(\"block\"), 1 s blocks ==");
  let unhandled = [];
  const onUnhandled = (e) => unhandled.push(e?.shortMessage || e?.message || String(e));
  process.on("unhandledRejection", onUnhandled);
  const start = async (mode) => {
    await reset(); chain.moving = true; chain.t0 = Date.now(); chain.txs.clear();
    const fp = new FallbackProvider([A, B, C].map((f) => backend6(f))); await fp.getBlockNumber(); await A.set(mode);
    return fp;
  };
  const mined = {}, pending = {}, blocks = {};
  for (const mode of ["ok", "500"]) {
    // A transaction mined 3 blocks ago: getTransaction, then wait() and wait(2).
    let fp = await start(mode);
    const r = { get: 0, w1: 0, w2: 0, errs: new Set() };
    for (let i = 0; i < 10; i++) {
      const h = hash(); chain.txs.set(h, B.height() - 3);
      const tx = await fp.getTransaction(h).catch((e) => { r.errs.add(e.shortMessage); return null; });
      if (!tx) continue; r.get++;
      if (await tx.wait().then((rc) => rc?.status === 1, (e) => { r.errs.add(e.shortMessage); return false; })) r.w1++;
      if (await tx.wait(2).then((rc) => rc?.status === 1, (e) => { r.errs.add(e.shortMessage); return false; })) r.w2++;
      await sleep(300);
    }
    mined[mode] = r; fp.destroy();
    // A pending transaction that is mined 2 blocks later: wait() with a 15 s limit.
    const p = { receipt: 0, ms: [], other: [], unhandled: 0, msgs: new Set() };
    for (let i = 0; i < 4; i++) {
      fp = await start(mode); unhandled = [];
      const h = hash(); chain.txs.set(h, B.height() + 2);
      let tx = null; for (let k = 0; k < 5 && !tx; k++) tx = await fp.getTransaction(h).catch(() => null);
      const out = await timed(tx.wait(1, 15000), 16000);
      if (out.ok?.status === 1) { p.receipt++; p.ms.push(out.ms); } else p.other.push(out.ok === undefined ? (out.err || "no answer") : String(out.ok));
      await sleep(500); p.unhandled += unhandled.length; unhandled.forEach((m) => p.msgs.add(m)); fp.destroy();
    }
    pending[mode] = p;
    // Block events for 20 s: how late each block arrives after it is made.
    // The block poller swallows errors, so count its getBlockNumber() calls that throw by wrapping the method it calls.
    fp = await start(mode);
    const polls = { ok: 0, threw: 0 };
    const original = fp.getBlockNumber.bind(fp);
    fp.getBlockNumber = () => original().then((v) => { polls.ok++; return v; }, (e) => { polls.threw++; throw e; });
    const seen = []; fp.on("block", (b) => seen.push({ b, t: Date.now() }));
    await sleep(24000);
    fp.removeAllListeners(); fp.destroy();
    const late = seen.map(({ b, t }) => t - (chain.t0 + (b - HEAD) * 1000));
    blocks[mode] = { ...polls, n: seen.length, maxLate: late.length ? Math.max(...late) : null };
  }
  process.off("unhandledRejection", onUnhandled);
  const fm = (r) => `getTransaction ${r.get}/10, wait() ${r.w1}/${r.get}, wait(2) ${r.w2}/${r.get}${r.errs.size ? " (" + [...r.errs].join(" | ") + ")" : ""}`;
  check("e6-wait-mined", "mined transaction: wait() returns the receipt; wait(2) needs the block number and sometimes throws while A returns 500; control all pass",
    mined.ok.get === 10 && mined.ok.w1 === 10 && mined.ok.w2 === 10 && mined["500"].w1 === mined["500"].get && mined["500"].w2 < mined["500"].get && mined["500"].errs.has("invalid numeric value"),
    `control: ${fm(mined.ok)}; A 500: ${fm(mined["500"])}`);
  const fp_ = (p) => `${p.receipt}/4 got the receipt${p.ms.length ? " (" + p.ms.join(", ") + " ms)" : ""}${p.other.length ? "; others: " + p.other.join(", ") : ""}; unhandled rejections: ${p.unhandled}${p.msgs.size ? " (" + [...p.msgs].join(" | ") + ")" : ""}`;
  // Unhandled rejections are printed, not asserted: they appeared in some runs and not others.
  check("e6-wait-pending", "pending transaction mined 2 blocks later, wait(1, 15000): the control gets every receipt; while A returns 500 at least one wait times out",
    pending.ok.receipt === 4 && pending.ok.unhandled === 0 && pending["500"].receipt < 4, `control: ${fp_(pending.ok)}; A 500: ${fp_(pending["500"])}`);
  const fb = (b) => `${b.ok + b.threw} polls, ${b.threw} threw; ${b.n} block events${b.n ? `, the latest arriving ${b.maxLate} ms after its block was made` : ""}`;
  check("e6-block-events", "provider.on(\"block\") over 24 s: while A returns 500, some 4 s polls throw silently and no block event is sent for them; control: no poll throws",
    blocks.ok.threw === 0 && blocks.ok.n > 0 && blocks["500"].threw >= 1, `control: ${fb(blocks.ok)}; A 500: ${fb(blocks["500"])}`);
}

// ---------- ethers v5 ----------
// Runs `clients` x `reads` balance reads in parallel, each client with its own FallbackProvider from `make()`.
async function parallelReads(make, faultOn, mode, clients, reads, capMs = 3000) {
  const fps = []; for (let i = 0; i < clients; i++) fps.push(make());
  for (const fp of fps) await fp.getBlockNumber();
  await faultOn.set(mode);
  const out = { right: 0, slow: 0, stuck: 0, threw: 0 };
  await Promise.all(fps.map(async (fp) => {
    for (let k = 0; k < reads; k++) {
      const r = await timed(fp.getBalance(addr()), capMs);
      if (r.stuck) out.stuck++; else if (r.err !== undefined) out.threw++;
      else if (BigInt(r.ok.toString()) === BigInt(HEAD)) out[r.ms < 1500 ? "right" : "slow"]++;
    }
  }));
  return out;
}
const fmt5 = (o, n) => `${o.right + o.slow} of ${n} answered${o.slow ? ` (${o.slow} slower than 1.5 s)` : ""}, ${o.stuck} no answer in 3 s, ${o.threw} threw`;
const static5 = (fakes, firstPriority) => () => new e5.providers.FallbackProvider(fakes.map((f, i) => ({
  provider: new e5.providers.StaticJsonRpcProvider(f.url, 1), priority: firstPriority && i > 0 ? 2 : 1, weight: 1 })));
// Moves every 750 ms timer (v5's stall timeout) by `shift` ms. Node can fire a timer up to 1 ms before Date.now() says
// it is due. -50 makes the timer fire early on every read and +50 never, with margin for timers that fire late on a
// busy loop; a 2 ms shift sits so close to the edge that a whole batch of reads flips one way or the other.
async function withStallTimerShift(shift, run) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => real(fn, ms === 750 ? 750 + shift : ms, ...args);
  try { return await run(); } finally { globalThis.setTimeout = real; }
}
// Longest gap between ticks of a 5 ms timer while one read runs.
async function loopBlock(fp, read) {
  let last = Date.now(), worst = 0;
  const tick = setInterval(() => { const n = Date.now(); worst = Math.max(worst, n - last); last = n; }, 5);
  const r = await timed(read(fp), 3000);
  clearInterval(tick);
  return { r, worst };
}

async function e5Rows() {
  console.log("\n== ethers 5.8.0, three providers ==");
  {
    const out = {};
    for (const mode of ["500", "hang"]) {
      await reset();
      const fp = fallback5([A, B, C], { staticNetwork: false }); await fp.getBlockNumber(); await A.set(mode);
      const r = []; for (let i = 0; i < 3; i++) r.push(await timed(fp.getBalance(addr()), 4000));
      out[mode] = r.filter((x) => x.ok !== undefined).length;
    }
    check("e5-plain", "Plain JsonRpcProvider backends: A returning 500 or hanging fails or stalls every read (#2030, #2837)",
      out["500"] === 0 && out.hang === 0, `500: ${out["500"]}/3 answered; hang: ${out.hang}/3 answered`);
  }
  await reset();
  const s500 = await parallelReads(static5([A, B, C]), A, "500", 20, 5);
  await reset();
  const sHang = await parallelReads(static5([A, B, C]), A, "hang", 40, 10);
  check("e5-static", "StaticJsonRpcProvider backends: A returning 500 leaves every read answered; with A hanging most answer and none throw",
    s500.right + s500.slow === 100 && sHang.threw === 0 && sHang.right + sHang.slow >= 300,
    `500: ${fmt5(s500, 100)}; hang: ${fmt5(sHang, 400)}`);

  console.log("\n== ethers 5.8.0, two StaticJsonRpcProvider backends, A first, default quorum (1) ==");
  await reset();
  const t500 = await parallelReads(static5([A, B], true), A, "500", 20, 5);
  check("e5-2-500", "A returns HTTP 500: every read answers from B, after the 750 ms stall timeout",
    t500.right + t500.slow === 100, fmt5(t500, 100));
  await reset();
  const tHang = await parallelReads(static5([A, B], true), A, "hang", 40, 10);
  await reset();
  const tEarly = await withStallTimerShift(-50, () => parallelReads(static5([A, B], true), A, "hang", 40, 1));
  await reset();
  const tLate = await withStallTimerShift(50, () => parallelReads(static5([A, B], true), A, "hang", 40, 10));
  check("e5-2-hang", "A hangs: most reads answer from B after 750 ms, none throw; with the stall timer 50 ms early at least half wait on A alone; 50 ms late, all answer",
    tHang.threw === 0 && tHang.right + tHang.slow >= 300 && tEarly.stuck >= 20 && tLate.right + tLate.slow === 400,
    `as shipped: ${fmt5(tHang, 400)}; stall timer 50 ms early: ${fmt5(tEarly, 40)}; 50 ms late: ${fmt5(tLate, 400)}`);

  console.log("\n== event loop while A returns HTTP 500 (one read at a time) ==");
  const blocks = {};
  for (const [label, make] of [
    ["v5 two", () => static5([A, B], true)()],
    ["v5 three", () => static5([A, B, C], true)()],
    ["v6 three", () => new FallbackProvider([A, B, C].map((f, i) => ({ provider: backend6(f), priority: i === 0 ? 1 : 2 })), 1)],
  ]) {
    for (const mode of ["ok", "500"]) {
      await reset();
      const fp = make(); await fp.getBlockNumber(); await A.set(mode);
      const r = []; for (let i = 0; i < 3; i++) r.push(await loopBlock(fp, (p) => p.getBalance(addr())));
      blocks[`${label} ${mode}`] = Math.min(...r.map((x) => x.worst));
      if (fp.destroy) fp.destroy();
    }
  }
  check("e5-loop-block", "ethers v5 blocks Node's event loop for most of the 750 ms stall timeout on each read that asks a backend returning errors (A asked first here); v6 does not",
    blocks["v5 two 500"] >= 500 && blocks["v5 three 500"] >= 500 && blocks["v5 two ok"] < 100 && blocks["v6 three 500"] < 100 && blocks["v6 three ok"] < 100,
    Object.entries(blocks).map(([k, v]) => `${k}: ${v} ms`).join("; ") + " (shortest of 3 reads, longest gap in a 5 ms timer)");
}

const groups = { viem: viemRows, "e6-2": e6TwoRows, "e6-3": e6ThreeRows, "e6-wait": e6WaitRows, "two-url": e6TwoUrlRows, e5: e5Rows };
const pick = process.argv[2];
console.log(`node ${process.version}; viem 2.58.15, ethers 6.18.0, ethers 5.8.0 (pinned in package.json)`);
for (const [name, run] of Object.entries(groups)) if (!pick || pick.split(",").includes(name)) await run();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length} of ${results.length} rows match the guide${failed.length ? "; FAILED: " + failed.map((r) => r.id).join(", ") : ""}`);
for (const f of ALL) f.release();
process.exit(failed.length ? 1 : 0);
