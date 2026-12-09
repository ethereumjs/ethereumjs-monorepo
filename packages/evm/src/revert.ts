import { bytesToBigInt, bytesToHex } from '@ethereumjs/util'

import type { PrefixedHexString } from '@ethereumjs/util'

const ERROR_STRING_SELECTOR = '0x08c379a0'
const PANIC_SELECTOR = '0x4e487b71'

const PANIC_LABELS: Readonly<Record<string, string>> = {
  '0x00': 'generic compiler inserted panic',
  '0x01': 'assertion failed',
  '0x11': 'arithmetic overflow or underflow',
  '0x12': 'division or modulo by zero',
  '0x21': 'invalid enum conversion',
  '0x22': 'invalid storage byte array encoding',
  '0x31': 'pop on an empty array',
  '0x32': 'array index out of bounds',
  '0x41': 'memory allocation overflow',
  '0x51': 'call to an uninitialized internal function',
}

/** Structured result from decoding EVM revert data. */
export type DecodedRevertReason =
  | { kind: 'Empty' }
  | { kind: 'Error'; message: string }
  | { kind: 'Panic'; code: bigint; label?: string }
  | { kind: 'Custom'; selector: PrefixedHexString; data: Uint8Array }

function decodeErrorString(data: Uint8Array): string | undefined {
  if (data.length < 4 + 32 + 32) return undefined
  const offsetValue = bytesToBigInt(data.subarray(4, 36))
  if (offsetValue > BigInt(data.length - 4 - 32)) return undefined
  const lengthOffset = 4 + Number(offsetValue)
  const lengthValue = bytesToBigInt(data.subarray(lengthOffset, lengthOffset + 32))
  const payloadOffset = lengthOffset + 32
  if (lengthValue > BigInt(data.length - payloadOffset)) return undefined
  const payloadLength = Number(lengthValue)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      data.subarray(payloadOffset, payloadOffset + payloadLength),
    )
  } catch {
    return undefined
  }
}

/**
 * Decode standard Solidity `Error(string)` and `Panic(uint256)` revert data.
 *
 * Unknown selectors and malformed standard payloads are returned as custom errors.
 */
export function decodeRevertReason(returnValue: Uint8Array): DecodedRevertReason {
  if (returnValue.length === 0) return { kind: 'Empty' }

  const selector =
    returnValue.length >= 4 ? bytesToHex(returnValue.subarray(0, 4)) : ('0x' as PrefixedHexString)
  if (selector === ERROR_STRING_SELECTOR) {
    const message = decodeErrorString(returnValue)
    if (message !== undefined) return { kind: 'Error', message }
  } else if (selector === PANIC_SELECTOR && returnValue.length >= 36) {
    const code = bytesToBigInt(returnValue.subarray(4, 36))
    const label = PANIC_LABELS[`0x${code.toString(16).padStart(2, '0')}`]
    return label !== undefined ? { kind: 'Panic', code, label } : { kind: 'Panic', code }
  }

  return {
    kind: 'Custom',
    selector,
    data: new Uint8Array(returnValue.length >= 4 ? returnValue.subarray(4) : returnValue),
  }
}
