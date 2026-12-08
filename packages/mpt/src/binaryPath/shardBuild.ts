import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

import {
  type BinaryBranchNode,
  type BinaryChildRef,
  type BinaryExtensionNode,
  type BinaryLeafNode,
  type BinaryPathNode,
  binaryNodeToChildRef,
  packBinaryRecord,
} from './nodeCodec.ts'
import { commonPrefixLen, concatNibbles, keyToNibbles, ownedPathKey, packPath } from './pathKey.ts'

import type { BinaryPathBatchOp, BinaryPathKeccak, BinaryPathNodeStore } from './types.ts'

const STREAM_FLUSH_BATCH = 4096
const EMPTY_TRIE_ROOT_RLP = new Uint8Array([0x80])

export type ShardSubtreeSummary =
  | { kind: 'empty'; shard: number }
  | { kind: 'single'; shard: number; key: Uint8Array; value: Uint8Array }
  | { kind: 'branch'; shard: number; extNibbles: Uint8Array; branchRef: BinaryChildRef }

export type BuildShardSubtreeOpts = {
  /** Top-level custody bucket nibble (`0..15`). */
  bucket: number
  /** 2-nibble shard id (`0..255`, `hi = shard >> 4`, `lo = shard & 0x0f`). */
  shard: number
  /** Backing node store for this shard (e.g. single-pass `BulkShardWriter`). */
  store: BinaryPathNodeStore
  /** Optional custom keccak256 implementation (defaults to `@noble/hashes` `keccak_256`). */
  keccak256?: BinaryPathKeccak
  /** When `true`, persist `external-leaf` records instead of duplicating leaf values. */
  externalLeaves?: boolean
  /** When `true`, omit non-root leaf records altogether (requires `leaves.findByPrefix` on reopen). */
  omitLeafNodes?: boolean
}

export type AssembleShardedRootOpts = {
  bucket: number
  store: BinaryPathNodeStore
  keccak256?: BinaryPathKeccak
  externalLeaves?: boolean
  omitLeafNodes?: boolean
}

type StreamFrame = {
  depth: number
  path: Uint8Array
  children: (BinaryChildRef | null)[]
  value: Uint8Array
}

/**
 * Build one independent depth-2 shard subtree (`[bucket, shard >> 4, shard & 0x0f]`) from a
 * strictly ascending sorted stream of `{ key, value }` entries.
 *
 * Every emitted node has bucket-relative path length `>= 2` and maps exclusively to `shard`,
 * enabling 256-way parallel construction across worker threads with zero cross-shard writes.
 * Pass the 256 returned summaries to {@link assembleShardedBinaryPathRoot} to emit the top-level
 * nodes (`depth <= 1`, plus any sparse depth-2 extensions/leaves) and obtain the canonical root.
 */
export async function buildShardSubtreeFromSortedStream(
  entries:
    | Iterable<{ key: Uint8Array; value: Uint8Array }>
    | AsyncIterable<{ key: Uint8Array; value: Uint8Array }>,
  opts: BuildShardSubtreeOpts,
): Promise<ShardSubtreeSummary> {
  const keccak = opts.keccak256 ?? keccak_256
  const externalLeaves = opts.externalLeaves === true
  const omitLeafNodes = opts.omitLeafNodes === true
  const bucket = opts.bucket & 0x0f
  const shard = opts.shard & 0xff
  const hi = (shard >> 4) & 0x0f
  const lo = shard & 0x0f
  const pendingOps: BinaryPathBatchOp[] = []
  const stack: StreamFrame[] = []

  let count = 0
  let firstKey: Uint8Array | null = null
  let firstValue: Uint8Array | null = null
  let prevNibbles: Uint8Array | null = null
  let prevValue: Uint8Array | null = null

  const flushIfNeeded = async (force: boolean) => {
    if (pendingOps.length === 0) return
    if (!force && pendingOps.length < STREAM_FLUSH_BATCH) return
    const ops = pendingOps.splice(0)
    await opts.store.applyBatch(ops)
  }

  const emitNode = (
    path: Uint8Array,
    node: BinaryBranchNode | BinaryExtensionNode | BinaryLeafNode,
  ): { ref: BinaryChildRef; rlp: Uint8Array; hash: Uint8Array } => {
    const { ref, rlp, hash } = binaryNodeToChildRef(node, keccak)
    const omitNode = omitLeafNodes && node.kind === 'leaf'
    if (!omitNode && !ref.inline) {
      const storedNode: BinaryPathNode =
        node.kind === 'leaf' && externalLeaves ? { kind: 'external-leaf', path: node.path } : node
      pendingOps.push({
        type: 'put',
        pathKey: ownedPathKey(packPath(path)),
        bytes: packBinaryRecord(storedNode, hash),
      })
    }
    return { ref, rlp, hash }
  }

  const attachLeafToFrame = (frame: StreamFrame, nibbles: Uint8Array, value: Uint8Array) => {
    if (frame.depth === nibbles.length) {
      const valCopy = new Uint8Array(value.length)
      valCopy.set(value)
      frame.value = valCopy
      return
    }
    const nibble = nibbles[frame.depth]!
    const suffix = nibbles.slice(frame.depth + 1)
    const valCopy = new Uint8Array(value.length)
    valCopy.set(value)
    const leaf: BinaryLeafNode = { kind: 'leaf', path: suffix, value: valCopy }
    const leafPath = nibbles.slice(0, frame.depth + 1)
    const { ref } = emitNode(leafPath, leaf)
    frame.children[nibble] = ref
  }

  let topBranchExt: Uint8Array | null = null
  let topBranchRef: BinaryChildRef | null = null

  const collapseTopFrame = () => {
    const frame = stack.pop()!
    const branch: BinaryBranchNode = {
      kind: 'branch',
      children: frame.children,
      value: frame.value,
    }
    const branchRes = emitNode(frame.path, branch)
    if (stack.length > 0) {
      const parent = stack[stack.length - 1]!
      const childStart = parent.depth + 1
      let parentRef = branchRes.ref
      if (frame.depth > childStart) {
        const extPath = frame.path.slice(childStart, frame.depth)
        const extNode: BinaryExtensionNode = {
          kind: 'extension',
          path: extPath,
          child: branchRes.ref,
        }
        const extRes = emitNode(frame.path.slice(0, childStart), extNode)
        parentRef = extRes.ref
      }
      parent.children[frame.path[parent.depth]!] = parentRef
    } else {
      // Top-most branch of this shard sits at `frame.path` (depth >= 2, prefixed by `[hi, lo]`).
      // Any extra extension nibbles `[2..frame.depth)` are returned to the root assembler so sparse
      // parent levels can merge extensions cleanly without emitting duplicate intermediate nodes.
      topBranchExt = frame.path.slice(2, frame.depth)
      topBranchRef = branchRes.ref
    }
  }

  const processRow = async (key: Uint8Array, value: Uint8Array) => {
    if (value.length === 0) return
    if (
      key.length < 2 ||
      key[0]! >> 4 !== bucket ||
      (key[0]! & 0x0f) !== hi ||
      key[1]! >> 4 !== lo
    ) {
      throw EthereumJSErrorWithoutCode('Key does not match target bucket/shard prefix')
    }
    // Bucket-relative nibbles (strip leading bucket nibble 0; nibbles[0] === hi, nibbles[1] === lo).
    const currNibbles = keyToNibbles(key, 1)
    count++
    if (prevNibbles === null) {
      firstKey = new Uint8Array(key)
      firstValue = new Uint8Array(value)
      prevNibbles = currNibbles
      prevValue = value
      return
    }
    const pNibbles = prevNibbles
    const pValue = prevValue!
    const lcp = commonPrefixLen(pNibbles, currNibbles)
    if (lcp === pNibbles.length && lcp === currNibbles.length) {
      throw EthereumJSErrorWithoutCode('Duplicate keys in sorted stream')
    }
    if (lcp < pNibbles.length && lcp < currNibbles.length && pNibbles[lcp]! > currNibbles[lcp]!) {
      throw EthereumJSErrorWithoutCode('Sorted stream keys must be strictly ascending')
    }
    if (lcp === currNibbles.length && pNibbles.length > currNibbles.length) {
      throw EthereumJSErrorWithoutCode('Sorted stream keys must be strictly ascending')
    }

    if (stack.length > 0 && stack[stack.length - 1]!.depth > lcp) {
      attachLeafToFrame(stack[stack.length - 1]!, pNibbles, pValue)
      while (stack.length > 0 && stack[stack.length - 1]!.depth > lcp) {
        if (stack.length === 1 || stack[stack.length - 2]!.depth < lcp) {
          const top = stack.pop()!
          stack.push({
            depth: lcp,
            path: pNibbles.slice(0, lcp),
            children: new Array(16).fill(null),
            value: new Uint8Array(0),
          })
          stack.push(top)
        }
        collapseTopFrame()
      }
    } else {
      if (stack.length === 0 || stack[stack.length - 1]!.depth < lcp) {
        stack.push({
          depth: lcp,
          path: pNibbles.slice(0, lcp),
          children: new Array(16).fill(null),
          value: new Uint8Array(0),
        })
      }
      attachLeafToFrame(stack[stack.length - 1]!, pNibbles, pValue)
    }
    await flushIfNeeded(false)
    prevNibbles = currNibbles
    prevValue = value
  }

  if (Symbol.asyncIterator in Object(entries)) {
    for await (const row of entries as AsyncIterable<{ key: Uint8Array; value: Uint8Array }>) {
      await processRow(row.key, row.value)
    }
  } else {
    for (const row of entries as Iterable<{ key: Uint8Array; value: Uint8Array }>) {
      await processRow(row.key, row.value)
    }
  }

  if (count === 0) {
    return { kind: 'empty', shard }
  }
  if (count === 1) {
    return { kind: 'single', shard, key: firstKey!, value: firstValue! }
  }

  attachLeafToFrame(stack[stack.length - 1]!, prevNibbles!, prevValue!)
  while (stack.length > 0) {
    collapseTopFrame()
  }
  await flushIfNeeded(true)

  return {
    kind: 'branch',
    shard,
    extNibbles: topBranchExt ?? new Uint8Array(0),
    branchRef: topBranchRef!,
  }
}

type LevelSummary =
  | { kind: 'empty' }
  | { kind: 'single'; key: Uint8Array; value: Uint8Array }
  | { kind: 'branch'; extNibbles: Uint8Array; branchRef: BinaryChildRef }

/**
 * Combine the 256 {@link ShardSubtreeSummary} outputs from {@link buildShardSubtreeFromSortedStream}
 * into the canonical bucket-level `BinaryPathMPT` root, emitting the top-level nodes (`depth <= 1`,
 * plus any sparse depth-2 extensions/leaves) in a single `applyBatch`.
 */
export async function assembleShardedBinaryPathRoot(
  summaries: ReadonlyArray<ShardSubtreeSummary>,
  opts: AssembleShardedRootOpts,
): Promise<{ root: Uint8Array; rootRlp: Uint8Array | null }> {
  const keccak = opts.keccak256 ?? keccak_256
  const externalLeaves = opts.externalLeaves === true
  const omitLeafNodes = opts.omitLeafNodes === true
  const byShard: ShardSubtreeSummary[] = new Array(256)
  for (let s = 0; s < 256; s++) byShard[s] = { kind: 'empty', shard: s }
  for (const s of summaries) {
    if (s.shard >= 0 && s.shard < 256) byShard[s.shard] = s
  }

  const ops: BinaryPathBatchOp[] = []
  const emitNode = (
    path: Uint8Array,
    node: BinaryBranchNode | BinaryExtensionNode | BinaryLeafNode,
    isRoot: boolean,
  ): { ref: BinaryChildRef; rlp: Uint8Array; hash: Uint8Array } => {
    const { ref, rlp, hash } = binaryNodeToChildRef(node, keccak)
    const omitNode = omitLeafNodes && !isRoot && node.kind === 'leaf'
    if (!omitNode && (isRoot || !ref.inline)) {
      const storedNode: BinaryPathNode =
        node.kind === 'leaf' && externalLeaves ? { kind: 'external-leaf', path: node.path } : node
      ops.push({
        type: 'put',
        pathKey: ownedPathKey(packPath(path)),
        bytes: packBinaryRecord(storedNode, hash),
      })
    }
    return { ref, rlp, hash }
  }

  const emitChildForBranch = (
    childPath: Uint8Array,
    child: LevelSummary,
  ): BinaryChildRef | null => {
    if (child.kind === 'empty') return null
    if (child.kind === 'single') {
      const nibbles = keyToNibbles(child.key, 1)
      const suffix = nibbles.slice(childPath.length)
      const leaf: BinaryLeafNode = { kind: 'leaf', path: suffix, value: child.value }
      return emitNode(childPath, leaf, false).ref
    }
    if (child.extNibbles.length > 0) {
      const ext: BinaryExtensionNode = {
        kind: 'extension',
        path: child.extNibbles,
        child: child.branchRef,
      }
      return emitNode(childPath, ext, false).ref
    }
    return child.branchRef
  }

  // Collapse depth-2 shards into 16 depth-1 (`hi = 0..15`) summaries.
  const hiSummaries: LevelSummary[] = new Array(16)
  for (let hi = 0; hi < 16; hi++) {
    const nonEmpty: Array<{ lo: number; summary: ShardSubtreeSummary }> = []
    for (let lo = 0; lo < 16; lo++) {
      const s = byShard[(hi << 4) | lo]!
      if (s.kind !== 'empty') nonEmpty.push({ lo, summary: s })
    }
    if (nonEmpty.length === 0) {
      hiSummaries[hi] = { kind: 'empty' }
    } else if (nonEmpty.length === 1) {
      const only = nonEmpty[0]!
      if (only.summary.kind === 'single') {
        hiSummaries[hi] = {
          kind: 'single',
          key: only.summary.key,
          value: only.summary.value,
        }
      } else if (only.summary.kind === 'branch') {
        hiSummaries[hi] = {
          kind: 'branch',
          extNibbles: concatNibbles(new Uint8Array([only.lo]), only.summary.extNibbles),
          branchRef: only.summary.branchRef,
        }
      } else {
        hiSummaries[hi] = { kind: 'empty' }
      }
    } else {
      const children: (BinaryChildRef | null)[] = new Array(16).fill(null)
      for (const item of nonEmpty) {
        children[item.lo] = emitChildForBranch(
          new Uint8Array([hi, item.lo]),
          item.summary.kind === 'single'
            ? { kind: 'single', key: item.summary.key, value: item.summary.value }
            : item.summary.kind === 'branch'
              ? {
                  kind: 'branch',
                  extNibbles: item.summary.extNibbles,
                  branchRef: item.summary.branchRef,
                }
              : { kind: 'empty' },
        )
      }
      const branch: BinaryBranchNode = {
        kind: 'branch',
        children,
        value: new Uint8Array(0),
      }
      const res = emitNode(new Uint8Array([hi]), branch, false)
      hiSummaries[hi] = {
        kind: 'branch',
        extNibbles: new Uint8Array(0),
        branchRef: res.ref,
      }
    }
  }

  // Collapse the 16 depth-1 summaries into the depth-0 bucket root at path `[]`.
  const nonEmptyHi: Array<{ hi: number; summary: LevelSummary }> = []
  for (let hi = 0; hi < 16; hi++) {
    const s = hiSummaries[hi]!
    if (s.kind !== 'empty') nonEmptyHi.push({ hi, summary: s })
  }

  if (nonEmptyHi.length === 0) {
    return { root: keccak(EMPTY_TRIE_ROOT_RLP), rootRlp: null }
  }

  let rootHash: Uint8Array
  let rootRlp: Uint8Array
  if (nonEmptyHi.length === 1) {
    const only = nonEmptyHi[0]!
    if (only.summary.kind === 'single') {
      const nibbles = keyToNibbles(only.summary.key, 1)
      const leaf: BinaryLeafNode = { kind: 'leaf', path: nibbles, value: only.summary.value }
      const res = emitNode(new Uint8Array(0), leaf, true)
      rootHash = res.hash
      rootRlp = res.rlp
    } else if (only.summary.kind === 'branch') {
      const extPath = concatNibbles(new Uint8Array([only.hi]), only.summary.extNibbles)
      const ext: BinaryExtensionNode = {
        kind: 'extension',
        path: extPath,
        child: only.summary.branchRef,
      }
      const res = emitNode(new Uint8Array(0), ext, true)
      rootHash = res.hash
      rootRlp = res.rlp
    } else {
      return { root: keccak(EMPTY_TRIE_ROOT_RLP), rootRlp: null }
    }
  } else {
    const children: (BinaryChildRef | null)[] = new Array(16).fill(null)
    for (const item of nonEmptyHi) {
      children[item.hi] = emitChildForBranch(new Uint8Array([item.hi]), item.summary)
    }
    const rootBranch: BinaryBranchNode = {
      kind: 'branch',
      children,
      value: new Uint8Array(0),
    }
    const res = emitNode(new Uint8Array(0), rootBranch, true)
    rootHash = res.hash
    rootRlp = res.rlp
  }

  if (ops.length > 0) {
    await opts.store.applyBatch(ops)
  }
  return { root: new Uint8Array(rootHash), rootRlp }
}
