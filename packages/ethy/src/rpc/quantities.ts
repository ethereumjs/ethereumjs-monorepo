import {
  bytesToHex,
  parseRpcData,
  parseRpcQuantity,
  setLengthLeft,
  toRpcData,
  toRpcQuantity,
} from '@ethereumjs/util'

export { parseRpcData, parseRpcQuantity, toRpcData, toRpcQuantity }

export const quantityHex = toRpcQuantity
export const parseQuantityHex = parseRpcQuantity

export const dataHex = toRpcData

export function data32Hex(bytes: Uint8Array): string {
  return bytesToHex(setLengthLeft(bytes, 32))
}

export function parseDataHex(hex: unknown): Uint8Array | undefined {
  if (typeof hex !== 'string') return undefined
  return parseRpcData(hex.startsWith('0x') ? hex : `0x${hex}`)
}

export function parseData32Hex(hex: string): Uint8Array | undefined {
  const raw = parseDataHex(hex)
  return raw === undefined ? undefined : setLengthLeft(raw, 32)
}

export function parseAddressHex(hex: string): Uint8Array | undefined {
  return parseRpcData(hex, { exactBytes: 20 })
}
