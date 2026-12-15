import { RLP } from '@ethereumjs/rlp'
import { bytesToBigInt } from '@ethereumjs/util'

export type PeekedBlockHeaderRlp = {
  parentHash: Uint8Array
  stateRoot: Uint8Array
  number: bigint
  timestamp: bigint
  blockAccessListHash?: Uint8Array
}

function readHash32(field: unknown): Uint8Array | undefined {
  if (!(field instanceof Uint8Array) || field.length !== 32) return undefined
  return field
}

function readScalar(field: unknown): bigint | undefined {
  if (!(field instanceof Uint8Array)) return undefined
  if (field.length > 0 && field[0] === 0) return undefined
  return bytesToBigInt(field)
}

/**
 * Fast, non-throwing peek at selected header fields from RLP bytes.
 *
 * Does not validate consensus rules or resolve fork-specific header length.
 * `blockAccessListHash` is returned only when the trailing field is a 32-byte hash
 * (see `reconcileHeaderDataFromRlpLength` in `constructors.ts`).
 */
export function peekBlockHeaderRlp(headerRlp: Uint8Array): PeekedBlockHeaderRlp | undefined {
  let values: unknown
  try {
    values = RLP.decode(headerRlp)
  } catch {
    return undefined
  }
  if (!Array.isArray(values) || values.length < 15) return undefined

  const parentHash = readHash32(values[0])
  const stateRoot = readHash32(values[3])
  const number = readScalar(values[8])
  const timestamp = readScalar(values[11])
  if (
    parentHash === undefined ||
    stateRoot === undefined ||
    number === undefined ||
    timestamp === undefined
  ) {
    return undefined
  }

  let blockAccessListHash: Uint8Array | undefined
  if (values.length >= 22) {
    const trailing = values[21]
    const hash = readHash32(trailing)
    if (hash !== undefined) {
      blockAccessListHash = hash
    }
  }

  return { parentHash, stateRoot, number, timestamp, blockAccessListHash }
}
