// Ask each provider in turn. Move on after `ms`, or on any error except a revert.
// ethers reports every JSON-RPC error from eth_call as CALL_EXCEPTION, rate limits
// included, so only an error with revert data, or one that says "revert", counts.
const isRevert = (e) =>
  e?.code === "CALL_EXCEPTION" && (e.data != null || /revert/i.test(e.info?.error?.message ?? ""));

export async function firstAnswer(providers, read, ms = 2000) {
  let lastError;
  for (const provider of providers) {
    let timer;
    try {
      return await Promise.race([
        read(provider),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms); }),
      ]);
    } catch (error) {
      if (isRevert(error)) throw error;
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}
