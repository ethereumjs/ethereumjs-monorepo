import {
  Account,
  Address,
  EthereumJSErrorWithoutCode,
  MAX_UINT64,
  bigIntToAddressBytes,
  bigIntToBytes,
  bytesToBigInt,
  bytesToHex,
  equalsBytes,
  setLengthLeft,
  writeBigIntToBytes32,
} from '@ethereumjs/util'

import { EVMError } from '../errors.ts'
import { Message } from '../message.ts'
import { createAddressFromStackBigInt, setLengthLeftStorage } from '../opcodes/util.ts'
import { DELEGATION_7702_FLAG } from '../types.ts'

import {
  HALT_INITCODE_SIZE_VIOLATION,
  HALT_NONE,
  HALT_OUT_OF_GAS,
  HALT_REFUND_EXHAUSTED,
  HALT_STACK_UNDERFLOW,
  HALT_STATIC_STATE_CHANGE,
  HALT_STOP,
  memoryExpansionGas,
  wordGas,
} from './binaryDynamicGas.ts'
import {
  EIP_FLAG_2929,
  EIP_FLAG_3860,
  EIP_FLAG_6780,
  EIP_FLAG_7702,
  forkAtLeast,
} from './forkConfig.ts'

import type { Common } from '@ethereumjs/common'
import type { PrefixedHexString } from '@ethereumjs/util'
import type { EVM } from '../evm.ts'
import type { Env, RunResult } from '../interpreter.ts'
import type { EVMResult } from '../types.ts'
import type { BinaryJournal } from './binaryJournal.ts'
import type { BinaryMemory } from './binaryMemory.ts'
import type { BinaryStack } from './binaryStack.ts'
import type { ForkConfig } from './forkConfig.ts'

/**
 * Mutable frame state shared by the synchronous loop and the async opcode handlers.
 *
 * The loop keeps `pc`, `gasLeft` and the stack pointer in locals and writes them back here
 * before handing an opcode to {@link runAsyncOpcode}; it reads them again afterwards.
 */
export interface BinaryFrame {
  readonly evm: EVM
  readonly common: Common
  readonly fork: ForkConfig
  readonly env: Env
  readonly result: RunResult
  readonly stack: BinaryStack
  readonly mem: BinaryMemory
  readonly journal: BinaryJournal
  readonly addressBytes: Uint8Array
  gasLeft: number
  gasRefund: number
  pc: number
  returnBytes: Uint8Array
}

type SstoreParams = {
  initRefund2200: number
  cleanRefund2200: number
  netNoop: number
  netInit: number
  netClean: number
  netDirty: number
  netClearRefund: number
  netResetClearRefund: number
  netResetRefund: number
}

const EMPTY = new Uint8Array(0)
const sstoreParamCache = new WeakMap<ForkConfig, SstoreParams>()

function optionalParam(common: Common, name: string): number {
  let raw: bigint
  try {
    raw = common.param(name)
  } catch {
    return 0
  }
  return Number(raw)
}

function sstoreParams(frame: BinaryFrame): SstoreParams {
  let params = sstoreParamCache.get(frame.fork)
  if (params === undefined) {
    const c = frame.common
    params = {
      initRefund2200: optionalParam(c, 'sstoreInitRefundEIP2200Gas'),
      cleanRefund2200: optionalParam(c, 'sstoreCleanRefundEIP2200Gas'),
      netNoop: optionalParam(c, 'netSstoreNoopGas'),
      netInit: optionalParam(c, 'netSstoreInitGas'),
      netClean: optionalParam(c, 'netSstoreCleanGas'),
      netDirty: optionalParam(c, 'netSstoreDirtyGas'),
      netClearRefund: optionalParam(c, 'netSstoreClearRefundGas'),
      netResetClearRefund: optionalParam(c, 'netSstoreResetClearRefundGas'),
      netResetRefund: optionalParam(c, 'netSstoreResetRefundGas'),
    }
    sstoreParamCache.set(frame.fork, params)
  }
  return params
}

function hasFlag(frame: BinaryFrame, flag: bigint): boolean {
  return (frame.fork.eipFlags & flag) !== 0n
}

function storageKey(word: bigint): Uint8Array {
  const key = new Uint8Array(32)
  writeBigIntToBytes32(word, key, 0)
  return key
}

/** EIP-2929 account access: warms the address and returns the cold or warm fee. */
function accountAccessGas(frame: BinaryFrame, address: Uint8Array): number {
  if (!hasFlag(frame, EIP_FLAG_2929)) return 0
  if (frame.journal.isWarmedAddressBytes(address)) return frame.fork.warmStorageReadGas
  frame.journal.addWarmedAddressBytes(address)
  return frame.fork.coldAccountAccessGas
}

/** Subtracts `cost`, zeroing `gasLeft` when it does not fit (classic `useGas`). */
function useGas(frame: BinaryFrame, cost: number): boolean {
  if (frame.gasLeft < cost) {
    frame.gasLeft = 0
    return false
  }
  frame.gasLeft -= cost
  return true
}

function charge(frame: BinaryFrame, cost: number, opPc: number): number {
  if (!useGas(frame, cost)) return HALT_OUT_OF_GAS
  frame.pc = opPc + 1
  return HALT_NONE
}

function push(frame: BinaryFrame, value: bigint): void {
  const stack = frame.stack
  stack.items[stack.sp++] = value
}

async function reloadContract(frame: BinaryFrame, message: string): Promise<void> {
  const account = await frame.evm.stateManager.getAccount(frame.env.address)
  if (!account) {
    throw EthereumJSErrorWithoutCode(message)
  }
  frame.env.contract = account
}

/**
 * Dynamic gas, charge, `pc` advance and body for the opcodes that read state or enter a
 * child frame. Returns a halt code ({@link HALT_NONE} to keep running).
 */
export async function runAsyncOpcode(
  frame: BinaryFrame,
  op: number,
  opPc: number,
  base: number,
): Promise<number> {
  switch (op) {
    case 0x31:
    case 0x3b:
    case 0x3f:
      return accountRead(frame, op, opPc, base)
    case 0x3c:
      return extCodeCopy(frame, opPc, base)
    case 0x40:
      return blockHash(frame, opPc, base)
    case 0x54:
      return sload(frame, opPc, base)
    case 0x55:
      return sstore(frame, opPc, base)
    case 0xf0:
    case 0xf5:
      return createOp(frame, op, opPc, base)
    case 0xf1:
    case 0xf2:
    case 0xf4:
    case 0xfa:
      return callOp(frame, op, opPc, base)
    case 0xff:
      return selfDestruct(frame, opPc, base)
    default:
      throw EthereumJSErrorWithoutCode(
        `BinaryInterpreter: opcode 0x${op.toString(16)} is not async`,
      )
  }
}

async function accountRead(frame: BinaryFrame, op: number, opPc: number, base: number) {
  const stack = frame.stack
  if (stack.sp < 1) return HALT_STACK_UNDERFLOW
  const address = createAddressFromStackBigInt(stack.items[stack.sp - 1])
  const halt = charge(frame, base + accountAccessGas(frame, address.bytes), opPc)
  if (halt !== HALT_NONE) return halt
  stack.sp--
  const stateManager = frame.evm.stateManager
  if (op === 0x31) {
    if (address.equals(frame.env.address)) {
      push(frame, frame.env.contract.balance)
    } else {
      const account = await stateManager.getAccount(address)
      push(frame, account?.balance ?? 0n)
    }
  } else if (op === 0x3b) {
    const code = await stateManager.getCode(address)
    push(frame, BigInt(code.length))
  } else {
    const account = await stateManager.getAccount(address)
    push(frame, !account || account.isEmpty() ? 0n : bytesToBigInt(account.codeHash))
  }
  return HALT_NONE
}

async function extCodeCopy(frame: BinaryFrame, opPc: number, base: number) {
  const stack = frame.stack
  const items = stack.items
  const sp = stack.sp
  if (sp < 4) return HALT_STACK_UNDERFLOW
  const address = createAddressFromStackBigInt(items[sp - 1])
  const memOffset = items[sp - 2]
  const codeOffset = items[sp - 3]
  const length = items[sp - 4]
  let cost = base + memoryExpansionGas(frame.mem, memOffset, length, frame.fork)
  cost += accountAccessGas(frame, address.bytes)
  if (length !== 0n) cost += wordGas(length, frame.fork.copyGas)
  const halt = charge(frame, cost, opPc)
  if (halt !== HALT_NONE) return halt
  stack.sp = sp - 4
  if (length !== 0n) {
    const code = await frame.evm.stateManager.getCode(address)
    const src = codeOffset > BigInt(code.length) ? code.length : Number(codeOffset)
    frame.mem.writeSlice(Number(memOffset), code, src, Number(length))
  }
  return HALT_NONE
}

async function blockHash(frame: BinaryFrame, opPc: number, base: number) {
  const halt = charge(frame, base, opPc)
  if (halt !== HALT_NONE) return halt
  const stack = frame.stack
  if (stack.sp < 1) return HALT_STACK_UNDERFLOW
  const number = stack.items[--stack.sp]
  const current = frame.env.block.header.number
  const common = frame.common
  if (common.isActivatedEIP(7709)) {
    if (number >= current) {
      push(frame, 0n)
      return HALT_NONE
    }
    const diff = current - number
    if (diff > 256n || diff <= 0n) {
      push(frame, 0n)
      return HALT_NONE
    }
    const historyAddress = new Address(bigIntToAddressBytes(common.param('historyStorageAddress')))
    const key = setLengthLeft(bigIntToBytes(number % common.param('historyServeWindow')), 32)
    const storage = await frame.evm.stateManager.getStorage(historyAddress, key)
    push(frame, bytesToBigInt(storage))
    return HALT_NONE
  }
  const diff = current - number
  if (diff > 256n || diff <= 0n) {
    push(frame, 0n)
    return HALT_NONE
  }
  const block = await frame.evm.blockchain.getBlock(Number(number))
  push(frame, bytesToBigInt(block.hash()))
  return HALT_NONE
}

async function sload(frame: BinaryFrame, opPc: number, base: number) {
  const stack = frame.stack
  if (stack.sp < 1) return HALT_STACK_UNDERFLOW
  const key = storageKey(stack.items[stack.sp - 1])
  let cost = base
  if (hasFlag(frame, EIP_FLAG_2929)) {
    if (frame.journal.isWarmedStorageBytes(frame.addressBytes, key)) {
      cost += frame.fork.warmStorageReadGas
    } else {
      frame.journal.addWarmedStorageBytes(frame.addressBytes, key)
      cost += frame.fork.coldSloadGas
    }
  }
  const halt = charge(frame, cost, opPc)
  if (halt !== HALT_NONE) return halt
  stack.sp--
  const value = await frame.evm.stateManager.getStorage(frame.env.address, key)
  push(frame, value.length > 0 ? bytesToBigInt(value) : 0n)
  return HALT_NONE
}

/** EIP-2929 discount on the EIP-2200 noop and reset refunds when the slot is already warm. */
function adjustSstoreGas2929(
  frame: BinaryFrame,
  key: Uint8Array,
  defaultCost: number,
  kind: 'noop' | 'initRefund' | 'cleanRefund',
): number {
  if (!hasFlag(frame, EIP_FLAG_2929)) return defaultCost
  if (!frame.journal.isWarmedStorageBytes(frame.addressBytes, key)) return defaultCost
  const fork = frame.fork
  switch (kind) {
    case 'noop':
      return fork.warmStorageReadGas
    case 'initRefund':
      return fork.sstoreInitGasEIP2200 - fork.warmStorageReadGas
    case 'cleanRefund':
      return fork.sstoreResetGas - fork.coldSloadGas - fork.warmStorageReadGas
  }
}

/**
 * EIP-2200 net metering (Istanbul and later). Returns the cost, or `-halt` for the stipend
 * sentry (`OUT_OF_GAS`, gas unchanged) and refund underflow (`REFUND_EXHAUSTED`).
 */
function sstoreGas2200(
  frame: BinaryFrame,
  current: Uint8Array,
  original: Uint8Array,
  value: Uint8Array,
  key: Uint8Array,
): number {
  const fork = frame.fork
  if (frame.gasLeft <= fork.sstoreReentryGasEIP2200) return -HALT_OUT_OF_GAS
  if (equalsBytes(current, value)) {
    return adjustSstoreGas2929(frame, key, fork.sstoreNoopGasEIP2200, 'noop')
  }
  if (equalsBytes(original, current)) {
    if (original.length === 0) return fork.sstoreInitGasEIP2200
    if (value.length === 0) frame.gasRefund += fork.sstoreClearRefundEIP2200
    return fork.sstoreCleanGasEIP2200
  }
  if (original.length > 0) {
    if (current.length === 0) {
      frame.gasRefund -= fork.sstoreClearRefundEIP2200
      if (frame.gasRefund < 0) {
        frame.gasRefund = 0
        return -HALT_REFUND_EXHAUSTED
      }
    } else if (value.length === 0) {
      frame.gasRefund += fork.sstoreClearRefundEIP2200
    }
  }
  if (equalsBytes(original, value)) {
    const params = sstoreParams(frame)
    if (original.length === 0) {
      frame.gasRefund += adjustSstoreGas2929(frame, key, params.initRefund2200, 'initRefund')
    } else {
      frame.gasRefund += adjustSstoreGas2929(frame, key, params.cleanRefund2200, 'cleanRefund')
    }
  }
  return fork.sstoreDirtyGasEIP2200
}

/** EIP-1283 net metering (Constantinople only). */
function sstoreGas1283(
  frame: BinaryFrame,
  current: Uint8Array,
  original: Uint8Array,
  value: Uint8Array,
): number {
  const params = sstoreParams(frame)
  if (equalsBytes(current, value)) return params.netNoop
  if (equalsBytes(original, current)) {
    if (original.length === 0) return params.netInit
    if (value.length === 0) frame.gasRefund += params.netClearRefund
    return params.netClean
  }
  if (original.length !== 0) {
    if (current.length === 0) {
      frame.gasRefund -= params.netClearRefund
      if (frame.gasRefund < 0) {
        frame.gasRefund = 0
        return -HALT_REFUND_EXHAUSTED
      }
    } else if (value.length === 0) {
      frame.gasRefund += params.netClearRefund
    }
  }
  if (equalsBytes(original, value)) {
    frame.gasRefund += original.length === 0 ? params.netResetClearRefund : params.netResetRefund
  }
  return params.netDirty
}

/** Frontier through Petersburg SSTORE schedule. */
function sstoreGasLegacy(frame: BinaryFrame, current: Uint8Array, value: Uint8Array): number {
  const fork = frame.fork
  if ((value.length === 0) === (current.length === 0)) return fork.sstoreResetGas
  if (value.length === 0) {
    frame.gasRefund += fork.sstoreClearRefundGas
    return fork.sstoreResetGas
  }
  return fork.sstoreSetGas
}

async function sstore(frame: BinaryFrame, opPc: number, base: number) {
  if (frame.env.isStatic) return HALT_STATIC_STATE_CHANGE
  const stack = frame.stack
  const sp = stack.sp
  if (sp < 2) return HALT_STACK_UNDERFLOW
  const key = storageKey(stack.items[sp - 1])
  const word = stack.items[sp - 2]
  const value = word === 0n ? EMPTY : bigIntToBytes(word)
  const stateManager = frame.evm.stateManager
  const address = frame.env.address
  const current = setLengthLeftStorage(await stateManager.getStorage(address, key))
  const original = setLengthLeftStorage(await stateManager.originalStorageCache.get(address, key))
  const newValue = setLengthLeftStorage(value)
  const fork = frame.fork
  let dynamic: number
  if (fork.hardfork === 'constantinople') {
    dynamic = sstoreGas1283(frame, current, original, newValue)
  } else if (forkAtLeast(fork, 'istanbul')) {
    dynamic = sstoreGas2200(frame, current, original, newValue, key)
  } else {
    dynamic = sstoreGasLegacy(frame, current, newValue)
  }
  if (dynamic < 0) return -dynamic
  let cost = base + dynamic
  if (
    hasFlag(frame, EIP_FLAG_2929) &&
    !frame.journal.isWarmedStorageBytes(frame.addressBytes, key)
  ) {
    frame.journal.addWarmedStorageBytes(frame.addressBytes, key)
    cost += fork.coldSloadGas
  }
  const halt = charge(frame, cost, opPc)
  if (halt !== HALT_NONE) return halt
  stack.sp = sp - 2
  await stateManager.putStorage(address, key, value)
  await reloadContract(frame, 'could not read account while persisting memory')
  return HALT_NONE
}

async function createOp(frame: BinaryFrame, op: number, opPc: number, base: number) {
  const isCreate2 = op === 0xf5
  const stack = frame.stack
  const items = stack.items
  const sp = stack.sp
  if (sp < (isCreate2 ? 4 : 3)) return HALT_STACK_UNDERFLOW
  if (frame.env.isStatic) return HALT_STATIC_STATE_CHANGE
  const fork = frame.fork
  const value = items[sp - 1]
  const offset = items[sp - 2]
  const length = items[sp - 3]
  let cost = base
  if (isCreate2) cost += memoryExpansionGas(frame.mem, offset, length, fork)
  if (hasFlag(frame, EIP_FLAG_2929)) frame.journal.addWarmedAddressBytes(frame.addressBytes)
  if (hasFlag(frame, EIP_FLAG_3860)) cost += wordGas(length, fork.createInitCodeWordGas)
  if (isCreate2) {
    cost += wordGas(length, fork.keccak256WordGas)
  } else {
    cost += memoryExpansionGas(frame.mem, offset, length, fork)
  }
  const halt = charge(frame, cost, opPc)
  if (halt !== HALT_NONE) return halt
  let childGas = frame.gasLeft
  if (forkAtLeast(fork, 'tangerineWhistle')) childGas -= Math.floor(childGas / 64)

  const salt = isCreate2 ? setLengthLeft(bigIntToBytes(items[sp - 4]), 32) : undefined
  stack.sp = sp - (isCreate2 ? 4 : 3)
  if (
    hasFlag(frame, EIP_FLAG_3860) &&
    length > BigInt(fork.maxInitCodeSize) &&
    !frame.evm.allowUnlimitedInitCodeSize
  ) {
    return HALT_INITCODE_SIZE_VIOLATION
  }
  const data = length !== 0n ? frame.mem.readSliceCopy(Number(offset), Number(length)) : EMPTY
  return create(frame, BigInt(childGas), value, data, salt)
}

/** Port of classic `Interpreter.create` without the Amsterdam (7928 / 8037 / 8038) branches. */
async function create(
  frame: BinaryFrame,
  gasLimit: bigint,
  value: bigint,
  codeToRun: Uint8Array,
  salt: Uint8Array | undefined,
): Promise<number> {
  const env = frame.env
  const result = frame.result
  const selfdestruct = new Map(result.selfdestruct)
  frame.returnBytes = EMPTY

  if (env.depth >= frame.fork.stackLimit || env.contract.balance < value) {
    push(frame, 0n)
    return HALT_NONE
  }
  if (env.contract.nonce >= MAX_UINT64) {
    push(frame, 0n)
    return HALT_NONE
  }

  env.contract.nonce += 1n
  await frame.journal.putAccount(env.address, env.contract)

  if (
    hasFlag(frame, EIP_FLAG_3860) &&
    codeToRun.length > frame.fork.maxInitCodeSize &&
    !frame.evm.allowUnlimitedInitCodeSize
  ) {
    push(frame, 0n)
    return HALT_NONE
  }

  const message = new Message({
    caller: env.address,
    gasLimit,
    value,
    data: codeToRun,
    salt,
    depth: env.depth + 1,
    selfdestruct,
    gasRefund: BigInt(frame.gasRefund),
    blobVersionedHashes: env.blobVersionedHashes,
    accessWitness: env.accessWitness,
  })
  let createdAddresses: Set<PrefixedHexString> | undefined
  if (hasFlag(frame, EIP_FLAG_6780)) {
    createdAddresses = new Set(result.createdAddresses)
    message.createdAddresses = createdAddresses
  }

  const results = await frame.evm.runCall({ message })
  const execResult = results.execResult
  if (execResult.logs) {
    result.logs = result.logs.concat(execResult.logs)
  }
  if (!useGas(frame, Number(execResult.executionGasUsed))) return HALT_OUT_OF_GAS

  const error = execResult.exceptionError
  if (error !== undefined && error.error === EVMError.errorMessages.REVERT) {
    frame.returnBytes = execResult.returnValue
  }

  if (error === undefined || error.error === EVMError.errorMessages.CODESTORE_OUT_OF_GAS) {
    mergeChildSets(frame, selfdestruct, createdAddresses)
    await reloadContract(frame, 'could not read contract account')
    frame.gasRefund = Number(execResult.gasRefund ?? 0n)
    if (results.createdAddress) {
      push(frame, bytesToBigInt(results.createdAddress.bytes))
      return HALT_NONE
    }
  }
  push(frame, returnCode(results))
  return HALT_NONE
}

function mergeChildSets(
  frame: BinaryFrame,
  selfdestruct: Map<PrefixedHexString, PrefixedHexString>,
  createdAddresses: Set<PrefixedHexString> | undefined,
): void {
  const result = frame.result
  for (const [addressHex, beneficiaryHex] of selfdestruct) {
    result.selfdestruct.set(addressHex, beneficiaryHex)
  }
  if (createdAddresses !== undefined) {
    for (const item of createdAddresses) {
      result.createdAddresses?.add(item)
    }
  }
}

function returnCode(results: EVMResult): bigint {
  return results.execResult.exceptionError ? 0n : 1n
}

/**
 * CALL-family gas (classic `callFamilyGas` with EIP-7928 / EIP-8037 off): memory, EIP-2929
 * access, value transfer, new account, EIP-7702 delegation, then the EIP-150 child gas.
 */
async function callOp(frame: BinaryFrame, op: number, opPc: number, base: number) {
  const hasValue = op === 0xf1 || op === 0xf2
  const stack = frame.stack
  const items = stack.items
  const sp = stack.sp
  const arity = hasValue ? 7 : 6
  if (sp < arity) return HALT_STACK_UNDERFLOW
  const env = frame.env
  const fork = frame.fork
  const requested = items[sp - 1]
  const toAddress = createAddressFromStackBigInt(items[sp - 2])
  const value = hasValue ? items[sp - 3] : 0n
  const argBase = hasValue ? sp - 4 : sp - 3
  const inOffset = items[argBase]
  const inLength = items[argBase - 1]
  const outOffset = items[argBase - 2]
  const outLength = items[argBase - 3]
  if (op === 0xf1 && env.isStatic && value !== 0n) return HALT_STATIC_STATE_CHANGE

  let cost = base
  cost += memoryExpansionGas(frame.mem, inOffset, inLength, fork)
  cost += memoryExpansionGas(frame.mem, outOffset, outLength, fork)
  cost += accountAccessGas(frame, toAddress.bytes)
  if (hasValue && value !== 0n) cost += fork.callValueTransferGas

  const stateManager = frame.evm.stateManager
  const spuriousDragon = forkAtLeast(fork, 'spuriousDragon')
  if (op === 0xf1 && (value !== 0n || !spuriousDragon)) {
    const account = await stateManager.getAccount(toAddress)
    if (account === undefined || (spuriousDragon && account.isEmpty())) {
      cost += fork.callNewAccountGas
    }
  }

  if (hasFlag(frame, EIP_FLAG_7702)) {
    const code = await stateManager.getCode(toAddress)
    if (equalsBytes(code.slice(0, 3), DELEGATION_7702_FLAG)) {
      cost += accountAccessGas(frame, code.slice(3, 24))
    }
  }

  if (cost > frame.gasLeft) return HALT_OUT_OF_GAS
  const available = frame.gasLeft - cost
  let childGas: number
  if (forkAtLeast(fork, 'tangerineWhistle')) {
    const allowed = available - Math.floor(available / 64)
    childGas = requested > BigInt(allowed) ? allowed : Number(requested)
  } else {
    if (requested > BigInt(available)) return HALT_OUT_OF_GAS
    childGas = Number(requested)
  }

  frame.gasLeft = available
  frame.pc = opPc + 1
  stack.sp = sp - arity

  const data = inLength !== 0n ? frame.mem.readSliceCopy(Number(inOffset), Number(inLength)) : EMPTY
  if (hasValue && value !== 0n) {
    frame.gasLeft += fork.callStipendGas
    childGas += fork.callStipendGas
  }

  const gasLimit = BigInt(childGas)
  const shared = {
    gasLimit,
    data,
    depth: env.depth + 1,
    blobVersionedHashes: env.blobVersionedHashes,
    accessWitness: env.accessWitness,
  }
  let message: Message
  switch (op) {
    case 0xf1:
      message = new Message({
        ...shared,
        caller: env.address,
        to: toAddress,
        value,
        isStatic: env.isStatic,
      })
      break
    case 0xf2:
      message = new Message({
        ...shared,
        caller: env.address,
        to: env.address,
        codeAddress: toAddress,
        value,
        isStatic: env.isStatic,
      })
      break
    case 0xf4:
      message = new Message({
        ...shared,
        caller: env.caller,
        to: env.address,
        codeAddress: toAddress,
        value: env.callValue,
        isStatic: env.isStatic,
        delegatecall: true,
      })
      break
    default:
      message = new Message({
        ...shared,
        caller: env.address,
        to: toAddress,
        value: 0n,
        isStatic: true,
      })
  }

  const halt = await baseCall(frame, message)
  if (halt !== HALT_NONE) return halt
  writeCallOutput(frame, outOffset, outLength)
  return HALT_NONE
}

/** Port of classic `Interpreter._baseCall` without the EIP-8037 branches. Pushes the result. */
async function baseCall(frame: BinaryFrame, message: Message): Promise<number> {
  const env = frame.env
  const result = frame.result
  const selfdestruct = new Map(result.selfdestruct)
  message.selfdestruct = selfdestruct
  message.gasRefund = BigInt(frame.gasRefund)
  frame.returnBytes = EMPTY
  let createdAddresses: Set<PrefixedHexString> | undefined
  if (hasFlag(frame, EIP_FLAG_6780)) {
    createdAddresses = new Set(result.createdAddresses)
    message.createdAddresses = createdAddresses
  }

  if (
    env.depth >= frame.fork.stackLimit ||
    (message.delegatecall !== true && env.contract.balance < message.value)
  ) {
    push(frame, 0n)
    return HALT_NONE
  }

  const results = await frame.evm.runCall({ message })
  const execResult = results.execResult
  if (execResult.logs) {
    result.logs = result.logs.concat(execResult.logs)
  }
  if (!useGas(frame, Number(execResult.executionGasUsed))) return HALT_OUT_OF_GAS

  const error = execResult.exceptionError
  if (
    execResult.returnValue !== undefined &&
    (error === undefined || error.error === EVMError.errorMessages.REVERT)
  ) {
    frame.returnBytes = execResult.returnValue
  }

  if (error === undefined) {
    mergeChildSets(frame, selfdestruct, createdAddresses)
    await reloadContract(frame, 'could not read contract account')
    frame.gasRefund = Number(execResult.gasRefund ?? 0n)
  }
  push(frame, returnCode(results))
  return HALT_NONE
}

function writeCallOutput(frame: BinaryFrame, outOffset: bigint, outLength: bigint): void {
  const returnData = frame.returnBytes
  if (returnData.length === 0) return
  const length = BigInt(returnData.length) < outLength ? returnData.length : Number(outLength)
  if (length === 0) return
  frame.mem.writeSlice(Number(outOffset), returnData, 0, length)
}

async function selfDestruct(frame: BinaryFrame, opPc: number, base: number) {
  const env = frame.env
  if (env.isStatic) return HALT_STATIC_STATE_CHANGE
  const stack = frame.stack
  if (stack.sp < 1) return HALT_STACK_UNDERFLOW
  const toAddress = createAddressFromStackBigInt(stack.items[stack.sp - 1])
  const fork = frame.fork
  const stateManager = frame.evm.stateManager
  const balance = env.contract.balance

  let newAccountGas = 0
  if (forkAtLeast(fork, 'spuriousDragon')) {
    if (balance > 0n) {
      const account = await stateManager.getAccount(toAddress)
      if (account === undefined || account.isEmpty()) newAccountGas = fork.callNewAccountGas
    }
  } else if (forkAtLeast(fork, 'tangerineWhistle')) {
    if ((await stateManager.getAccount(toAddress)) === undefined) {
      newAccountGas = fork.callNewAccountGas
    }
  }

  let cost = base
  if (hasFlag(frame, EIP_FLAG_2929) && !frame.journal.isWarmedAddressBytes(toAddress.bytes)) {
    frame.journal.addWarmedAddressBytes(toAddress.bytes)
    cost += fork.coldAccountAccessGas
  }
  cost += newAccountGas
  const halt = charge(frame, cost, opPc)
  if (halt !== HALT_NONE) return halt
  stack.sp--

  const result = frame.result
  const selfAddressHex = bytesToHex(frame.addressBytes)
  if (!result.selfdestruct.has(selfAddressHex)) {
    frame.gasRefund += fork.selfdestructRefundGas
  }
  result.selfdestruct.set(selfAddressHex, toAddress.toString())

  const toSelf = equalsBytes(toAddress.bytes, frame.addressBytes)
  const contractBalance = env.contract.balance
  if (!toSelf) {
    const toAccount = (await stateManager.getAccount(toAddress)) ?? new Account()
    toAccount.balance += contractBalance
    await frame.journal.putAccount(toAddress, toAccount)
  }

  const doModify =
    !hasFlag(frame, EIP_FLAG_6780) ||
    env.createdAddresses?.has(env.address.toString()) === true ||
    !toSelf
  if (doModify) {
    await stateManager.modifyAccountFields(env.address, { balance: 0n })
  }
  return HALT_STOP
}
