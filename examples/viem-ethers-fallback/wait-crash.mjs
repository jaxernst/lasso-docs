// One try per process, with no unhandledRejection handler: three local backends with 1 s blocks, a transaction that is
// mined 2 blocks later, and `await tx.wait(1, 15000)` inside try/catch. Argument: "500" makes A return HTTP 500 after
// start-up; "ok" keeps every backend healthy. Prints one line; a crash exits with Node's own code 1 and stack.
// Run many with: node wait-crash-run.mjs
import http from "node:http";
import { FallbackProvider, JsonRpcProvider } from "ethers";

const mode = process.argv[2] ?? "500";
const HEAD = 0x100, t0 = Date.now();
const head = () => HEAD + Math.floor((Date.now() - t0) / 1000);
const hex = (n) => "0x" + n.toString(16);
const HASH = "0x" + "ab".repeat(32), MINED = HEAD + 2;
const blockHash = (n) => "0x" + n.toString(16).padStart(64, "c");
const TX = (bn) => ({
  hash: HASH, type: "0x2", blockHash: bn == null ? null : blockHash(bn), blockNumber: bn == null ? null : hex(bn),
  transactionIndex: bn == null ? null : "0x0", from: "0x" + "11".repeat(20), to: "0x" + "22".repeat(20), value: "0x0",
  nonce: "0x5", gas: "0x5208", maxFeePerGas: "0x2", maxPriorityFeePerGas: "0x1", gasPrice: "0x2", input: "0x",
  chainId: "0x1", accessList: [], r: "0x" + "1".padStart(64, "0"), s: "0x" + "2".padStart(64, "0"), yParity: "0x0", v: "0x0",
});
const RECEIPT = () => ({
  transactionHash: HASH, transactionIndex: "0x0", blockHash: blockHash(MINED), blockNumber: hex(MINED),
  from: "0x" + "11".repeat(20), to: "0x" + "22".repeat(20), cumulativeGasUsed: "0x5208", gasUsed: "0x5208",
  effectiveGasPrice: "0x1", contractAddress: null, logs: [], logsBloom: "0x" + "00".repeat(256), status: "0x1", type: "0x2",
});
const answer = (r) => {
  const h = head();
  switch (r.method) {
    case "eth_chainId": return "0x1";
    case "eth_blockNumber": return hex(h);
    case "eth_getTransactionByHash": return TX(h >= MINED ? MINED : null);
    case "eth_getTransactionReceipt": return h >= MINED ? RECEIPT() : null;
    default: return null;
  }
};
const state = { aFails: false };
const server = (isA) => new Promise((resolve) => {
  const s = http.createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c;
    if (isA && state.aFails) { res.writeHead(500); return res.end(); }
    const body = JSON.parse(b), one = (r) => ({ jsonrpc: "2.0", id: r.id, result: answer(r) });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)));
  });
  s.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${s.address().port}`));
});
const urls = [await server(true), await server(false), await server(false)];
const fp = new FallbackProvider(urls.map((u) => new JsonRpcProvider(u, 1, { staticNetwork: true })), 1);
await fp.getBlockNumber();
if (mode === "500") state.aFails = true;
let tx = null;
for (let k = 0; k < 5 && !tx; k++) tx = await fp.getTransaction(HASH).catch(() => null);
const start = Date.now();
try {
  const receipt = await tx.wait(1, 15000);
  console.log(`receipt status ${receipt.status} after ${Date.now() - start} ms`);
} catch (e) {
  console.log(`wait threw "${e.shortMessage ?? e.message}" after ${Date.now() - start} ms`);
}
fp.destroy();
process.exit(0);
