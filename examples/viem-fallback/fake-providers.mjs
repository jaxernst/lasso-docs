// Two fake providers for one fake chain: chain ID 1, a new block every 2 s.
// A (port 8545, answers in 10 ms) has the fault. B (port 8546, answers in 40 ms) is always healthy.
//
//   node fake-providers.mjs [healthy|hang|behind|wrongchain] [seconds before A's fault starts]
//
// hang: A accepts the request and never answers. behind: A answers 5 blocks behind.
// wrongchain: A is on chain 137. Every request is printed, so you can count what each setup sends.
import http from 'node:http'

const [fault = 'healthy', after = '0'] = process.argv.slice(2)
const start = Date.now()
const seconds = () => ((Date.now() - start) / 1000).toFixed(1).padStart(5)
const head = () => 1000 + Math.floor((Date.now() - start) / 2000)
const hex = (n) => '0x' + n.toString(16)

function answer(broken, { id, method }) {
  const chainId = broken && fault === 'wrongchain' ? 137 : 1
  let block = head()
  if (broken && fault === 'behind') block -= 5
  if (chainId === 137) block += 60_000_000
  const result = { eth_chainId: hex(chainId), eth_blockNumber: hex(block), net_listening: true }[method]
  if (result === undefined) return { jsonrpc: '2.0', id, error: { code: -32601, message: `${method} is not served here` } }
  return { jsonrpc: '2.0', id, result }
}

for (const [name, port, delay] of [['A', 8545, 10], ['B', 8546, 40]]) {
  http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const calls = JSON.parse(body)
    const broken = name === 'A' && fault !== 'healthy' && Date.now() - start >= Number(after) * 1000
    // check-urls.mjs and reads.mjs ask with this id; leaving them out keeps the log to what your transport sends.
    if ([calls].flat()[0]?.id !== 'check-urls') console.log(`${seconds()} s  ${name}  ${[calls].flat().map((c) => c.method).join(' + ')}${broken && fault === 'hang' ? '  (no answer)' : ''}`)
    if (broken && fault === 'hang') return
    await new Promise((r) => setTimeout(r, delay))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(Array.isArray(calls) ? calls.map((c) => answer(broken, c)) : answer(broken, calls)))
  }).listen(port, '127.0.0.1')
}
console.log(`A on http://127.0.0.1:8545 (${fault}${after !== '0' ? ` after ${after} s` : ''}), B on http://127.0.0.1:8546 (healthy)`)
