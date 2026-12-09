import { verifyMultiProof } from '@ethereumjs/mpt'

import { MAX_STATY_MESSAGE_BYTES, MAX_STATY_PROOF_NODES } from './constants.ts'

export type StatyVerifyErrorCode =
  | 'invalid_anchor'
  | 'proof_cap_exceeded'
  | 'unsorted_keys'
  | 'invalid_account_proof'
  | 'missing_parent_account'
  | 'invalid_storage_proof'

export type StatyMultiProofGroup = {
  anchorStateRoot: Uint8Array
  accounts: Array<{ accountHash: Uint8Array; accountRlpOrEmpty: Uint8Array }>
  slots: Array<{ accountHash: Uint8Array; slotHash: Uint8Array; slotValOrEmpty: Uint8Array }>
  proofNodes: Uint8Array[]
}

export type StatyMultiProofVerifyResult =
  | { ok: true }
  | { ok: false; code: StatyVerifyErrorCode; detail?: string }

/**
 * Pure STATY/0 multi-proof verifier for EPOCH_PART and WITNESSES anchor groups.
 * Populates one shared in-memory MapDB from `proofNodes[]` (O(P) hashes using `keccak256`)
 * and verifies every account against `anchorStateRoot` and every storage slot against its
 * proven parent account's `storageRoot`.
 */
export async function verifyStatyMultiProof(
  group: StatyMultiProofGroup,
  keccak256: (data: Uint8Array) => Uint8Array,
): Promise<StatyMultiProofVerifyResult> {
  const result = await verifyMultiProof(
    group.anchorStateRoot,
    group.accounts,
    group.slots,
    group.proofNodes,
    {
      keccak256,
      maxProofNodes: MAX_STATY_PROOF_NODES,
      maxProofBytes: MAX_STATY_MESSAGE_BYTES,
    },
  )
  if (!result.ok && result.code === 'invalid_anchor') {
    return { ...result, detail: 'anchorStateRoot' }
  }
  return result
}
