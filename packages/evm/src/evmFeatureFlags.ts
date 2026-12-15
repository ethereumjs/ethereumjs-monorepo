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
  // Hardfork gates used by EVM execution paths
  readonly isTangerineWhistle: boolean
  readonly isSpuriousDragon: boolean
  readonly isConstantinople: boolean
  readonly isPetersburg: boolean
  readonly isIstanbul: boolean
  // Active EIP gates used by EVM execution paths
  readonly hasEip2929: boolean
  readonly hasEip4399: boolean
  readonly hasEip7702: boolean
  readonly hasEip8024: boolean
  /** Temporary WP-03 deferral gate until WP-05 implements Amsterdam/Hegota execution parity. */
  readonly hasAmsterdamExecutionEips: boolean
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
  readonly sstoreSetGas: number
  readonly sstoreResetGas: number
  readonly sstoreClearRefundGas: number
  readonly sstoreInitGasEIP2200: number
  readonly sstoreCleanGasEIP2200: number
  readonly sstoreDirtyGasEIP2200: number
  readonly sstoreClearRefundEIP2200: number
  readonly sstoreNoopGasEIP2200: number
  readonly sstoreReentryGasEIP2200: number
  readonly sstoreInitRefundEIP2200: number
  readonly sstoreCleanRefundEIP2200: number
  readonly netSstoreNoopGas: number
  readonly netSstoreInitGas: number
  readonly netSstoreCleanGas: number
  readonly netSstoreDirtyGas: number
  readonly netSstoreClearRefundGas: number
  readonly netSstoreResetClearRefundGas: number
  readonly netSstoreResetRefundGas: number
  readonly callValueTransferGas: number
  readonly callNewAccountGas: number
  readonly callStipendGas: number
  readonly stackLimit: number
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
    isTangerineWhistle: common.gteHardfork(Hardfork.TangerineWhistle),
    isSpuriousDragon: common.gteHardfork(Hardfork.SpuriousDragon),
    isConstantinople: common.gteHardfork(Hardfork.Constantinople),
    isPetersburg: common.gteHardfork(Hardfork.Petersburg),
    isIstanbul: common.gteHardfork(Hardfork.Istanbul),
    hasEip2929: common.isActivatedEIP(2929),
    hasEip4399: common.isActivatedEIP(4399),
    hasEip7702: common.isActivatedEIP(7702),
    hasEip8024: common.isActivatedEIP(8024),
    hasAmsterdamExecutionEips:
      common.isActivatedEIP(7708) ||
      common.isActivatedEIP(7928) ||
      common.isActivatedEIP(8024) ||
      common.isActivatedEIP(8037) ||
      common.isActivatedEIP(8038) ||
      common.isActivatedEIP(8246),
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
    sstoreSetGas: optionalParamNumber(common, 'sstoreSetGas'),
    sstoreResetGas: optionalParamNumber(common, 'sstoreResetGas'),
    sstoreClearRefundGas: optionalParamNumber(common, 'sstoreRefundGas'),
    sstoreInitGasEIP2200: optionalParamNumber(common, 'sstoreInitEIP2200Gas'),
    sstoreCleanGasEIP2200: optionalParamNumber(common, 'sstoreCleanEIP2200Gas'),
    sstoreDirtyGasEIP2200: optionalParamNumber(common, 'sstoreDirtyEIP2200Gas'),
    sstoreClearRefundEIP2200: optionalParamNumber(common, 'sstoreClearRefundEIP2200Gas'),
    sstoreNoopGasEIP2200: optionalParamNumber(common, 'sstoreNoopEIP2200Gas'),
    sstoreReentryGasEIP2200: optionalParamNumber(common, 'sstoreSentryEIP2200Gas'),
    sstoreInitRefundEIP2200: optionalParamNumber(common, 'sstoreInitRefundEIP2200Gas'),
    sstoreCleanRefundEIP2200: optionalParamNumber(common, 'sstoreCleanRefundEIP2200Gas'),
    netSstoreNoopGas: optionalParamNumber(common, 'netSstoreNoopGas'),
    netSstoreInitGas: optionalParamNumber(common, 'netSstoreInitGas'),
    netSstoreCleanGas: optionalParamNumber(common, 'netSstoreCleanGas'),
    netSstoreDirtyGas: optionalParamNumber(common, 'netSstoreDirtyGas'),
    netSstoreClearRefundGas: optionalParamNumber(common, 'netSstoreClearRefundGas'),
    netSstoreResetClearRefundGas: optionalParamNumber(common, 'netSstoreResetClearRefundGas'),
    netSstoreResetRefundGas: optionalParamNumber(common, 'netSstoreResetRefundGas'),
    callValueTransferGas: optionalParamNumber(common, 'callValueTransferGas'),
    callNewAccountGas: optionalParamNumber(common, 'callNewAccountGas'),
    callStipendGas: optionalParamNumber(common, 'callStipendGas'),
    stackLimit: optionalParamNumber(common, 'stackLimit'),
  })
}
