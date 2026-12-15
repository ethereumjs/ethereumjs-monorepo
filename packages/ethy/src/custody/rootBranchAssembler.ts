import { RLP } from '@ethereumjs/rlp'
import { bytesToUnprefixedHex, equalsBytes } from '@ethereumjs/util'

export type RootBranchKeccak = (data: Uint8Array) => Uint8Array

/** Build canonical 16-way root branch RLP (`RLP([h_0..h_f, 0x])`). */
export function encodeRootBranch(slots: readonly Uint8Array[]): Uint8Array {
  if (slots.length !== 16) {
    throw new Error('encodeRootBranch expects 16 bucket slots')
  }
  return RLP.encode([...slots, new Uint8Array(0)] as never)
}

export function verifyRootBranch(
  slots: readonly Uint8Array[],
  stateRoot: Uint8Array,
  keccak256: RootBranchKeccak,
): boolean {
  return equalsBytes(keccak256(encodeRootBranch(slots)), stateRoot)
}

export type BucketRootCandidates = Map<number, Map<string, Uint8Array>>

/** Merge gossiped or local `h_b` candidates keyed by peer id hex (32B hash or 0B empty slot). */
export function noteSubtreeRootCandidate(
  book: BucketRootCandidates,
  bucket: number,
  peerIdHex: string,
  subtreeRootHash: Uint8Array,
): void {
  if (bucket < 0 || bucket > 15) return
  if (subtreeRootHash.length !== 32 && subtreeRootHash.length !== 0) return
  let perBucket = book.get(bucket)
  if (perBucket === undefined) {
    perBucket = new Map()
    book.set(bucket, perBucket)
  }
  perBucket.set(peerIdHex, new Uint8Array(subtreeRootHash))
}

export type RootAssemblyResult =
  | {
      ok: true
      slots: Uint8Array[]
      rootNodeRlp: Uint8Array
      byzantinePeerIds: string[]
      viaBootstrap?: boolean
    }
  | { ok: false; reason: 'incomplete' | 'conflict' | 'mismatch' }

const MAX_CANDIDATES_PER_BUCKET = 4
const MAX_ROOT_COMBINATIONS = 16

function topCandidateHashes(
  perBucket: Map<string, Uint8Array>,
  max = MAX_CANDIDATES_PER_BUCKET,
): Uint8Array[] {
  const counts = new Map<string, { hash: Uint8Array; votes: number }>()
  for (const h of perBucket.values()) {
    const key = h.length === 0 ? '' : bytesToUnprefixedHex(h)
    const row = counts.get(key)
    if (row === undefined) counts.set(key, { hash: h, votes: 1 })
    else row.votes++
  }
  const ranked = [...counts.values()].sort((a, b) => b.votes - a.votes)
  return ranked.slice(0, max).map((r) => r.hash)
}

function collectByzantinePeers(
  candidates: BucketRootCandidates,
  provenSlots: Uint8Array[],
): string[] {
  const byzantine: string[] = []
  for (let b = 0; b < 16; b++) {
    const per = candidates.get(b)
    if (per === undefined) continue
    const proven = provenSlots[b]!
    for (const [peer, hash] of per) {
      if (!slotBytesEqual(hash, proven)) byzantine.push(peer)
    }
  }
  return [...new Set(byzantine)]
}

function majorityHashForBucket(per: Map<string, Uint8Array>): Uint8Array {
  const counts = new Map<string, { hash: Uint8Array; votes: number }>()
  for (const h of per.values()) {
    const key = h.length === 0 ? '' : bytesToUnprefixedHex(h)
    const row = counts.get(key)
    if (row === undefined) counts.set(key, { hash: h, votes: 1 })
    else row.votes++
  }
  let best: { hash: Uint8Array; votes: number } | undefined
  for (const row of counts.values()) {
    if (best === undefined || row.votes > best.votes) best = row
  }
  return best?.hash ?? new Uint8Array(0)
}

function cartesian<T>(arrays: T[][]): T[][] {
  let acc: T[][] = [[]]
  for (const arr of arrays) {
    const next: T[][] = []
    for (const prefix of acc) {
      for (const item of arr) {
        next.push([...prefix, item])
      }
    }
    acc = next
  }
  return acc
}

/**
 * Resolve `RootNode` from per-bucket candidate sets. Up to two buckets may have
 * multiple distinct hashes; beyond that assembly fails unless snap bootstrap supplies slots.
 */
export function assembleRootBranch(
  candidates: BucketRootCandidates,
  stateRoot: Uint8Array,
  keccak256: RootBranchKeccak,
  snapRootBranchRlp?: Uint8Array,
): RootAssemblyResult {
  const trySnapFallback = (): RootAssemblyResult | undefined => {
    if (snapRootBranchRlp === undefined) return undefined
    try {
      const snapSlots = decodeRootBranchSlots(snapRootBranchRlp)
      if (!verifyRootBranch(snapSlots, stateRoot, keccak256)) return undefined
      return {
        ok: true,
        slots: snapSlots,
        rootNodeRlp: new Uint8Array(snapRootBranchRlp),
        byzantinePeerIds: collectByzantinePeers(candidates, snapSlots),
        viaBootstrap: true,
      }
    } catch {
      return undefined
    }
  }

  const majoritySlots: Uint8Array[] = []
  let majorityComplete = true
  for (let b = 0; b < 16; b++) {
    const per = candidates.get(b)
    if (per === undefined || per.size === 0) {
      majorityComplete = false
      break
    }
    majoritySlots.push(majorityHashForBucket(per))
  }
  if (
    majorityComplete &&
    majoritySlots.length === 16 &&
    verifyRootBranch(majoritySlots, stateRoot, keccak256)
  ) {
    return {
      ok: true,
      slots: majoritySlots,
      rootNodeRlp: encodeRootBranch(majoritySlots),
      byzantinePeerIds: collectByzantinePeers(candidates, majoritySlots),
      viaBootstrap: false,
    }
  }

  const slotOptions: Uint8Array[][] = []
  let conflictBuckets = 0
  for (let b = 0; b < 16; b++) {
    const per = candidates.get(b)
    if (per === undefined || per.size === 0) {
      return trySnapFallback() ?? { ok: false, reason: 'incomplete' }
    }
    const uniq = topCandidateHashes(per)
    if (uniq.length > 1) conflictBuckets++
    if (conflictBuckets > 2) {
      return trySnapFallback() ?? { ok: false, reason: 'conflict' }
    }
    slotOptions.push(uniq.length > 0 ? uniq : [new Uint8Array(0)])
  }

  let combinationBudget = 1
  for (const opts of slotOptions) {
    combinationBudget *= opts.length
    if (combinationBudget > MAX_ROOT_COMBINATIONS) {
      return trySnapFallback() ?? { ok: false, reason: 'conflict' }
    }
  }

  for (const pick of cartesian(slotOptions)) {
    const slots = pick as Uint8Array[]
    if (!verifyRootBranch(slots, stateRoot, keccak256)) continue
    return {
      ok: true,
      slots,
      rootNodeRlp: encodeRootBranch(slots),
      byzantinePeerIds: collectByzantinePeers(candidates, slots),
      viaBootstrap: false,
    }
  }
  return trySnapFallback() ?? { ok: false, reason: 'mismatch' }
}

function slotBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  if (a.length === 0 && b.length === 0) return true
  return equalsBytes(a, b)
}

/** Decode snap `GetTrieNodes` root branch into 16 branch slots (values only). */
export function decodeRootBranchSlots(rootNodeRlp: Uint8Array): Uint8Array[] {
  const decoded = RLP.decode(rootNodeRlp) as unknown[]
  if (!Array.isArray(decoded) || decoded.length < 17) {
    throw new Error('Invalid root branch RLP')
  }
  const slots: Uint8Array[] = []
  for (let i = 0; i < 16; i++) {
    const row = decoded[i]
    slots.push(row instanceof Uint8Array ? new Uint8Array(row) : new Uint8Array(0))
  }
  return slots
}
