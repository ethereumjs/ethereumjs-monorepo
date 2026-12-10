import { decodeRevertReason } from '@ethereumjs/evm'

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
  if (decoded.kind === 'Custom' && decoded.selector.length === 10) {
    const known = lookupFunctionSelector(decoded.selector)
    if (known !== undefined) {
      return `execution reverted: ${known.signature}`
    }
  }
  return 'execution reverted'
}
