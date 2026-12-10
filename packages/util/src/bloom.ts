import { keccak_256 } from '@noble/hashes/sha3.js'

function addBloomElement(
  bitvector: Uint8Array,
  elem: Uint8Array,
  keccak256Fn: (msg: Uint8Array) => Uint8Array,
): void {
  const hash = keccak256Fn(elem)
  for (let i = 0; i < 3; i++) {
    const pair = (hash[i * 2]! << 8) | hash[i * 2 + 1]!
    const loc = pair & 2047
    const byteLoc = loc >> 3
    const bitLoc = 1 << (loc & 7)
    bitvector[255 - byteLoc]! |= bitLoc
  }
}

/**
 * Build the canonical 256-byte Ethereum logs bloom from decoded receipt log entries.
 *
 * Each log must be an RLP list `[address(20), topics[], data]` as on the wire.
 *
 * @returns `undefined` when any log entry is malformed.
 */
export function buildLogsBloom(
  logs: readonly unknown[],
  keccak256Fn: (msg: Uint8Array) => Uint8Array = keccak_256,
): Uint8Array | undefined {
  const bloom = new Uint8Array(256)
  for (const entry of logs) {
    if (!Array.isArray(entry) || entry.length !== 3) return undefined
    const addr = entry[0]
    const topics = entry[1]
    const data = entry[2]
    if (!(addr instanceof Uint8Array) || addr.length !== 20) return undefined
    if (!Array.isArray(topics) || !(data instanceof Uint8Array)) return undefined
    addBloomElement(bloom, addr, keccak256Fn)
    for (const topic of topics) {
      if (!(topic instanceof Uint8Array) || topic.length !== 32) return undefined
      addBloomElement(bloom, topic, keccak256Fn)
    }
  }
  return bloom
}
