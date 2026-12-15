import { createAddressFromString, createZeroAddress } from '@ethereumjs/util'

import { parseData32Hex, parseDataHex, parseQuantityHex } from '../rpc/quantities.ts'

import type { Address } from '@ethereumjs/util'
import type { JsonRpcError } from '../rpc/types.ts'

export type ParsedRpcCall = {
  from: Address
  to?: Address
  data: Uint8Array
  value: bigint
  gasLimit?: bigint
  gasPrice?: bigint
  maxFeePerGas?: bigint
  maxPriorityFeePerGas?: bigint
  accessList?: Array<{ address: Address; storageKeys: Uint8Array[] }>
}

function err(code: number, message: string): { error: JsonRpcError } {
  return { error: { code, message } }
}

function omittedField(value: unknown): boolean {
  return value === undefined || value === null
}

function parseAccessList(
  raw: unknown,
): { list: ParsedRpcCall['accessList'] } | { error: JsonRpcError } {
  if (omittedField(raw)) return { list: undefined }
  if (!Array.isArray(raw)) return err(-32602, 'Invalid accessList')
  if (raw.length > 256) return err(-32602, 'accessList too large')
  const out: NonNullable<ParsedRpcCall['accessList']> = []
  for (const row of raw) {
    if (row === null || typeof row !== 'object') return err(-32602, 'Invalid accessList entry')
    const entry = row as Record<string, unknown>
    if (typeof entry.address !== 'string') return err(-32602, 'Invalid accessList address')
    let address: Address
    try {
      address = createAddressFromString(entry.address)
    } catch {
      return err(-32602, 'Invalid accessList address')
    }
    if (!Array.isArray(entry.storageKeys)) return err(-32602, 'Invalid accessList storageKeys')
    if (entry.storageKeys.length > 256) return err(-32602, 'accessList storageKeys too large')
    const storageKeys: Uint8Array[] = []
    for (const key of entry.storageKeys) {
      if (typeof key !== 'string') return err(-32602, 'Invalid storage key')
      const parsed = parseData32Hex(key)
      if (parsed === undefined) return err(-32602, 'Invalid storage key')
      storageKeys.push(parsed)
    }
    out.push({ address, storageKeys })
  }
  return { list: out.length > 0 ? out : undefined }
}

export function parseRpcTxObject(tx: unknown): { parsed: ParsedRpcCall } | { error: JsonRpcError } {
  if (tx === null || typeof tx !== 'object') {
    return err(-32602, 'Expected transaction object')
  }
  const obj = tx as Record<string, unknown>
  let from = createZeroAddress()
  if (!omittedField(obj.from)) {
    if (typeof obj.from !== 'string') return err(-32602, 'Invalid from address')
    try {
      from = createAddressFromString(obj.from)
    } catch {
      return err(-32602, 'Invalid from address')
    }
  }
  let to: Address | undefined
  if (obj.to !== null && !omittedField(obj.to)) {
    if (typeof obj.to !== 'string') return err(-32602, 'Invalid to address')
    try {
      to = createAddressFromString(obj.to)
    } catch {
      return err(-32602, 'Invalid to address')
    }
  }
  const dataField = obj.data ?? obj.input
  let data = new Uint8Array(0)
  if (!omittedField(dataField)) {
    const parsed = parseDataHex(dataField)
    if (parsed === undefined) return err(-32602, 'Invalid data hex')
    data = new Uint8Array(parsed)
  }
  let value = 0n
  if (!omittedField(obj.value)) {
    const v = parseQuantityHex(String(obj.value))
    if (v === undefined) return err(-32602, 'Invalid value')
    value = v
  }
  let gasLimit: bigint | undefined
  const gasField = obj.gas ?? obj.gasLimit
  if (!omittedField(gasField)) {
    const g = parseQuantityHex(String(gasField))
    if (g === undefined) return err(-32602, 'Invalid gas')
    gasLimit = g
  }
  let gasPrice: bigint | undefined
  if (!omittedField(obj.gasPrice)) {
    const g = parseQuantityHex(String(obj.gasPrice))
    if (g === undefined) return err(-32602, 'Invalid gasPrice')
    gasPrice = g
  }
  let maxFeePerGas: bigint | undefined
  if (!omittedField(obj.maxFeePerGas)) {
    const g = parseQuantityHex(String(obj.maxFeePerGas))
    if (g === undefined) return err(-32602, 'Invalid maxFeePerGas')
    maxFeePerGas = g
  }
  let maxPriorityFeePerGas: bigint | undefined
  if (!omittedField(obj.maxPriorityFeePerGas)) {
    const g = parseQuantityHex(String(obj.maxPriorityFeePerGas))
    if (g === undefined) return err(-32602, 'Invalid maxPriorityFeePerGas')
    maxPriorityFeePerGas = g
  }
  if (!omittedField(obj.nonce)) {
    const n = parseQuantityHex(String(obj.nonce))
    if (n === undefined) return err(-32602, 'Invalid nonce')
  }
  if (!omittedField(obj.chainId)) {
    const c = parseQuantityHex(String(obj.chainId))
    if (c === undefined) return err(-32602, 'Invalid chainId')
  }
  if (!omittedField(obj.type)) {
    const t = parseQuantityHex(String(obj.type))
    if (t === undefined) return err(-32602, 'Invalid type')
  }
  const accessParsed = parseAccessList(obj.accessList)
  if ('error' in accessParsed) return accessParsed
  return {
    parsed: {
      from,
      to,
      data,
      value,
      gasLimit,
      gasPrice,
      maxFeePerGas,
      maxPriorityFeePerGas,
      accessList: accessParsed.list,
    },
  }
}
