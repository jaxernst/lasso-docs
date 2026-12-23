// Builds a viem client with one of the setups below, then once a second asks for the latest block three
// times at once, as a page or function does when it starts.
//
//   node reads.mjs <default|timeout|ranked|best-first|both> [rounds]
//
// URLs come from RPC_URLS (comma-separated), or default to the two fake providers.
// "best" is the highest block any URL on the right chain reports at that moment, asked directly.
import { createPublicClient, fallback, http } from 'viem'
import { mainnet } from 'viem/chains'
import { bestFirst } from './best-first.mjs'
import { probe } from './check-urls.mjs'
import { heightPing } from './height-ping.mjs'

const short = (urls) => urls.map((url) => http(url, { timeout: 2_000 }))
const ping = { ping: heightPing({ chainId: mainnet.id, maxLag: 2 }), sampleCount: 1 }
const setups = {
  default: async (urls) => fallback(urls.map((url) => http(url))),
  timeout: async (urls) => fallback(short(urls)),
  ranked: async (urls) => fallback(short(urls), { rank: ping }),
  'best-first': async (urls) => fallback(await bestFirst(short(urls), { chain: mainnet })),
  both: async (urls) => fallback(await bestFirst(short(urls), { chain: mainnet }), { rank: ping }),
}

const [name = 'default', rounds = '5'] = process.argv.slice(2)
if (!setups[name]) throw new Error(`Pick one of: ${Object.keys(setups).join(', ')}`)
const urls = (process.env.RPC_URLS ?? 'http://127.0.0.1:8545,http://127.0.0.1:8546').split(',')
const built = Date.now()
const client = createPublicClient({ chain: mainnet, transport: await setups[name](urls) })
console.log(`${name}: client ready in ${Date.now() - built} ms`)

for (let i = 1; i <= Number(rounds); i++) {
  const started = Date.now()
  const read = () => client.request({ method: 'eth_blockNumber' }).then(Number, (e) => `error: ${e.shortMessage ?? e.message}`)
  const blocks = await Promise.all([read(), read(), read()])
  const ms = Date.now() - started
  const heads = await Promise.all(urls.map((url) => probe(url, 1000)))
  const best = Math.max(...heads.filter((h) => h.chainId === mainnet.id).map((h) => h.block))
  console.log(`read ${i}: blocks ${blocks.join(' ')} in ${ms} ms (best ${best})`)
  await new Promise((r) => setTimeout(r, 1000))
}
process.exit()
