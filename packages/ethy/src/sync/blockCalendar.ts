/** Shared block calendar constants (WP-16d, ETHY-0-SPEC). */

export const REORG_SAFETY_LAG_BLOCKS = 4n
export const CANONICAL_PIVOT_GRID_BLOCKS = 32n
export const ANCHOR_EPOCH_BLOCKS = 256n
export const FINALITY_SAFETY_DEPTH_BLOCKS = 64n
export const MACRO_GENERATION_GRID_BLOCKS = 1024n
export const BAL_RETENTION_WINDOW_BLOCKS = 8192n
export const ONBOARDING_BAL_WINDOW_BLOCKS = 4096n

export function onboardingBalStartBlock(
  head: bigint,
  windowBlocks: bigint = ONBOARDING_BAL_WINDOW_BLOCKS,
): bigint {
  if (head <= windowBlocks) return 0n
  return head - windowBlocks + 1n
}
