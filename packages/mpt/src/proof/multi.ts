import { RLP } from '@ethereumjs/rlp'
import {
  KECCAK256_RLP,
  MapDB,
  bytesToUnprefixedHex,
  compareBytes,
  createAccountFromRLP,
  equalsBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

import { MerklePatriciaTrie } from '../mpt.ts'

import { updateMPTFromMerkleProof } from './proof.ts'

export type MultiProofVerifyErrorCode =
  | 'invalid_anchor'
  | 'proof_cap_exceeded'
  | 'unsorted_keys'
  | 'invalid_account_proof'
  | 'missing_parent_account'
  | 'invalid_storage_proof'

export type MultiProofAccountRow = {
  accountHash: Uint8Array
  accountRlpOrEmpty: Uint8Array
}

export type MultiProofSlotRow = {
  accountHash: Uint8Array
  slotHash: Uint8Array
  slotValOrEmpty: Uint8Array
}

export type VerifyMultiProofOpts = {
  keccak256?: (data: Uint8Array) => Uint8Array
  maxProofNodes?: number
  maxProofBytes?: number
}

export type VerifyMultiProofResult =
  | { ok: true }
  | { ok: false; code: MultiProofVerifyErrorCode; detail?: string }

function slotValCanonical(val: Uint8Array): boolean {
  if (val.length === 0) return true
  if (val.length > 32) return false
  return val[0] !== 0
}

/**
 * Verify account and storage inclusion or exclusion against one shared proof node set.
 */
export async function verifyMultiProof(
  root: Uint8Array,
  accounts: readonly MultiProofAccountRow[],
  slots: readonly MultiProofSlotRow[],
  proofNodes: readonly Uint8Array[],
  opts?: VerifyMultiProofOpts,
): Promise<VerifyMultiProofResult> {
  const keccak256 = opts?.keccak256 ?? keccak_256

  if (root.length !== 32) {
    return { ok: false, code: 'invalid_anchor', detail: 'root' }
  }
  if (
    opts?.maxProofNodes !== undefined &&
    (!Number.isFinite(opts.maxProofNodes) ||
      opts.maxProofNodes < 0 ||
      proofNodes.length > opts.maxProofNodes)
  ) {
    return { ok: false, code: 'proof_cap_exceeded' }
  }
  if (opts?.maxProofBytes !== undefined) {
    if (!Number.isFinite(opts.maxProofBytes) || opts.maxProofBytes < 0) {
      return { ok: false, code: 'proof_cap_exceeded' }
    }
    let proofBytes = 0
    for (const n of proofNodes) proofBytes += n.length
    if (proofBytes > opts.maxProofBytes) {
      return { ok: false, code: 'proof_cap_exceeded' }
    }
  }

  for (let i = 0; i < accounts.length; i++) {
    if (accounts[i]!.accountHash.length !== 32) {
      return { ok: false, code: 'invalid_account_proof' }
    }
    if (i > 0 && compareBytes(accounts[i]!.accountHash, accounts[i - 1]!.accountHash) <= 0) {
      return { ok: false, code: 'unsorted_keys' }
    }
  }
  for (let i = 0; i < slots.length; i++) {
    const a = slots[i]!
    if (a.accountHash.length !== 32 || a.slotHash.length !== 32) {
      return { ok: false, code: 'invalid_storage_proof' }
    }
    if (i > 0) {
      const b = slots[i - 1]!
      const c = compareBytes(a.accountHash, b.accountHash)
      if (c < 0 || (c === 0 && compareBytes(a.slotHash, b.slotHash) <= 0)) {
        return { ok: false, code: 'unsorted_keys' }
      }
    }
  }

  const sharedDb = new MapDB<string, string | Uint8Array>()
  const stateTrie = new MerklePatriciaTrie({
    db: sharedDb,
    useKeyHashing: false,
    useKeyHashingFunction: keccak256,
    root,
  })
  if (proofNodes.length > 0) {
    try {
      await updateMPTFromMerkleProof(stateTrie, [...proofNodes], false)
    } catch {
      return { ok: false, code: 'invalid_account_proof', detail: 'proof ingest' }
    }
  }

  const storageRoots = new Map<string, Uint8Array>()
  const rootIsEmpty = equalsBytes(root, KECCAK256_RLP)

  for (const row of accounts) {
    if (row.accountHash.length !== 32) {
      return { ok: false, code: 'invalid_account_proof' }
    }
    if (rootIsEmpty) {
      if (row.accountRlpOrEmpty.length !== 0) {
        return { ok: false, code: 'invalid_account_proof', detail: 'empty trie' }
      }
      continue
    }
    try {
      const got = await stateTrie.get(row.accountHash, true)
      if (row.accountRlpOrEmpty.length === 0) {
        if (got !== null) {
          return { ok: false, code: 'invalid_account_proof', detail: 'exclusion' }
        }
        continue
      }
      if (got === null || !equalsBytes(got, row.accountRlpOrEmpty)) {
        return { ok: false, code: 'invalid_account_proof', detail: 'inclusion' }
      }
      const acc = createAccountFromRLP(row.accountRlpOrEmpty)
      storageRoots.set(bytesToUnprefixedHex(row.accountHash), acc.storageRoot)
    } catch {
      return { ok: false, code: 'invalid_account_proof' }
    }
  }

  const storageTries = new Map<string, MerklePatriciaTrie>()

  for (const row of slots) {
    if (row.accountHash.length !== 32 || row.slotHash.length !== 32) {
      return { ok: false, code: 'invalid_storage_proof' }
    }
    if (!slotValCanonical(row.slotValOrEmpty)) {
      return { ok: false, code: 'invalid_storage_proof', detail: 'slot encoding' }
    }
    const parentHex = bytesToUnprefixedHex(row.accountHash)
    const storageRoot = storageRoots.get(parentHex)
    if (storageRoot === undefined) {
      return { ok: false, code: 'missing_parent_account' }
    }
    if (equalsBytes(storageRoot, KECCAK256_RLP)) {
      if (row.slotValOrEmpty.length !== 0) {
        return { ok: false, code: 'invalid_storage_proof', detail: 'empty trie' }
      }
      continue
    }
    let storageTrie = storageTries.get(parentHex)
    if (storageTrie === undefined) {
      storageTrie = new MerklePatriciaTrie({
        db: sharedDb,
        useKeyHashing: false,
        useKeyHashingFunction: keccak256,
        root: storageRoot,
      })
      storageTries.set(parentHex, storageTrie)
    }
    try {
      const proved = await storageTrie.get(row.slotHash, true)
      if (row.slotValOrEmpty.length === 0) {
        if (proved !== null) {
          return { ok: false, code: 'invalid_storage_proof', detail: 'exclusion' }
        }
      } else {
        const encoded = RLP.encode(row.slotValOrEmpty)
        if (proved === null || !equalsBytes(proved, encoded)) {
          return { ok: false, code: 'invalid_storage_proof', detail: 'inclusion' }
        }
      }
    } catch {
      return { ok: false, code: 'invalid_storage_proof' }
    }
  }

  return { ok: true }
}
