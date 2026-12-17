import { Hardfork } from '@ethereumjs/common'

import type { Common } from '@ethereumjs/common'
import type { OpcodeMap } from './opcodes/index.ts'

/** Hot-path EIP gates computed once per hardfork / EIP set. */
export type EVMFeatureFlags = {
  readonly chargeCodeAccesses: boolean
  readonly enforceInitCodeSizeLimit: boolean
  readonly limitContractSize: boolean
  readonly selfdestructOnlySameTransaction: boolean
}

/**
 * Frozen EVM-derived view of the active {@link Common} configuration, keyed by
 * {@link Common.configVersion} so it refreshes automatically without monkey-patching `Common`.
 *
 * Hardfork ordering, EIP activation, and parameter resolution all remain owned by `@ethereumjs/common`.
 */
export type EVMForkContext = EVMFeatureFlags & {
  readonly configVersion: number
  readonly hardfork: string
  readonly opcodeBaseGas: Int32Array
  // Hardfork & EIP gates used by hot EVM execution paths
  readonly isIstanbul: boolean
  readonly hasEip2929: boolean
  readonly hasEip4399: boolean
  readonly hasEip8024: boolean
  readonly hasEip7928: boolean
  readonly hasEip8037: boolean
  readonly hasEip8038: boolean
  readonly storageWriteGas: number
  readonly refundStorageClearGas: number
  readonly stateBytesPerStorageSet: number
  // Cached numeric EVM gas parameters (pulled from Common.paramNumber)
  readonly memoryGas: number
  readonly quadCoefficientDivGas: number
  readonly copyGas: number
  readonly keccak256WordGas: number
  readonly expByteGas: number
  readonly logTopicGas: number
  readonly logDataGas: number
  readonly coldAccountAccessGas: number
  readonly coldSloadGas: number
  readonly warmStorageReadGas: number
  readonly sstoreResetGas: number
  readonly sstoreInitGasEIP2200: number
  readonly sstoreCleanGasEIP2200: number
  readonly sstoreDirtyGasEIP2200: number
  readonly sstoreClearRefundEIP2200: number
  readonly sstoreNoopGasEIP2200: number
  readonly sstoreReentryGasEIP2200: number
  readonly sstoreInitRefundEIP2200: number
  readonly sstoreCleanRefundEIP2200: number
}

function optionalParamNumber(common: Common, name: string): number {
  try {
    return common.paramNumber(name)
  } catch (e: unknown) {
    if (
      typeof e === 'object' &&
      e !== null &&
      'message' in e &&
      typeof (e as { message: unknown }).message === 'string' &&
      (e as { message: string }).message.startsWith('Missing parameter value for')
    ) {
      return 0
    }
    throw e
  }
}

export function createEVMFeatureFlags(common: Common): EVMFeatureFlags {
  return {
    chargeCodeAccesses: common.isActivatedEIP(6800) || common.isActivatedEIP(7864),
    enforceInitCodeSizeLimit: common.isActivatedEIP(3860),
    limitContractSize: common.isActivatedEIP(3860),
    selfdestructOnlySameTransaction: common.isActivatedEIP(6780),
  }
}

export function createEVMForkContext(common: Common, opcodeMap: OpcodeMap): EVMForkContext {
  const opcodeBaseGas = new Int32Array(256).fill(-1)
  for (let i = 0; i < 256; i++) {
    const entry = opcodeMap[i]
    if (entry !== undefined && entry.opcodeInfo.isInvalid === false) {
      opcodeBaseGas[i] = entry.opcodeInfo.fee
    }
  }

  return Object.freeze({
    ...createEVMFeatureFlags(common),
    configVersion: common.configVersion,
    hardfork: common.hardfork(),
    opcodeBaseGas,
    isIstanbul: common.gteHardfork(Hardfork.Istanbul),
    hasEip2929: common.isActivatedEIP(2929),
    hasEip4399: common.isActivatedEIP(4399),
    hasEip8024: common.isActivatedEIP(8024),
    hasEip7928: common.isActivatedEIP(7928),
    hasEip8037: common.isActivatedEIP(8037),
    hasEip8038: common.isActivatedEIP(8038),
    storageWriteGas: optionalParamNumber(common, 'storageWriteGas'),
    refundStorageClearGas: optionalParamNumber(common, 'refundStorageClearGas'),
    stateBytesPerStorageSet: optionalParamNumber(common, 'stateBytesPerStorageSet'),
    memoryGas: optionalParamNumber(common, 'memoryGas'),
    quadCoefficientDivGas: optionalParamNumber(common, 'quadCoefficientDivGas'),
    copyGas: optionalParamNumber(common, 'copyGas'),
    keccak256WordGas: optionalParamNumber(common, 'keccak256WordGas'),
    expByteGas: optionalParamNumber(common, 'expByteGas'),
    logTopicGas: optionalParamNumber(common, 'logTopicGas'),
    logDataGas: optionalParamNumber(common, 'logDataGas'),
    coldAccountAccessGas: optionalParamNumber(common, 'coldaccountaccessGas'),
    coldSloadGas: optionalParamNumber(common, 'coldsloadGas'),
    warmStorageReadGas: optionalParamNumber(common, 'warmstoragereadGas'),
    sstoreResetGas: optionalParamNumber(common, 'sstoreResetGas'),
    sstoreInitGasEIP2200: optionalParamNumber(common, 'sstoreInitEIP2200Gas'),
    sstoreCleanGasEIP2200: optionalParamNumber(common, 'sstoreCleanEIP2200Gas'),
    sstoreDirtyGasEIP2200: optionalParamNumber(common, 'sstoreDirtyEIP2200Gas'),
    sstoreClearRefundEIP2200: optionalParamNumber(common, 'sstoreClearRefundEIP2200Gas'),
    sstoreNoopGasEIP2200: optionalParamNumber(common, 'sstoreNoopEIP2200Gas'),
    sstoreReentryGasEIP2200: optionalParamNumber(common, 'sstoreSentryEIP2200Gas'),
    sstoreInitRefundEIP2200: optionalParamNumber(common, 'sstoreInitRefundEIP2200Gas'),
    sstoreCleanRefundEIP2200: optionalParamNumber(common, 'sstoreCleanRefundEIP2200Gas'),
  })
}
