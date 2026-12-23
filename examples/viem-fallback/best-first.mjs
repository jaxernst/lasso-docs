// Checks each transport once, before you build the client: drops any on the wrong chain and puts the
// current ones first, in your order. Pass the result to viem's fallback. It can't see a provider that
// goes bad after the check. Waits at most `wait` ms after the first good answer, and `timeout` in all.
export async function bestFirst(transports, { chain, maxLag = 1, wait = 1000, timeout = 1500 }) {
  const seen = transports.map((transport) => ({ transport, block: -1, chainId: undefined }))
  let settle
  const enough = new Promise((resolve) => (settle = resolve))
  const checks = seen.map(async (p) => {
    // The transport's own settings (headers, fetch options) apply; only its timeout is replaced.
    const { request } = p.transport({ chain, retryCount: 0, timeout })
    const [chainId, block] = await Promise.all([request({ method: 'eth_chainId' }), request({ method: 'eth_blockNumber' })])
    p.chainId = Number(chainId)
    if (p.chainId === chain.id) { p.block = Number(block); setTimeout(settle, wait) }
  })
  await Promise.race([Promise.allSettled(checks), enough])

  // Only a provider that answered with another chain ID is dropped; one that failed the check stays, last.
  const right = seen.filter((p) => p.chainId === undefined || p.chainId === chain.id)
  if (!right.length) throw new Error(`No RPC URL is on chain ${chain.id}; they answered ${seen.map((p) => p.chainId)}`)
  const best = Math.max(...right.map((p) => p.block))
  const current = (p) => p.block >= 0 && p.block >= best - maxLag
  return [...right.filter(current), ...right.filter((p) => !current(p))].map((p) => p.transport)
}
