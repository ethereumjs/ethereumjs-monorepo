import type { ChainConfig, GenesisState } from '@ethereumjs/common'
import { Common } from '@ethereumjs/common'
import { MerklePatriciaTrie, createMerkleProof } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import type { FlatStateManager } from '@ethereumjs/statemanager'
import {
  KECCAK256_NULL,
  KECCAK256_RLP,
  bigIntToUnpaddedBytes,
  createBinaryAccount,
  equalsBytes,
  hexToBytes,
  isHexString,
  unpadBytes,
  unprefixedHexToBytes,
} from '@ethereumjs/util'

import type { EthySyncMode } from '../cli/args.ts'
import { ethyKeccak256 } from '../crypto/keccak.ts'
import type { SubtreeCustodyRegistry } from '../custody/subtreeCustodyRegistry.ts'
import type { ResolvedEthyNetwork } from '../net/networkConfig.ts'
import type { SnapPivotStore } from '../persist/snapStore.ts'
import { createSnapBuckets, syncBucketCursorFields } from '../spine/buckets.ts'
import type { EthySpine } from '../spine/types.ts'

export const MAX_GENESIS_ALLOC_ACCOUNTS = 50_000

export const GENESIS_BAL_EMPTY_DIAGNOSTIC =
  'Peer does not retain BALs back to genesis #1 — trying ETHY/0 peers or SNAP/1 gap-fill'

export type GenesisBalResult =
  | { ok: true; stateRoot: Uint8Array; closedMask: number }
  | { ok: false; reason: 'alloc_too_large' | 'state_root_mismatch' | 'no_alloc' }

export function formatAmsterdamWaitNotice(wait: {
  hardfork: string
  activateAt?: bigint
}): string {
  const when = wait.activateAt !== undefined ? wait.activateAt.toString() : 'unscheduled'
  return `Pre-Amsterdam (${wait.hardfork}): waiting for Amsterdam activation (${when})`
}

export function eip7928ActiveAtHardfork(chain: ChainConfig, hardfork: string): boolean {
  try {
    return new Common({ chain, hardfork }).isActivatedEIP(7928)
  } catch {
    return false
  }
}

export function genesisBalEligible(opts: {
  resolved: ResolvedEthyNetwork
  syncMode: EthySyncMode
  connectCount: number
  hasDiskPivot: boolean
  fresh: boolean
}): boolean {
  if (!opts.resolved.amsterdamAtGenesis) return false
  if (opts.syncMode === 'genesis-bal') return true
  if (opts.connectCount > 0) return false
  const noPivot = opts.fresh || !opts.hasDiskPivot
  if (!noPivot) return false
  if (opts.resolved.source === 'genesis' || opts.resolved.source === 'dev') return true
  if (opts.syncMode === 'auto' && opts.resolved.genesisAlloc !== undefined) return true
  return false
}

export type GenesisBalEmptyTracker = {
  failures: Map<string, number>
  diagnosticPosted: boolean
}

export function createGenesisBalEmptyTracker(): GenesisBalEmptyTracker {
  return { failures: new Map(), diagnosticPosted: false }
}

/**
 * Record an empty/missing eth/71 BAL for genesis block #1 (peer fault).
 * After every connected ETH peer has failed twice, returns `'exhausted'`.
 */
export function noteEmptyGenesisBalPeer(
  tracker: GenesisBalEmptyTracker,
  peerId: string,
  connectedEthPeerIds: readonly string[],
): 'continue' | 'exhausted' {
  if (tracker.diagnosticPosted) return 'exhausted'
  const next = (tracker.failures.get(peerId) ?? 0) + 1
  tracker.failures.set(peerId, next)
  if (connectedEthPeerIds.length === 0) return 'continue'
  const allFailedTwice = connectedEthPeerIds.every((id) => (tracker.failures.get(id) ?? 0) >= 2)
  if (!allFailedTwice) return 'continue'
  tracker.diagnosticPosted = true
  return 'exhausted'
}

function addressBytes(key: string): Uint8Array {
  const hex = key.startsWith('0x') || key.startsWith('0X') ? key.slice(2) : key
  return hexToBytes(`0x${hex.padStart(40, '0')}`)
}

function padTo32(bytes: Uint8Array): Uint8Array {
  if (bytes.length === 32) return bytes
  const out = new Uint8Array(32)
  out.set(bytes, 32 - Math.min(32, bytes.length))
  return out
}

function compareBytes32(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < 32; i++) {
    const d = a[i]! - b[i]!
    if (d !== 0) return d
  }
  return 0
}

async function storageTrieAndSlots(storage: Array<[string, string]> | undefined): Promise<{
  storageRoot: Uint8Array
  slots: Array<{ slotHash: Uint8Array; value: Uint8Array }>
}> {
  if (storage === undefined || storage.length === 0) {
    return { storageRoot: KECCAK256_RLP, slots: [] }
  }
  const storageTrie = new MerklePatriciaTrie({ useKeyHashing: true })
  const slots: Array<{ slotHash: Uint8Array; value: Uint8Array }> = []
  for (const [k, val] of storage) {
    const storageKey = isHexString(k) ? hexToBytes(k) : unprefixedHexToBytes(k)
    const valueBytes = isHexString(val) ? hexToBytes(val) : unprefixedHexToBytes(val)
    const padded = padTo32(valueBytes)
    await storageTrie.put(storageKey, RLP.encode(unpadBytes(valueBytes)))
    slots.push({ slotHash: ethyKeccak256(padTo32(storageKey)), value: padded })
  }
  return { storageRoot: storageTrie.root(), slots }
}

/** Materialize genesis alloc as pivot #0, verify the MPT state root, and emit ETHY/0 proof sidecars (WP-23a). */
export async function materializeGenesisPivot(opts: {
  alloc: GenesisState | undefined
  expectedStateRoot: Uint8Array
  genesisHash?: Uint8Array
  stateManager: FlatStateManager
  snapStore: SnapPivotStore
  registry: SubtreeCustodyRegistry
  custodyBuckets: readonly number[]
  fullCustody: boolean
}): Promise<GenesisBalResult> {
  if (opts.alloc === undefined) {
    return { ok: false, reason: 'no_alloc' }
  }
  const entries = Object.entries(opts.alloc)
  if (entries.length > MAX_GENESIS_ALLOC_ACCOUNTS) {
    return { ok: false, reason: 'alloc_too_large' }
  }

  // Build the canonical genesis state MPT once for both root verification and ETHY/0 boundary proofs.
  const stateTrie = new MerklePatriciaTrie({ useKeyHashing: false })
  const perBucket = Array.from({ length: 16 }, () => [] as Uint8Array[])
  const batch: Array<{ accountHash: Uint8Array; binaryAccount: Uint8Array }> = []
  const codesToPersist: Array<{ codeHash: Uint8Array; code: Uint8Array }> = []
  const slotsToPersist: Array<{
    accountHash: Uint8Array
    slots: Array<{ slotHash: Uint8Array; value: Uint8Array }>
  }> = []
  let maxGlobalHash: Uint8Array | undefined

  for (const [key, value] of entries) {
    const address = addressBytes(key)
    const accountHash = ethyKeccak256(address)
    let nonce = 0n
    let balance = 0n
    let code: Uint8Array | undefined
    let storageRoot = KECCAK256_RLP
    let slots: Array<{ slotHash: Uint8Array; value: Uint8Array }> = []
    if (typeof value === 'string') {
      balance = BigInt(value)
    } else {
      const [bal, codeHex, storage, nonceHex] = value
      if (bal !== undefined) balance = BigInt(bal)
      if (nonceHex !== undefined) nonce = BigInt(nonceHex)
      if (codeHex !== undefined) {
        code = isHexString(codeHex) ? hexToBytes(codeHex) : unprefixedHexToBytes(codeHex)
      }
      const stor = await storageTrieAndSlots(storage)
      storageRoot = stor.storageRoot
      slots = stor.slots
    }
    const codeHash = code !== undefined && code.length > 0 ? ethyKeccak256(code) : KECCAK256_NULL
    const accountRlp = RLP.encode([
      bigIntToUnpaddedBytes(nonce),
      bigIntToUnpaddedBytes(balance),
      storageRoot,
      codeHash,
    ])
    await stateTrie.put(accountHash, accountRlp)

    const binaryAccount = createBinaryAccount({ nonce, balance, storageRoot, codeHash })
    batch.push({ accountHash, binaryAccount })
    if (code !== undefined && code.length > 0) {
      codesToPersist.push({ codeHash, code })
    }
    if (slots.length > 0) {
      slotsToPersist.push({ accountHash, slots })
    }
    const nibble = accountHash[0]! >> 4
    const row = new Uint8Array(136)
    row.set(accountHash, 0)
    row.set(binaryAccount, 32)
    perBucket[nibble]!.push(row)
    if (maxGlobalHash === undefined || compareBytes32(accountHash, maxGlobalHash) > 0) {
      maxGlobalHash = accountHash
    }
  }

  const computedRoot = stateTrie.root()
  if (!equalsBytes(computedRoot, opts.expectedStateRoot)) {
    return { ok: false, reason: 'state_root_mismatch' }
  }

  const genesisHash = opts.genesisHash ?? new Uint8Array(32)
  opts.snapStore.activatePivot({
    blockNumber: 0n,
    blockHash: genesisHash,
    stateRoot: opts.expectedStateRoot,
  })

  for (const { codeHash, code } of codesToPersist) {
    opts.stateManager.putCodeByHash(codeHash, code, { clean: true })
    opts.snapStore.appendCode(codeHash, code)
  }
  for (const { accountHash, slots } of slotsToPersist) {
    opts.stateManager.putSnapStorageBatch(accountHash, slots, { clean: true })
    await opts.snapStore.appendStorageSlots(accountHash, slots)
  }
  if (batch.length > 0) {
    opts.stateManager.putSnapBinaryAccountsBatch(batch)
  }

  const buckets = createSnapBuckets()
  for (let b = 0; b < 16; b++) {
    const rows = perBucket[b]!
    rows.sort(compareBytes32)
    const bucket = buckets[b]!
    bucket.accountsLoaded = rows.length
    bucket.status = 'done'
    syncBucketCursorFields(bucket)
    if (rows.length > 0) {
      const slab = new Uint8Array(rows.length * 136)
      for (let i = 0; i < rows.length; i++) {
        slab.set(rows[i]!, i * 136)
      }
      const originHash = new Uint8Array(rows[0]!.subarray(0, 32))
      const lastHash = new Uint8Array(rows[rows.length - 1]!.subarray(0, 32))
      const hasRight =
        maxGlobalHash !== undefined && compareBytes32(lastHash, maxGlobalHash) < 0 ? 1 : 0
      const leftProof = await createMerkleProof(stateTrie, originHash)
      const rightProof = equalsBytes(originHash, lastHash)
        ? []
        : await createMerkleProof(stateTrie, lastHash)
      const proofNodes = [...leftProof, ...rightProof]
      await opts.snapStore.appendVerifiedSlabAsync(b, slab, buckets, 'prefix', {
        slabByteOffset: 0,
        slabByteLength: slab.length,
        originHash,
        lastHash,
        hasRight,
        chunkStateRoot: opts.expectedStateRoot,
        chunkBlockNumber: 0n,
        proofNodes,
      })
    }
  }

  const closedMask = opts.fullCustody
    ? 0xffff
    : opts.custodyBuckets.reduce((mask, b) => mask | (1 << b), 0)
  for (let b = 0; b < 16; b++) {
    if ((closedMask & (1 << b)) === 0) continue
    opts.snapStore.updateCustodyPlane(b, { accounts: true, code: true, storage: true })
    opts.registry.scheduleBuildFromSlabs(b)
  }
  opts.snapStore.flushBuckets(buckets)
  opts.snapStore.persistEthyBucketsBitmask(closedMask)
  opts.snapStore.markBaseSyncComplete(0n)
  await opts.registry.waitForPending()
  await opts.registry.verifyAnchor(0n, opts.expectedStateRoot)
  return { ok: true, stateRoot: opts.expectedStateRoot, closedMask }
}

export function applyGenesisBalSpine(
  spine: EthySpine,
  stateRoot: Uint8Array,
  closedMask: number,
): void {
  spine.pivotBlockNumber = 0n
  spine.lastVerifiedBlockNumber = 0n
  spine.headBlockNumber = 0n
  spine.headStateRoot = stateRoot
  spine.pivotStateRoot = stateRoot
  spine.syncTransport = 'genesis-bal'
  spine.phase = 'BAL_CATCHUP'
  spine.closedBucketsMask = closedMask
  spine.ethyBucketsBitmask = closedMask
  spine.ethyCodeBucketsBitmask = closedMask
  spine.ethyStorageBucketsBitmask = closedMask
  for (const bucket of spine.snapBuckets) {
    bucket.status = 'done'
    syncBucketCursorFields(bucket)
  }
}
