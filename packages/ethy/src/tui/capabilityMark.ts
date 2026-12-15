import { FG, RESET } from './ansi.ts'

import type { CapabilityMarkId, CapabilityReadiness } from '../spine/types.ts'

/**
 * Canonical foreground for each capability.
 * Ready, partial, and locked states keep this color; only the glyph changes.
 */
export const CAPABILITY_FG: Record<CapabilityMarkId, string> = {
  state: FG.yellow,
  economy: FG.magenta,
  p2p: FG.green,
  ai: FG.cyan,
}

function capabilityGlyph(status: CapabilityReadiness): string {
  switch (status) {
    case 'ready':
      return '●'
    case 'partial':
      return '◐'
    case 'locked':
      return '○'
  }
}

/** Colored status glyph for one capability. Color comes from `CAPABILITY_FG`. */
export function capabilityMark(id: CapabilityMarkId, status: CapabilityReadiness): string {
  return `${CAPABILITY_FG[id]}${capabilityGlyph(status)}${RESET}`
}
