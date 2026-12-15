export type EthyWitnessServeThrottle = {
  windowStartMs: number
  count: number
}

const NON_CUSTODIAN_WITNESS_LIMIT = 2
const NON_CUSTODIAN_WITNESS_WINDOW_MS = 10_000

/** v0.4.2 mask-0 peers: at most 2 witness requests per 10s window. */
export function allowWitnessServe(
  remoteBucketsBitmask: number,
  throttle: EthyWitnessServeThrottle,
): boolean {
  if (remoteBucketsBitmask !== 0) return true
  const now = Date.now()
  if (now - throttle.windowStartMs > NON_CUSTODIAN_WITNESS_WINDOW_MS) {
    throttle.windowStartMs = now
    throttle.count = 0
  }
  if (throttle.count >= NON_CUSTODIAN_WITNESS_LIMIT) return false
  throttle.count++
  return true
}
