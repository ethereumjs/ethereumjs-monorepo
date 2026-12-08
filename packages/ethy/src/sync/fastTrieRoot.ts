import { RLP } from '@ethereumjs/rlp'
import { KECCAK256_RLP, compareBytes } from '@ethereumjs/util'

const EMPTY_BYTES = new Uint8Array(0)

function nibbleAt(key: Uint8Array, pos: number): number {
  const b = key[pos >> 1]!
  return (pos & 1) === 0 ? b >> 4 : b & 0x0f
}

/**
 * Yellow Paper Appendix C hex-prefix (compact) encoding of nibbles `key[startNib .. endNib)`.
 * Zero intermediate nibble-array allocation.
 */
function encodeCompactPath(
  key: Uint8Array,
  startNib: number,
  endNib: number,
  isLeaf: boolean,
): Uint8Array {
  const nibLen = endNib - startNib
  const odd = (nibLen & 1) === 1
  const flags = (isLeaf ? 2 : 0) | (odd ? 1 : 0)
  const out = new Uint8Array(1 + (nibLen >> 1))
  let pos = startNib
  let outIdx = 0
  if (odd) {
    out[outIdx++] = (flags << 4) | nibbleAt(key, pos++)
  } else {
    out[outIdx++] = flags << 4
  }
  while (pos < endNib) {
    const hi = nibbleAt(key, pos++)
    const lo = nibbleAt(key, pos++)
    out[outIdx++] = (hi << 4) | lo
  }
  return out
}

type RlpNode = Uint8Array | RlpNode[]

function buildSubtreeNode(
  keys: readonly Uint8Array[],
  values: readonly Uint8Array[],
  lo: number,
  hi: number,
  depth: number,
  totalNibbles: number,
  hashFn: (msg: Uint8Array) => Uint8Array,
): RlpNode {
  if (hi - lo === 1) {
    return [encodeCompactPath(keys[lo]!, depth, totalNibbles, true), values[lo]!]
  }

  // Because `keys` is strictly sorted in [lo, hi), the longest common nibble prefix
  // across the entire range equals the common prefix of `keys[lo]` and `keys[hi - 1]`.
  const firstKey = keys[lo]!
  const lastKey = keys[hi - 1]!
  let branchDepth = depth
  while (
    branchDepth < totalNibbles &&
    nibbleAt(firstKey, branchDepth) === nibbleAt(lastKey, branchDepth)
  ) {
    branchDepth++
  }

  const branch: RlpNode[] = new Array<RlpNode>(17)
  for (let i = 0; i < 17; i++) branch[i] = EMPTY_BYTES

  let cursor = lo
  if (branchDepth === totalNibbles) {
    branch[16] = values[cursor++]!
  }

  while (cursor < hi) {
    const nib = nibbleAt(keys[cursor]!, branchDepth)
    let runEnd = cursor + 1
    while (runEnd < hi && nibbleAt(keys[runEnd]!, branchDepth) === nib) {
      runEnd++
    }
    const child = buildSubtreeNode(
      keys,
      values,
      cursor,
      runEnd,
      branchDepth + 1,
      totalNibbles,
      hashFn,
    )
    const encoded = RLP.encode(child)
    branch[nib] = encoded.length < 32 ? child : hashFn(encoded)
    cursor = runEnd
  }

  if (branchDepth > depth) {
    const encodedBranch = RLP.encode(branch)
    const branchRef: RlpNode = encodedBranch.length < 32 ? branch : hashFn(encodedBranch)
    return [encodeCompactPath(firstKey, depth, branchDepth, false), branchRef]
  }
  return branch
}

/**
 * Synchronously compute the Ethereum Merkle Patricia Trie root hash for a complete,
 * strictly-ascending set of equal-length keys and non-empty values.
 *
 * Semantically identical to `new MerklePatriciaTrie({ useKeyHashingFunction }).putSortedLeaves()`
 * for all-elements SNAP/1 storage proofs (`proof === null`), with zero `MapDB` or Promise overhead.
 */
export function computeSortedTrieRoot(
  keys: readonly Uint8Array[],
  values: readonly Uint8Array[],
  hashFn: (msg: Uint8Array) => Uint8Array,
): Uint8Array {
  if (keys.length !== values.length) {
    throw new Error('invalid keys length or values length')
  }
  if (keys.length === 0) {
    return KECCAK256_RLP
  }
  const keyLen = keys[0]!.length
  for (let i = 0; i < keys.length; i++) {
    if (keys[i]!.length !== keyLen) {
      throw new Error('inconsistent key length')
    }
    if (values[i]!.length === 0) {
      throw new Error('invalid values')
    }
    if (i > 0 && compareBytes(keys[i - 1]!, keys[i]!) >= 0) {
      throw new Error('invalid keys order')
    }
  }

  const totalNibbles = keyLen * 2
  // Single-leaf fast path (~18% of Sepolia storage tries have exactly 1 slot).
  if (keys.length === 1) {
    const leaf = [encodeCompactPath(keys[0]!, 0, totalNibbles, true), values[0]!]
    return hashFn(RLP.encode(leaf))
  }

  const rootNode = buildSubtreeNode(keys, values, 0, keys.length, 0, totalNibbles, hashFn)
  return hashFn(RLP.encode(rootNode))
}
