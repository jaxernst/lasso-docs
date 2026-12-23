import { createPublicClient, fallback, http } from 'viem'
import { mainnet } from 'viem/chains'

// Fails a ranking round for a URL more than `maxLag` blocks behind the highest
// block reported in the last 10 s. Make one per client.
const heightPing = (maxLag) => {
  let best = 0, bestAt = 0
  return async ({ transport }) => {
    const block = Number(await transport.request({ method: 'eth_blockNumber' }))
    if (block >= best || Date.now() - bestAt > 10_000) { best = block; bestAt = Date.now() }
    await new Promise((r) => setTimeout(r, 250)) // let slower URLs report first
    if (block < best - maxLag) throw new Error(`${best - block} blocks behind`)
  }
}
const urls = ['http://127.0.0.1:8545', 'http://127.0.0.1:8546'] // your URLs
const client = createPublicClient({
  chain: mainnet,
  transport: fallback(urls.map((url) => http(url, { timeout: 2_000 })), { rank: { ping: heightPing(2), sampleCount: 1 } }),
})

// Everything above is the guide's example, unchanged. rerun.mjs serves the two URLs and imports this file.
export { client, heightPing }
