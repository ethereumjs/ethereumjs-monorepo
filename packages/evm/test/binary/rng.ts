/**
 * Deterministic 32-bit LCG for binary EVM differential fuzz tests.
 */
export function createRng(seed: number) {
  let state = seed >>> 0
  return function nextInt(maxExclusive: number): number {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % maxExclusive
  }
}
