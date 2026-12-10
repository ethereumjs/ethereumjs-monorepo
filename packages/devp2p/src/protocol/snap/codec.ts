import { RLP } from '@ethereumjs/rlp'
import { bytesToBigInt } from '@ethereumjs/util'

function decodeSnapEnvelope(
  payload: Uint8Array,
  fieldCount: number,
): { requestId: bigint; fields: unknown[] } | undefined {
  let decoded: unknown
  try {
    decoded = RLP.decode(payload)
  } catch {
    return undefined
  }
  if (
    !Array.isArray(decoded) ||
    decoded.length !== fieldCount + 1 ||
    !(decoded[0] instanceof Uint8Array)
  ) {
    return undefined
  }
  try {
    return { requestId: bytesToBigInt(decoded[0]), fields: decoded.slice(1) }
  } catch {
    return undefined
  }
}

function byteList(value: unknown): Uint8Array[] | undefined {
  if (!Array.isArray(value) || !value.every((item) => item instanceof Uint8Array)) return undefined
  return value
}

/** Decode a snap/1 `AccountRange` payload without throwing on malformed RLP. */
export function tryDecodeSnapAccountRange(payload: Uint8Array):
  | {
      requestId: bigint
      accounts: Array<[Uint8Array, unknown]>
      proof: Uint8Array[]
    }
  | undefined {
  const decoded = decodeSnapEnvelope(payload, 2)
  if (decoded === undefined || !Array.isArray(decoded.fields[0])) return undefined
  const accounts: Array<[Uint8Array, unknown]> = []
  for (const row of decoded.fields[0]) {
    if (!Array.isArray(row) || row.length !== 2 || !(row[0] instanceof Uint8Array)) {
      return undefined
    }
    accounts.push([row[0], row[1]])
  }
  const proof = byteList(decoded.fields[1])
  if (proof === undefined) return undefined
  return { requestId: decoded.requestId, accounts, proof }
}

/** Decode a snap/1 `StorageRanges` payload without throwing on malformed RLP. */
export function tryDecodeSnapStorageRanges(payload: Uint8Array):
  | {
      requestId: bigint
      slots: Array<Array<[Uint8Array, Uint8Array]>>
      proof: Uint8Array[]
    }
  | undefined {
  const decoded = decodeSnapEnvelope(payload, 2)
  if (decoded === undefined || !Array.isArray(decoded.fields[0])) return undefined
  const slots: Array<Array<[Uint8Array, Uint8Array]>> = []
  for (const accountSlots of decoded.fields[0]) {
    if (!Array.isArray(accountSlots)) return undefined
    const pairs: Array<[Uint8Array, Uint8Array]> = []
    for (const pair of accountSlots) {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        !(pair[0] instanceof Uint8Array) ||
        !(pair[1] instanceof Uint8Array)
      ) {
        return undefined
      }
      pairs.push([pair[0], pair[1]])
    }
    slots.push(pairs)
  }
  const proof = byteList(decoded.fields[1])
  if (proof === undefined) return undefined
  return { requestId: decoded.requestId, slots, proof }
}

/** Decode a snap/1 `ByteCodes` payload without throwing on malformed RLP. */
export function tryDecodeSnapByteCodes(
  payload: Uint8Array,
): { requestId: bigint; codes: Uint8Array[] } | undefined {
  const decoded = decodeSnapEnvelope(payload, 1)
  if (decoded === undefined) return undefined
  const codes = byteList(decoded.fields[0])
  if (codes === undefined) return undefined
  return { requestId: decoded.requestId, codes }
}
