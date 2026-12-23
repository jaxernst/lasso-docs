// Runs wait-crash.mjs in fresh Node processes, 3 at a time: TRIES with A returning HTTP 500, TRIES healthy.
// Run: node wait-crash-run.mjs [tries]   (about 10 minutes for 100 each). Output: wait-crash-output.txt in this folder.
import { spawn } from "node:child_process";
const TRIES = Number(process.argv[2] ?? 100), AT_ONCE = 3;
const once = (mode) => new Promise((resolve) => {
  const p = spawn(process.execPath, ["wait-crash.mjs", mode], { cwd: import.meta.dirname });
  let out = "", err = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
  p.on("close", (code) => resolve({ code, out: out.trim(), err }));
});
for (const mode of ["500", "ok"]) {
  const jobs = [...Array(TRIES)].map(() => mode), results = [];
  await Promise.all([...Array(AT_ONCE)].map(async () => { while (jobs.length) { jobs.pop(); results.push(await once(mode)); } }));
  const crashed = results.filter((r) => r.code !== 0);
  const kinds = {};
  for (const r of results) {
    const k = r.code !== 0 ? `exited ${r.code}: ${(r.err.match(/^(\w*Error: [^(]*)/m)?.[1] ?? "?").trim()}` : r.out.replace(/ after \d+ ms/, "");
    kinds[k] = (kinds[k] ?? 0) + 1;
  }
  const ms = results.filter((r) => r.code === 0 && r.out.startsWith("receipt")).map((r) => Number(r.out.match(/(\d+) ms/)[1]));
  console.log(`${mode === "500" ? "A returns HTTP 500" : "healthy control"}: ${crashed.length} of ${TRIES} processes crashed; ${JSON.stringify(kinds)}${ms.length ? `; receipts after ${Math.min(...ms)} to ${Math.max(...ms)} ms` : ""}`);
  const stack = crashed.find((r) => r.err.includes("getFuzzyMode"));
  if (stack) console.log("first crash stack, top frames:\n" + stack.err.split("\n").filter((l) => /^\s+at /.test(l)).slice(0, 8).join("\n"));
}
