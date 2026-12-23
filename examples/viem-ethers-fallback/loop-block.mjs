// While A returns HTTP 500 (or hangs), how long is Node's event loop blocked during one read?
// A 5 ms ticker records the longest gap between its ticks. ethers v5: StaticJsonRpcProvider backends, A first.
// ethers v6: three JsonRpcProvider(url, 1, { staticNetwork: true }) backends, as the guide builds them.
// Run: node loop-block.mjs   (about 20 s)
import http from "node:http";
import { ethers as e5 } from "ethers5";
import { FallbackProvider, JsonRpcProvider } from "ethers";
const srv = (mode) => new Promise((k) => {
  const s = http.createServer(async (q, r) => {
    let b = ""; for await (const c of q) b += c;
    if (mode.v === "500") { r.statusCode = 500; return r.end(); }
    if (mode.v === "hang") return;
    const m = JSON.parse(b), one = (x) => ({ jsonrpc: "2.0", id: x.id, result: x.method === "eth_chainId" ? "0x1" : "0x100" });
    r.setHeader("content-type", "application/json"); r.end(JSON.stringify(Array.isArray(m) ? m.map(one) : one(m)));
  });
  s.listen(0, "127.0.0.1", () => k("http://127.0.0.1:" + s.address().port));
});
for (const [v, n, fault] of [[5, 2, "ok"], [5, 2, "500"], [5, 2, "hang"], [5, 3, "ok"], [5, 3, "500"], [6, 3, "ok"], [6, 3, "500"], [6, 3, "hang"]]) {
  const modes = [...Array(n)].map(() => ({ v: "ok" })), a = modes[0];
  const urls = []; for (const m of modes) urls.push(await srv(m));
  const fp = v === 5
    ? new e5.providers.FallbackProvider(urls.map((u, i) => ({ provider: new e5.providers.StaticJsonRpcProvider(u, 1), priority: i === 0 ? 1 : 2, weight: 1 })))
    : new FallbackProvider(urls.map((u) => new JsonRpcProvider(u, 1, { staticNetwork: true })), 1);
  await fp.getBlockNumber(); a.v = fault;
  const gaps = [];
  for (let i = 0; i < 5; i++) {
    let last = Date.now(), worst = 0;
    const tick = setInterval(() => { const n = Date.now(); worst = Math.max(worst, n - last); last = n; }, 5);
    const t = Date.now();
    const r = await Promise.race([fp.getBalance("0x" + (0x2000 + i).toString(16).padStart(40, "0")).then(() => "answered", (e) => "threw"), new Promise((k) => setTimeout(k, 3000, "no answer"))]);
    clearInterval(tick);
    gaps.push(`${r} in ${Date.now() - t} ms, loop blocked up to ${worst} ms`);
  }
  console.log(`ethers v${v}, ${n} URLs, A ${fault}: ${gaps.join("; ")}`);
}
process.exit(0);
