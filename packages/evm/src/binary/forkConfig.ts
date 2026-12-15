import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import { getOpcodesForHF } from '../opcodes/index.ts'
import { paramsEVM } from '../params.ts'

import type { Common } from '@ethereumjs/common'

export type ForkRankName =
  | 'homestead'
  | 'tangerineWhistle'
  | 'spuriousDragon'
  | 'byzantium'
  | 'constantinople'
  | 'petersburg'
  | 'istanbul'
  | 'berlin'
  | 'london'
  | 'paris'
  | 'shanghai'
  | 'cancun'
  | 'prague'
  | 'osaka'
  | 'amsterdam'
  | 'hegota'

export type ForkConfig = {
  readonly hardfork: string
  readonly hfRank: number
  readonly hfRankOf: Readonly<Record<ForkRankName, number>>
  readonly eipFlags: bigint
  readonly opcodeBaseGas: Int32Array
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
  readonly callValueTransferGas: number
  readonly callNewAccountGas: number
  readonly callStipendGas: number
  readonly createInitCodeWordGas: number
  readonly maxInitCodeSize: number
  readonly maxCodeSize: number
  readonly stackLimit: number
  readonly selfdestructRefundGas: number
  readonly selfdestructNewAccountGas: number
  readonly createGas: number
  readonly create2Gas: number
  readonly maxRefundQuotient: number
}

const EIP_NUMBERS = [
  145, 150, 161, 170, 1014, 1052, 1153, 1283, 1344, 1884, 2200, 2929, 3198, 3529, 3541, 3651, 3855,
  3860, 4399, 4844, 5656, 6780, 6800, 7516, 7610, 7702, 7708, 7843, 7864, 7928, 7939, 8024, 8037,
  8038, 8246,
] as const

export const EIP_FLAG_145 = 1n << 0n
export const EIP_FLAG_150 = 1n << 1n
export const EIP_FLAG_161 = 1n << 2n
export const EIP_FLAG_170 = 1n << 3n
export const EIP_FLAG_1014 = 1n << 4n
export const EIP_FLAG_1052 = 1n << 5n
export const EIP_FLAG_1153 = 1n << 6n
export const EIP_FLAG_1283 = 1n << 7n
export const EIP_FLAG_1344 = 1n << 8n
export const EIP_FLAG_1884 = 1n << 9n
export const EIP_FLAG_2200 = 1n << 10n
export const EIP_FLAG_2929 = 1n << 11n
export const EIP_FLAG_3198 = 1n << 12n
export const EIP_FLAG_3529 = 1n << 13n
export const EIP_FLAG_3541 = 1n << 14n
export const EIP_FLAG_3651 = 1n << 15n
export const EIP_FLAG_3855 = 1n << 16n
export const EIP_FLAG_3860 = 1n << 17n
export const EIP_FLAG_4399 = 1n << 18n
export const EIP_FLAG_4844 = 1n << 19n
export const EIP_FLAG_5656 = 1n << 20n
export const EIP_FLAG_6780 = 1n << 21n
export const EIP_FLAG_6800 = 1n << 22n
export const EIP_FLAG_7516 = 1n << 23n
export const EIP_FLAG_7610 = 1n << 24n
export const EIP_FLAG_7702 = 1n << 25n
export const EIP_FLAG_7708 = 1n << 26n
export const EIP_FLAG_7843 = 1n << 27n
export const EIP_FLAG_7864 = 1n << 28n
export const EIP_FLAG_7928 = 1n << 29n
export const EIP_FLAG_7939 = 1n << 30n
export const EIP_FLAG_8024 = 1n << 31n
export const EIP_FLAG_8037 = 1n << 32n
export const EIP_FLAG_8038 = 1n << 33n
export const EIP_FLAG_8246 = 1n << 34n

const RANK_NAMES: ForkRankName[] = [
  'homestead',
  'tangerineWhistle',
  'spuriousDragon',
  'byzantium',
  'constantinople',
  'petersburg',
  'istanbul',
  'berlin',
  'london',
  'paris',
  'shanghai',
  'cancun',
  'prague',
  'osaka',
  'amsterdam',
  'hegota',
]

const cache = new WeakMap<Common, ForkConfig>()
const watched = new WeakSet<Common>()

function paramNumber(common: Common, name: string): number {
  let raw: bigint
  try {
    raw = common.param(name)
  } catch {
    return 0
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) {
    throw EthereumJSErrorWithoutCode(`ForkConfig param ${name} is not a safe integer`)
  }
  return value
}

function buildEipFlags(common: Common): bigint {
  let flags = 0n
  for (let bit = 0; bit < EIP_NUMBERS.length; bit++) {
    if (common.isActivatedEIP(EIP_NUMBERS[bit])) {
      flags |= 1n << BigInt(bit)
    }
  }
  return flags
}

function buildHfRankOf(common: Common): Readonly<Record<ForkRankName, number>> {
  const hardforks = common.hardforks()
  const rankByName = new Map<string, number>()
  for (let i = 0; i < hardforks.length; i++) {
    rankByName.set(hardforks[i].name, i)
  }
  const hfRankOf = {} as Record<ForkRankName, number>
  for (const name of RANK_NAMES) {
    hfRankOf[name] = rankByName.get(name) ?? Number.MAX_SAFE_INTEGER
  }
  return Object.freeze(hfRankOf)
}

function watch(common: Common): void {
  if (watched.has(common)) {
    return
  }
  watched.add(common)
  common.events.on('hardforkChanged', () => {
    cache.delete(common)
  })
  const origUpdate = common.updateParams.bind(common)
  const origReset = common.resetParams.bind(common)
  const origSetEIPs = common.setEIPs.bind(common)
  common.updateParams = (params) => {
    origUpdate(params)
    cache.delete(common)
  }
  common.resetParams = (params) => {
    origReset(params)
    cache.delete(common)
  }
  common.setEIPs = (eips) => {
    origSetEIPs(eips)
    cache.delete(common)
  }
}

function opcodeMapForCommon(common: Common) {
  try {
    return getOpcodesForHF(common).opcodeMap
  } catch {
    common.updateParams(paramsEVM)
    return getOpcodesForHF(common).opcodeMap
  }
}

export function compileForkConfig(common: Common): ForkConfig {
  const hardforks = common.hardforks()
  const current = common.hardfork()
  let hfRank = 0
  for (let i = 0; i < hardforks.length; i++) {
    if (hardforks[i].name === current) {
      hfRank = i
      break
    }
  }
  const opcodeMap = opcodeMapForCommon(common)
  const opcodeBaseGas = new Int32Array(256).fill(-1)
  for (let i = 0; i < 256; i++) {
    const entry = opcodeMap[i]
    if (entry !== undefined && entry.opcodeInfo.isInvalid === false) {
      opcodeBaseGas[i] = entry.opcodeInfo.fee
    }
  }
  const config: ForkConfig = {
    hardfork: current,
    hfRank,
    hfRankOf: buildHfRankOf(common),
    eipFlags: buildEipFlags(common),
    opcodeBaseGas,
    memoryGas: paramNumber(common, 'memoryGas'),
    quadCoefficientDivGas: paramNumber(common, 'quadCoefficientDivGas'),
    copyGas: paramNumber(common, 'copyGas'),
    keccak256WordGas: paramNumber(common, 'keccak256WordGas'),
    expByteGas: paramNumber(common, 'expByteGas'),
    logTopicGas: paramNumber(common, 'logTopicGas'),
    logDataGas: paramNumber(common, 'logDataGas'),
    coldAccountAccessGas: paramNumber(common, 'coldaccountaccessGas'),
    coldSloadGas: paramNumber(common, 'coldsloadGas'),
    warmStorageReadGas: paramNumber(common, 'warmstoragereadGas'),
    sstoreSetGas: paramNumber(common, 'sstoreSetGas'),
    sstoreResetGas: paramNumber(common, 'sstoreResetGas'),
    sstoreClearRefundGas: paramNumber(common, 'sstoreRefundGas'),
    sstoreInitGasEIP2200: paramNumber(common, 'sstoreInitEIP2200Gas'),
    sstoreCleanGasEIP2200: paramNumber(common, 'sstoreCleanEIP2200Gas'),
    sstoreDirtyGasEIP2200: paramNumber(common, 'sstoreDirtyEIP2200Gas'),
    sstoreClearRefundEIP2200: paramNumber(common, 'sstoreClearRefundEIP2200Gas'),
    sstoreNoopGasEIP2200: paramNumber(common, 'sstoreNoopEIP2200Gas'),
    sstoreReentryGasEIP2200: paramNumber(common, 'sstoreSentryEIP2200Gas'),
    callValueTransferGas: paramNumber(common, 'callValueTransferGas'),
    callNewAccountGas: paramNumber(common, 'callNewAccountGas'),
    callStipendGas: paramNumber(common, 'callStipendGas'),
    createInitCodeWordGas: paramNumber(common, 'initCodeWordGas'),
    maxInitCodeSize: paramNumber(common, 'maxInitCodeSize'),
    maxCodeSize: paramNumber(common, 'maxCodeSize'),
    stackLimit: paramNumber(common, 'stackLimit'),
    selfdestructRefundGas: paramNumber(common, 'selfdestructRefundGas'),
    selfdestructNewAccountGas: paramNumber(common, 'callNewAccountGas'),
    createGas: paramNumber(common, 'createGas'),
    create2Gas: paramNumber(common, 'create2Gas'),
    maxRefundQuotient: paramNumber(common, 'maxRefundQuotient'),
  }
  return Object.freeze(config)
}

export function getForkConfig(common: Common): ForkConfig {
  watch(common)
  let config = cache.get(common)
  if (config === undefined) {
    config = compileForkConfig(common)
    cache.set(common, config)
  }
  return config
}

export function forkAtLeast(config: ForkConfig, name: ForkRankName): boolean {
  return config.hfRank >= config.hfRankOf[name]
}
