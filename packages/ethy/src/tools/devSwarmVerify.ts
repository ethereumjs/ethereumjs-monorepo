export type DevSwarmVerifyInput = {
  snapPlane: 'off' | 'active' | 'prewarming' | string
  phase: string
  trieBucketsBitmask?: number
  closedBucketsMask?: number
  balanceRpcOk: boolean
  balanceLooksLikeFalseZero: boolean
}

export function evaluateDevSwarmVerify(input: DevSwarmVerifyInput): 'PASS' | 'FAIL' {
  if (input.snapPlane !== 'off') return 'FAIL'
  if (input.phase !== 'HEAD_FOLLOWING') return 'FAIL'
  if ((input.trieBucketsBitmask ?? 0) === 0) return 'FAIL'
  if (!input.balanceRpcOk) return 'FAIL'
  if (input.balanceLooksLikeFalseZero) return 'FAIL'
  return 'PASS'
}

function parseHexMask(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw & 0xffff
  if (typeof raw === 'string' && raw.length > 0) {
    const parsed = Number.parseInt(raw.replace(/^0x/i, ''), 16)
    return Number.isNaN(parsed) ? 0 : parsed & 0xffff
  }
  return 0
}

/** Extract {@link DevSwarmVerifyInput} from live `ethy_status` + `eth_getBalance` JSON-RPC replies. */
export function buildDevSwarmVerifyInput(
  statusResult: Record<string, unknown> | undefined,
  balanceReply: { result?: unknown; error?: { code?: number; message?: string } } | undefined,
  opts?: { expectNonZeroBalance?: boolean },
): DevSwarmVerifyInput {
  const machine = (statusResult?.machine ?? {}) as Record<string, unknown>
  const planes = (machine.planes ?? {}) as Record<string, unknown>
  const custody = (statusResult?.custody ?? {}) as Record<string, unknown>
  const snapPlane = typeof planes.snap === 'string' ? planes.snap : 'unknown'
  const phase = typeof statusResult?.phase === 'string' ? statusResult.phase : 'UNKNOWN'
  const trieBucketsBitmask = parseHexMask(custody.trieBucketsMask)
  const closedBucketsMask = parseHexMask(custody.closedBucketsMask)
  const balanceHex = typeof balanceReply?.result === 'string' ? balanceReply.result : undefined
  const balanceRpcOk =
    balanceReply !== undefined && balanceReply.error === undefined && balanceHex !== undefined
  const isZero = balanceHex === '0x0' || balanceHex === '0x00'
  const balanceLooksLikeFalseZero = opts?.expectNonZeroBalance === true && isZero
  return {
    snapPlane,
    phase,
    trieBucketsBitmask,
    closedBucketsMask,
    balanceRpcOk,
    balanceLooksLikeFalseZero,
  }
}
