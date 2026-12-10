import { MerklePatriciaTrie, createMerkleProof, verifyMerkleProof } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import {
  KECCAK256_NULL,
  KECCAK256_RLP,
  MapDB,
  bytesToBigInt,
  bytesToHex,
  bytesToUnprefixedHex,
  createAccountFromRLP,
  equalsBytes,
} from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'

import { dataHex, quantityHex } from './quantities.ts'

import type { BucketSubtreeTrie } from '../custody/bucketSubtreeTrie.ts'
import type { SubtreeCustodyRegistry, VerifiedAnchor } from '../custody/subtreeCustodyRegistry.ts'
import type { StatyMultiProofGroup } from '../staty/multiProofVerify.ts'

export const MAX_PROOF_STORAGE_KEYS = 256

export type AccountProofJSON = {
  address: string
  accountProof: string[]
  balance: string
  codeHash: string
  nonce: string
  storageHash: string
  storageProof: Array<{ key: string; value: string; proof: string[] }>
}

const mptOpts = {
  useKeyHashing: false,
  useKeyHashingFunction: ethyKeccak256,
}

export async function extractEip1186ProofFromNodes(
  stateRoot: Uint8Array,
  accountHash: Uint8Array,
  slotHashes: readonly Uint8Array[],
  proofNodes: readonly Uint8Array[],
  keccak256: (data: Uint8Array) => Uint8Array,
): Promise<
  | {
      accountRlp: Uint8Array | null
      accountProof: Uint8Array[]
      storageProof: Array<{ key: Uint8Array; value: Uint8Array; proof: Uint8Array[] }>
    }
  | undefined
> {
  const sharedDb = new MapDB<string, string | Uint8Array>()
  const stateTrie = new MerklePatriciaTrie({
    db: sharedDb,
    useKeyHashing: false,
    useKeyHashingFunction: keccak256,
    root: stateRoot,
  })
  try {
    for (const n of proofNodes) {
      const key = bytesToUnprefixedHex(keccak256(n))
      await sharedDb.put(key, n)
    }
    const accountProof = await createMerkleProof(stateTrie, accountHash)
    const accountRlp = await stateTrie.get(accountHash, true)
    const storageProof: Array<{ key: Uint8Array; value: Uint8Array; proof: Uint8Array[] }> = []
    let storageRoot = KECCAK256_RLP
    if (accountRlp !== null && accountRlp.length > 0) {
      const acc = createAccountFromRLP(accountRlp)
      storageRoot = acc.storageRoot
    }
    if (equalsBytes(storageRoot, KECCAK256_RLP) || accountRlp === null || accountRlp.length === 0) {
      for (const slotHash of slotHashes) {
        storageProof.push({ key: slotHash, value: new Uint8Array(0), proof: [] })
      }
      return { accountRlp, accountProof, storageProof }
    }
    const storageTrie = new MerklePatriciaTrie({
      db: sharedDb,
      useKeyHashing: false,
      useKeyHashingFunction: keccak256,
      root: storageRoot,
    })
    for (const slotHash of slotHashes) {
      const proof = await createMerkleProof(storageTrie, slotHash)
      const leaf = await storageTrie.get(slotHash, true)
      let value = new Uint8Array(0)
      if (leaf !== null && leaf.length > 0) {
        const decoded = RLP.decode(leaf)
        value = decoded instanceof Uint8Array ? new Uint8Array(decoded) : new Uint8Array(0)
      }
      storageProof.push({ key: slotHash, value, proof })
    }
    return { accountRlp, accountProof, storageProof }
  } catch {
    return undefined
  }
}

export type ProofStorageKey = {
  rawKey: Uint8Array
  slotHash: Uint8Array
}

function emptyAccountProofJSON(address: string): AccountProofJSON {
  return {
    address,
    accountProof: [],
    balance: '0x0',
    codeHash: bytesToHex(KECCAK256_NULL),
    nonce: '0x0',
    storageHash: bytesToHex(KECCAK256_RLP),
    storageProof: [],
  }
}

export async function buildClosedWorldProof(opts: {
  registry: SubtreeCustodyRegistry
  anchor: VerifiedAnchor
  anchorId?: string | bigint
  accountHash: Uint8Array
  storageKeys: readonly ProofStorageKey[]
  addressHex: string
}): Promise<AccountProofJSON | { error: string }> {
  const bucket = opts.accountHash[0]! >> 4
  const trie = opts.registry.trie(bucket)
  if (trie === undefined) {
    return { error: 'Trie proofs are still warming up' }
  }
  const armedMask = opts.registry.trieBucketsBitmask()
  if ((armedMask & (1 << bucket)) === 0) {
    return { error: 'Open-world bucket requires custodian witness' }
  }
  const anchorSlot = opts.anchor.slots[bucket]
  if (anchorSlot === undefined) {
    return { error: 'Trie proofs are still warming up' }
  }
  const localSlot = trie.branchSlotReference()
  if (
    anchorSlot.length !== localSlot.length ||
    (anchorSlot.length > 0 && !equalsBytes(anchorSlot, localSlot))
  ) {
    return { error: 'Trie proofs are still warming up' }
  }

  const accountProofNodes = [
    opts.anchor.rootNodeRlp,
    ...(await trie.accountTrie().createProof(opts.accountHash, opts.anchorId)),
  ]
  const accountVal = await trie.accountTrie().get(opts.accountHash, opts.anchorId)

  try {
    await verifyMerkleProof(opts.accountHash, accountProofNodes, {
      root: opts.anchor.stateRoot,
      ...mptOpts,
    })
  } catch {
    return { error: 'Internal proof self-check failed' }
  }

  if (accountVal === null || accountVal.length === 0) {
    const storageProof = opts.storageKeys.map(({ rawKey }) => ({
      key: quantityHex(bytesToBigInt(rawKey)),
      value: '0x0',
      proof: [] as string[],
    }))
    return {
      ...emptyAccountProofJSON(opts.addressHex),
      accountProof: accountProofNodes.map((n) => dataHex(n)),
      storageProof,
    }
  }

  const acc = createAccountFromRLP(accountVal)
  const storageTrie = await trie.openExistingStorageTrie(opts.accountHash)
  const storageProofOut: AccountProofJSON['storageProof'] = []
  for (const { rawKey, slotHash } of opts.storageKeys) {
    const keyHex = quantityHex(bytesToBigInt(rawKey))
    if (storageTrie === undefined && !equalsBytes(acc.storageRoot, KECCAK256_RLP)) {
      return { error: 'Storage trie unavailable for proof' }
    }
    if (storageTrie === undefined || equalsBytes(acc.storageRoot, KECCAK256_RLP)) {
      storageProofOut.push({ key: keyHex, value: '0x0', proof: [] })
      continue
    }
    const proofNodes = await storageTrie.createProof(slotHash, opts.anchorId)
    try {
      await verifyMerkleProof(slotHash, proofNodes, {
        root: acc.storageRoot,
        ...mptOpts,
      })
    } catch {
      return { error: 'Internal storage proof self-check failed' }
    }
    const leaf = await storageTrie.get(slotHash, opts.anchorId)
    let value = '0x0'
    if (leaf !== null && leaf.length > 0) {
      const decoded = RLP.decode(leaf)
      const bytes = decoded instanceof Uint8Array ? decoded : new Uint8Array(0)
      value = quantityHex(bytes.length > 0 ? bytesToBigInt(bytes) : 0n)
    }
    storageProofOut.push({
      key: keyHex,
      value,
      proof: proofNodes.map((n) => dataHex(n)),
    })
  }

  return {
    address: opts.addressHex,
    accountProof: accountProofNodes.map((n) => dataHex(n)),
    balance: quantityHex(acc.balance),
    codeHash: bytesToHex(acc.codeHash),
    nonce: quantityHex(acc.nonce),
    storageHash: bytesToHex(acc.storageRoot),
    storageProof: storageProofOut,
  }
}

export function accountProofFromWitnessGroup(
  group: StatyMultiProofGroup,
  stateRoot: Uint8Array,
  accountHash: Uint8Array,
  storageKeys: readonly ProofStorageKey[],
  addressHex: string,
  extracted: Awaited<ReturnType<typeof extractEip1186ProofFromNodes>>,
): AccountProofJSON | { error: string } {
  if (extracted === undefined) {
    return { error: 'Witness proof extraction failed' }
  }
  const accountHit = group.accounts.find((a) => equalsBytes(a.accountHash, accountHash))
  if (accountHit === undefined) {
    return { error: 'Witness missing account' }
  }
  const storageProof: AccountProofJSON['storageProof'] = []
  for (const { rawKey, slotHash } of storageKeys) {
    const keyHex = quantityHex(bytesToBigInt(rawKey))
    const hit = group.slots.find(
      (s) => equalsBytes(s.accountHash, accountHash) && equalsBytes(s.slotHash, slotHash),
    )
    const row = extracted.storageProof.find((p) => equalsBytes(p.key, slotHash))
    const proof = row?.proof.map((n) => dataHex(n)) ?? []
    const val =
      hit !== undefined && hit.slotValOrEmpty.length > 0
        ? quantityHex(bytesToBigInt(hit.slotValOrEmpty))
        : '0x0'
    storageProof.push({ key: keyHex, value: val, proof })
  }
  if (accountHit.accountRlpOrEmpty.length === 0) {
    return {
      ...emptyAccountProofJSON(addressHex),
      accountProof: extracted.accountProof.map((n) => dataHex(n)),
      storageProof,
    }
  }
  const acc = createAccountFromRLP(accountHit.accountRlpOrEmpty)
  void stateRoot
  return {
    address: addressHex,
    accountProof: extracted.accountProof.map((n) => dataHex(n)),
    balance: quantityHex(acc.balance),
    codeHash: bytesToHex(acc.codeHash),
    nonce: quantityHex(acc.nonce),
    storageHash: bytesToHex(acc.storageRoot),
    storageProof,
  }
}

export function isLocalCustodyBucket(
  registry: SubtreeCustodyRegistry,
  accountHash: Uint8Array,
): boolean {
  const bucket = accountHash[0]! >> 4
  return (registry.trieBucketsBitmask() & (1 << bucket)) !== 0
}

export type { BucketSubtreeTrie }
