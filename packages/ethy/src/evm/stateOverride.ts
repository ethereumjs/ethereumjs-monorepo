import type { FlatStateManager } from '@ethereumjs/statemanager'
import { applyStateOverride as applyVMStateOverride } from '@ethereumjs/vm'
import type { JsonRpcError } from '../rpc/types.ts'

function err(code: number, message: string): { error: JsonRpcError } {
  return { error: { code, message } }
}

export async function applyStateOverride(
  overlay: FlatStateManager,
  override: unknown,
): Promise<{ ok: true } | { error: JsonRpcError }> {
  const result = await applyVMStateOverride(overlay, override)
  return result.ok ? result : err(-32602, result.reason)
}
