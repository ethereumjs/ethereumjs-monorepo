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
  if (typeof hex !== 'string') return undefined
  const stripped = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex
  if (stripped.length > 64 || !/^[0-9a-fA-F]*$/.test(stripped)) return undefined
  const even = stripped.length % 2 === 1 ? `0${stripped}` : stripped
  const raw = parseRpcData(`0x${even}`, { maxBytes: 32 })
  return raw === undefined ? undefined : setLengthLeft(raw, 32)
}

export function parseAddressHex(hex: string): Uint8Array | undefined {
  return parseRpcData(hex, { exactBytes: 20 })
}
