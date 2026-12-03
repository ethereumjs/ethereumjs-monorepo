export type DevSwarmVerifyInput = {
  snapPlane: 'off' | 'active' | 'prewarming' | string
  phase: string
  trieBucketsBitmask?: number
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
