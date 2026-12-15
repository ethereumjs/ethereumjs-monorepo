import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { verifyMerkleRangeProof } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import {
  BINARY_ACCOUNT_SIZE,
  accountToBinaryAccount,
  bytesToUnprefixedHex,
  compareBytes,
  createAccountFromRLP,
  equalsBytes,
} from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'
import { appendProofRecordSync, proofSidecarPathForJournal } from '../persist/proofSidecar.ts'
import {
  FINALITY_SAFETY_DEPTH_BLOCKS,
  MACRO_GENERATION_GRID_BLOCKS,
} from '../sync/blockCalendar.ts'

import { encodeRootBranch } from './rootBranchAssembler.ts'

import type { StatyMultiProofGroup } from '../staty/multiProofVerify.ts'
import type { BucketSubtreeTrie } from './bucketSubtreeTrie.ts'

function compareBytes32(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a[i]! < b[i]!) return -1
    if (a[i]! > b[i]!) return 1
  }
  return a.length - b.length
}

export type WitnessBuildQuery = { accountHash: Uint8Array; slotHashes: Uint8Array[] }

const MAX_PROOF_NODES = 4096
const MAX_WITNESS_BYTES = 512 * 1024
const ACCOUNT_SLAB_ROW_BYTES = 32 + BINARY_ACCOUNT_SIZE

function dedupeProofNodes(nodes: Uint8Array[]): Uint8Array[] {
  const seen = new Set<string>()
  const out: Uint8Array[] = []
  for (const n of nodes) {
    const id = bytesToUnprefixedHex(ethyKeccak256(n))
    if (seen.has(id)) continue
    seen.add(id)
    out.push(n)
  }
  return out
}

/**
 * Build a single-anchor `0x0c STATE_WITNESS` group from live bucket tries (WP-16f).
 * Both proof nodes AND reported account/slot values are read consistently at `opts.anchorId`.
 */
export async function buildLiveWitnessGroup(opts: {
  anchorBlock: bigint
  anchorStateRoot: Uint8Array
  rootNodeRlp: Uint8Array
  trie: BucketSubtreeTrie
  armed: boolean
  anchorId?: string | bigint
  maxBytes?: number
  queries: readonly WitnessBuildQuery[]
}): Promise<StatyMultiProofGroup | undefined> {
  if (!opts.armed) return undefined
  const byteLimit =
    opts.maxBytes !== undefined && opts.maxBytes > 0
      ? Math.min(opts.maxBytes, MAX_WITNESS_BYTES)
      : MAX_WITNESS_BYTES

  const accounts: StatyMultiProofGroup['accounts'] = []
  const slots: StatyMultiProofGroup['slots'] = []
  const proofNodes: Uint8Array[] = [opts.rootNodeRlp]
  let bytes = opts.rootNodeRlp.length
  if (bytes > byteLimit) return undefined

  for (const q of opts.queries) {
    if (q.accountHash.length !== 32) continue
    if (q.accountHash[0]! >> 4 !== opts.trie.bucket) continue
    const accountProof = await opts.trie.accountTrie().createProof(q.accountHash, opts.anchorId)
    for (const n of accountProof) {
      bytes += n.length
      if (proofNodes.length >= MAX_PROOF_NODES || bytes > byteLimit) {
        return undefined
      }
      proofNodes.push(n)
    }
    const accountVal = await opts.trie.accountTrie().get(q.accountHash, opts.anchorId)
    accounts.push({
      accountHash: q.accountHash,
      accountRlpOrEmpty: accountVal ?? new Uint8Array(0),
    })

    if (q.slotHashes.length > 0) {
      const storageTrie = await opts.trie.openExistingStorageTrie(q.accountHash)
      for (const slotHash of q.slotHashes) {
        if (storageTrie === undefined) {
          slots.push({ accountHash: q.accountHash, slotHash, slotValOrEmpty: new Uint8Array(0) })
          continue
        }
        const slotProof = await storageTrie.createProof(slotHash, opts.anchorId)
        for (const n of slotProof) {
          bytes += n.length
          if (proofNodes.length >= MAX_PROOF_NODES || bytes > byteLimit) {
            return undefined
          }
          proofNodes.push(n)
        }
        const slotLeaf = await storageTrie.get(slotHash, opts.anchorId)
        let slotValOrEmpty: Uint8Array = new Uint8Array(0)
        if (slotLeaf !== null && slotLeaf.length > 0) {
          const decodedLeaf = RLP.decode(slotLeaf)
          slotValOrEmpty =
            decodedLeaf instanceof Uint8Array ? new Uint8Array(decodedLeaf) : new Uint8Array(0)
        }
        slots.push({
          accountHash: q.accountHash,
          slotHash,
          slotValOrEmpty,
        })
      }
    }
  }

  if (accounts.length === 0 && slots.length === 0) return undefined

  accounts.sort((a, b) => compareBytes32(a.accountHash, b.accountHash))
  slots.sort((a, b) => {
    const ac = compareBytes32(a.accountHash, b.accountHash)
    if (ac !== 0) return ac
    return compareBytes32(a.slotHash, b.slotHash)
  })

  return {
    anchorStateRoot: opts.anchorStateRoot,
    accounts,
    slots,
    proofNodes: dedupeProofNodes(proofNodes),
  }
}

const MAX_CHUNK_SLAB_BYTES = 384 * 1024

/** Finality gate for `G = 1024` macro export (WP-17 Item K / N). */
export function macroPivotExportAllowed(
  anchorBlock: bigint,
  head: bigint | undefined,
  clFinalized: bigint | undefined,
  p2pOnly: boolean,
): boolean {
  if (anchorBlock % MACRO_GENERATION_GRID_BLOCKS !== 0n) return false
  if (clFinalized !== undefined && anchorBlock <= clFinalized) return true
  if (p2pOnly || clFinalized === undefined) {
    return head !== undefined && head >= anchorBlock + FINALITY_SAFETY_DEPTH_BLOCKS
  }
  return false
}

/**
 * Per-node macro export SSD-wear stride (`2G = 2,048` or `4G = 4,096` blocks) with
 * deterministic node-ID phase offset so the swarm refreshes every `1,024` blocks while
 * each laptop cuts write amplification by 2x-4x (WP-17 Item K).
 */
export function shouldExportMacroGenerationForNode(opts: {
  anchorBlock: bigint
  nodeId: Uint8Array
  strideMultiple?: 1 | 2 | 4
  macroGridBlocks?: bigint
}): boolean {
  const grid = opts.macroGridBlocks ?? MACRO_GENERATION_GRID_BLOCKS
  if (opts.anchorBlock <= 0n || opts.anchorBlock % grid !== 0n) return false
  const stride = opts.strideMultiple ?? 2
  if (stride <= 1) return true
  const hash = ethyKeccak256(opts.nodeId)
  const phase = BigInt(hash[0]! % stride)
  const genIndex = opts.anchorBlock / grid
  return genIndex % BigInt(stride) === phase
}

/** Deterministic `0..maxJitterMs` (default 15 min) macro export stagger per `(nodeId, G)`. */
export function macroExportJitterMs(
  nodeId: Uint8Array,
  anchorBlock: bigint,
  maxJitterMs = 15 * 60_000,
): number {
  if (maxJitterMs <= 0) return 0
  const seed = new Uint8Array(nodeId.length + 8)
  seed.set(nodeId, 0)
  let g = anchorBlock
  for (let i = 7; i >= 0; i--) {
    seed[nodeId.length + i] = Number(g & 0xffn)
    g >>= 8n
  }
  const h = ethyKeccak256(seed)
  const u32 = ((h[0]! << 24) | (h[1]! << 16) | (h[2]! << 8) | h[3]!) >>> 0
  return u32 % maxJitterMs
}

/** Dual-generation grace retention (`128..256` blocks overlap) so in-flight joiners finish cleanly. */
export function shouldRetainPreviousMacroGeneration(
  currentHead: bigint,
  newGenerationBlock: bigint,
  graceBlocks = 192n,
): boolean {
  return currentHead < newGenerationBlock + graceBlocks
}

export type PivotChunkExportRow = { key: Uint8Array; value: Uint8Array }

export type PivotChunkExportResult = {
  binPath: string
  proofPath: string
  originHash: Uint8Array
  lastHash: Uint8Array
  hasRight: number
  accountCount: number
}

/**
 * Macro-grid export: sorted 136-byte `BinaryAccount` slab shard + full-root-verified
 * boundary proof sidecar (WP-16f).
 */
export async function exportPivotAccountChunks(opts: {
  trie: BucketSubtreeTrie
  anchorBlock: bigint
  anchorStateRoot: Uint8Array
  rootNodeRlp: Uint8Array
  outDir: string
  bucket: number
  macroGridBlocks?: bigint
  maxChunkBytes?: number
  anchorId?: string | bigint
  exportAllowed?: boolean
}): Promise<PivotChunkExportResult[]> {
  if (opts.exportAllowed === false) return []
  if (opts.anchorBlock % (opts.macroGridBlocks ?? MACRO_GENERATION_GRID_BLOCKS) !== 0n) {
    return []
  }
  if (!equalsBytes(ethyKeccak256(opts.rootNodeRlp), opts.anchorStateRoot)) {
    throw new Error('Pivot chunk export: rootNodeRlp does not match anchorStateRoot')
  }

  const chunkLimit = Math.max(ACCOUNT_SLAB_ROW_BYTES, opts.maxChunkBytes ?? MAX_CHUNK_SLAB_BYTES)
  const out: PivotChunkExportResult[] = []
  let chunkStart = 0
  let slabBytes = 0
  let chunkRows: PivotChunkExportRow[] = []

  const flushChunk = async (hasMore: boolean) => {
    if (chunkRows.length === 0) return
    const slice = chunkRows
    const origin = slice[0]!.key
    const last = slice[slice.length - 1]!.key
    const boundary = await opts.trie
      .accountTrie()
      .createRangeBoundaryProof(origin, last, opts.anchorId)
    const proofNodes = dedupeProofNodes([opts.rootNodeRlp, ...boundary])

    // Self-verify against the FULL world anchorStateRoot before persisting anything!
    const ok = await verifyMerkleRangeProof(
      opts.anchorStateRoot,
      origin,
      last,
      slice.map((r) => r.key),
      slice.map((r) => r.value),
      proofNodes,
      ethyKeccak256,
    )
    if (!ok) throw new Error('Pivot chunk range proof failed against anchorStateRoot before write')

    const slab = new Uint8Array(slice.length * ACCOUNT_SLAB_ROW_BYTES)
    let off = 0
    for (const r of slice) {
      slab.set(r.key, off)
      off += 32
      const binaryAcc = accountToBinaryAccount(createAccountFromRLP(r.value))
      slab.set(binaryAcc, off)
      off += BINARY_ACCOUNT_SIZE
    }

    const binName = `accounts/${opts.bucket.toString(16)}.${chunkStart}.bin`
    const binPath = path.join(opts.outDir, binName)
    const proofPath = proofSidecarPathForJournal(binPath)
    await fs.mkdir(path.dirname(binPath), { recursive: true })
    await fs.writeFile(binPath, slab)

    const hasRight = hasMore ? 1 : 0
    appendProofRecordSync(proofPath, {
      slabByteOffset: 0,
      slabByteLength: slab.length,
      originHash: origin,
      lastHash: last,
      hasRight,
      chunkStateRoot: opts.anchorStateRoot,
      chunkBlockNumber: opts.anchorBlock,
      proofNodes,
    })
    out.push({
      binPath,
      proofPath,
      originHash: origin,
      lastHash: last,
      hasRight,
      accountCount: slice.length,
    })
    chunkStart += slice.length
    chunkRows = []
    slabBytes = 0
  }

  for await (const row of opts.trie.accountTrie().walkLeaves(opts.anchorId)) {
    if (slabBytes > 0 && slabBytes + ACCOUNT_SLAB_ROW_BYTES > chunkLimit) {
      await flushChunk(true)
    }
    chunkRows.push({ key: new Uint8Array(row.key), value: new Uint8Array(row.value) })
    slabBytes += ACCOUNT_SLAB_ROW_BYTES
  }
  await flushChunk(false)
  if (out.length === 0 && chunkStart === 0) return []
  return out
}

export function encodeRootNodeForChunks(slots: Uint8Array[]): Uint8Array {
  return encodeRootBranch(slots)
}
