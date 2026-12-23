// Asks each RPC URL for its chain ID and latest block, and says which ones would hurt you.
//
//   node check-urls.mjs <url> <url> ...       (set CHAIN_ID if you are not on chain 1)
import { pathToFileURL } from 'node:url'

const call = async (url, method, signal) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'check-urls', method, params: [] }),
    signal,
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const { result, error } = await res.json()
  if (error) throw new Error(error.message)
  return Number(result)
}

// Never throws: a URL that fails or stays silent for `timeout` ms comes back with `error`.
export async function probe(url, timeout = 3000) {
  const started = Date.now()
  try {
    const signal = AbortSignal.timeout(timeout)
    const [chainId, block] = await Promise.all([call(url, 'eth_chainId', signal), call(url, 'eth_blockNumber', signal)])
    return { url, chainId, block, ms: Date.now() - started }
  } catch (e) {
    return { url, error: e.name === 'TimeoutError' ? `no answer in ${timeout / 1000} s` : e.message }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const chainId = Number(process.env.CHAIN_ID ?? 1)
  const results = await Promise.all(process.argv.slice(2).map((url) => probe(url)))
  const best = Math.max(0, ...results.filter((r) => r.chainId === chainId).map((r) => r.block))
  for (const [i, r] of results.entries()) {
    let verdict
    if (r.error) verdict = r.error
    else if (r.chainId !== chainId) verdict = `WRONG CHAIN: ${r.chainId}, not ${chainId}`
    else if (r.block < best - 1) verdict = `BEHIND by ${best - r.block} blocks`
    else verdict = 'ok'
    const detail = r.error ? '' : `block ${r.block}, ${r.ms} ms  `
    console.log(`${i + 1}. ${new URL(r.url).host}\n   ${detail}${verdict}`)
  }
}
