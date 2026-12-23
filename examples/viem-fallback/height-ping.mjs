// A rank.ping for viem's fallback. A provider fails a round when it is on the wrong chain, or more than
// `maxLag` blocks behind the highest block reported in the last `remember` ms, so one wrong height can't
// fail every provider for good. Make one ping per client. Each ping waits `settle` ms before
// judging, so slower providers in the same round report first; every ping waits the same, so the
// latency order is kept. Ranking only reorders: a failed provider moves to the back, it is never removed.
export function heightPing({ chainId, maxLag, settle = 250, remember = 10_000 }) {
  let best = 0, bestAt = 0
  const onChain = new Set()
  return async ({ transport }) => {
    const url = transport.value?.url
    if (!url || !onChain.has(url)) {
      const id = Number(await transport.request({ method: 'eth_chainId' }))
      if (id !== chainId) throw new Error(`on chain ${id}`)
      if (url) onChain.add(url)
    }
    const block = Number(await transport.request({ method: 'eth_blockNumber' }))
    if (block >= best || Date.now() - bestAt > remember) { best = block; bestAt = Date.now() }
    await new Promise((resolve) => setTimeout(resolve, settle))
    if (block < best - maxLag) throw new Error(`${best - block} blocks behind`)
  }
}
