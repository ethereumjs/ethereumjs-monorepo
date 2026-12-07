export type LiveSepoliaSmokePhase =
  | 'BOOTING'
  | 'P2P_WARMUP'
  | 'BAL_CATCHUP'
  | 'HEAD_FOLLOWING'
  | 'SNAP_SYNCING'

export type LiveSepoliaSmokeCheckInput = {
  label: string
  phase: LiveSepoliaSmokePhase | string
  snapPlane: 'off' | 'active' | string
  ethSyncing: unknown
  blockNumberHex?: string
  accountsSynced: number
  snapMounted: boolean
  parentHashSpinDetected?: boolean
}

export type LiveSepoliaSmokeVerdict = 'PASS' | 'FAIL'

export function evaluateLiveSepoliaSmokeCheck(input: LiveSepoliaSmokeCheckInput): {
  verdict: LiveSepoliaSmokeVerdict
  reasons: string[]
} {
  const reasons: string[] = []
  if (input.phase !== 'HEAD_FOLLOWING') {
    reasons.push(`phase=${input.phase}`)
  }
  if (input.ethSyncing !== false) {
    reasons.push('eth_syncing not false')
  }
  if (input.blockNumberHex === undefined || input.blockNumberHex === '0x0') {
    reasons.push('eth_blockNumber zero')
  }
  if (input.parentHashSpinDetected === true) {
    reasons.push('parentHash spin detected')
  }
  if (input.label === 'fresh-solo') {
    if (input.snapPlane === 'off' && input.accountsSynced <= 0) {
      reasons.push('custody accounts not synced')
    }
  }
  if (input.label === 'restart-resume') {
    if (input.phase === 'SNAP_SYNCING') {
      reasons.push('SNAP_SYNCING deadlock after restart')
    }
  }
  if (input.label === 'ethy-only-fresh') {
    if (input.snapMounted) {
      reasons.push('snap1 mounted on ethy-only')
    }
  }
  return { verdict: reasons.length === 0 ? 'PASS' : 'FAIL', reasons }
}

export type LiveSepoliaSmokeSummary = {
  checks: Array<{ label: string; verdict: LiveSepoliaSmokeVerdict; reasons: string[] }>
  verdict: LiveSepoliaSmokeVerdict
}

export function summarizeLiveSepoliaSmoke(
  checks: Array<{ label: string; verdict: LiveSepoliaSmokeVerdict; reasons: string[] }>,
): LiveSepoliaSmokeSummary {
  const verdict = checks.every((c) => c.verdict === 'PASS') ? 'PASS' : 'FAIL'
  return { checks, verdict }
}
