import { decodeRevertReason } from '@ethereumjs/evm'
import { bytesToHex } from '@ethereumjs/util'

import { lookupFunctionSelector } from '../contracts/signatureCatalog.ts'

export function formatExecutionReverted(returnValue: Uint8Array): string {
  const decoded = decodeRevertReason(returnValue)
  if (decoded.kind === 'Error' && decoded.message.length > 0) {
    return `execution reverted: ${decoded.message}`
  }
  if (decoded.kind === 'Panic') {
    const code = `0x${decoded.code.toString(16)}`
    return `execution reverted: ${decoded.label ?? `panic ${code}`}`
  }
  if (returnValue.length >= 4) {
    const sel = `0x${bytesToHex(returnValue.subarray(0, 4))}`
    const known = lookupFunctionSelector(sel)
    if (known !== undefined) {
      return `execution reverted: ${known.signature}`
    }
  }
  return 'execution reverted'
}
