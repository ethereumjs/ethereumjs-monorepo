import {
  EthereumJSErrorWithoutCode,
  bigIntToBytes,
  bytesToBigInt,
  equalsBytes,
  getBinaryAccountBalance,
  getBinaryAccountCodeHash,
  isBinaryAccountEmpty,
  writeBigIntToBytes32,
} from '@ethereumjs/util'

import { createAddressFromStackBigInt, setLengthLeftStorage } from '../opcodes/util.ts'

import {
  HALT_NONE,
  HALT_OUT_OF_GAS,
  HALT_REFUND_EXHAUSTED,
  HALT_STACK_UNDERFLOW,
  HALT_STATIC_STATE_CHANGE,
  memoryExpansionGas,
  wordGas,
} from './binaryDynamicGas.ts'

import type { Common } from '@ethereumjs/common'
import type { EVM } from '../evm.ts'
import type { EVMForkContext } from '../evmFeatureFlags.ts'
import type { Env, RunResult } from '../interpreter.ts'
import type { Journal } from '../journal.ts'
import type { Memory } from '../memory.ts'
import type { Stack } from '../stack.ts'

/**
 * Mutable frame state shared by the synchronous loop and the async opcode handlers.
 *
 * The loop keeps `pc`, `gasLeft` and the stack pointer (`stack._len`) in locals and
 * writes them back before handing an opcode to {@link runAsyncOpcode}; it reads them
 * again afterwards.
 */
export interface BinaryFrame {
  readonly evm: EVM
  readonly common: Common
  readonly fork: EVMForkContext
  readonly env: Env
  readonly result: RunResult
  readonly stack: Stack
  readonly mem: Memory
  readonly journal: Journal
  readonly addressBytes: Uint8Array
  readonly addressScratch: Uint8Array
  readonly slotScratch: Uint8Array
  readonly wordScratch: Uint8Array
  readonly accountScratch: Uint8Array
  gasLeft: number
  gasRefund: number
  pc: number
  returnBytes: Uint8Array
  delegateClassicStep(op: number, opPc: number): Promise<number>
}

/** Loop exit when a leaf state opcode must use {@link runAsyncOpcode}. */
export const PENDING_ASYNC = -1

export type SyncLeafResult = {
  halt: number
  sp: number
  pc: number
  gasLeft: number
}

const EMPTY = new Uint8Array(0)

function pending(sp: number, pc: number, gasLeft: number): SyncLeafResult {
  return { halt: PENDING_ASYNC, sp, pc, gasLeft }
}

function addressFromStackWord(frame: BinaryFrame, word: bigint): void {
  writeBigIntToBytes32(word, frame.wordScratch, 0)
  frame.addressScratch.set(frame.wordScratch.subarray(12, 32))
}

function slotFromStackWord(frame: BinaryFrame, word: bigint): void {
  writeBigIntToBytes32(word, frame.slotScratch, 0)
}

function storageKey(word: bigint): Uint8Array {
  const key = new Uint8Array(32)
  writeBigIntToBytes32(word, key, 0)
  return key
}

/** EIP-2929 account access: warms the address and returns the cold or warm fee. */
function accountAccessGas(frame: BinaryFrame, address: Uint8Array): number {
  if (!frame.fork.hasEip2929) return 0
  if (frame.journal.isWarmedAddress(address)) return frame.fork.warmStorageReadGas
  frame.journal.addWarmedAddress(address)
  return frame.fork.coldAccountAccessGas
}

/** Subtracts `cost`, zeroing `gasLeft` when it does not fit (classic `useGas`). */
function charge(frame: BinaryFrame, cost: number, opPc: number): number {
  if (frame.gasLeft < cost) {
    frame.gasLeft = 0
    return HALT_OUT_OF_GAS
  }
  frame.gasLeft -= cost
  frame.pc = opPc + 1
  return HALT_NONE
}

function push(frame: BinaryFrame, value: bigint): void {
  const stack = frame.stack
  stack._store[stack._len++] = value
}

/**
 * Synchronous fast path for leaf state opcodes when the state manager returns resident hits.
 */
export function trySyncLeaf(
  frame: BinaryFrame,
  op: number,
  opPc: number,
  base: number,
  sp: number,
  pc: number,
  gasLeft: number,
): SyncLeafResult {
  frame.gasLeft = gasLeft
  const stack = frame.stack
  stack._len = sp
  const stateManager = frame.evm.stateManager
  const fork = frame.fork

  switch (op) {
    case 0x31: {
      if (sp < 1) return { halt: HALT_STACK_UNDERFLOW, sp, pc: opPc + 1, gasLeft }
      addressFromStackWord(frame, stack._store[sp - 1]!)
      const isSelf = equalsBytes(frame.addressScratch, frame.addressBytes)
      if (isSelf) {
        const halt = charge(frame, base + accountAccessGas(frame, frame.addressScratch), opPc)
        if (halt !== HALT_NONE) {
          return { halt, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
        }
        stack._len = sp - 1
        push(frame, frame.env.contract.balance)
        return { halt: HALT_NONE, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
      }
      const accountView = stateManager.getBinaryAccountSync?.(
        frame.addressScratch,
        frame.accountScratch,
        0,
      )
      if (accountView === undefined) return pending(sp, opPc, gasLeft)
      const halt = charge(frame, base + accountAccessGas(frame, frame.addressScratch), opPc)
      if (halt !== HALT_NONE) {
        return { halt, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
      }
      stack._len = sp - 1
      push(frame, accountView === null ? 0n : getBinaryAccountBalance(accountView))
      return { halt: HALT_NONE, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
    }
    case 0x3b: {
      if (sp < 1) return { halt: HALT_STACK_UNDERFLOW, sp, pc: opPc + 1, gasLeft }
      addressFromStackWord(frame, stack._store[sp - 1])
      const accountView = stateManager.getBinaryAccountSync?.(
        frame.addressScratch,
        frame.accountScratch,
        0,
      )
      if (accountView === undefined) return pending(sp, opPc, gasLeft)
      let codeLen = 0n
      if (accountView !== null && !isBinaryAccountEmpty(accountView)) {
        const code = stateManager.getCodeSync?.(frame.addressScratch)
        if (code === undefined) return pending(sp, opPc, gasLeft)
        codeLen = BigInt(code.length)
      }
      const halt = charge(frame, base + accountAccessGas(frame, frame.addressScratch), opPc)
      if (halt !== HALT_NONE) {
        return { halt, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
      }
      stack._len = sp - 1
      push(frame, codeLen)
      return { halt: HALT_NONE, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
    }
    case 0x3f: {
      if (sp < 1) return { halt: HALT_STACK_UNDERFLOW, sp, pc: opPc + 1, gasLeft }
      addressFromStackWord(frame, stack._store[sp - 1])
      const accountView = stateManager.getBinaryAccountSync?.(
        frame.addressScratch,
        frame.accountScratch,
        0,
      )
      if (accountView === undefined) return pending(sp, opPc, gasLeft)
      const halt = charge(frame, base + accountAccessGas(frame, frame.addressScratch), opPc)
      if (halt !== HALT_NONE) {
        return { halt, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
      }
      stack._len = sp - 1
      if (accountView === null || isBinaryAccountEmpty(accountView)) {
        push(frame, 0n)
      } else {
        push(frame, bytesToBigInt(getBinaryAccountCodeHash(accountView)))
      }
      return { halt: HALT_NONE, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
    }
    case 0x3c: {
      if (sp < 4) return { halt: HALT_STACK_UNDERFLOW, sp, pc: opPc + 1, gasLeft }
      const items = stack._store
      addressFromStackWord(frame, items[sp - 1]!)
      const memOffset = items[sp - 2]!
      const codeOffset = items[sp - 3]!
      const length = items[sp - 4]!
      let cost = base + memoryExpansionGas(frame.mem, memOffset, length, fork)
      cost += accountAccessGas(frame, frame.addressScratch)
      if (length !== 0n) {
        const code = stateManager.getCodeSync?.(frame.addressScratch)
        if (code === undefined) return pending(sp, opPc, gasLeft)
        cost += wordGas(length, fork.copyGas)
        const halt = charge(frame, cost, opPc)
        if (halt !== HALT_NONE) {
          return { halt, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
        }
        stack._len = sp - 4
        const src = codeOffset > BigInt(code.length) ? code.length : Number(codeOffset)
        frame.mem.writeSlice(Number(memOffset), code, src, Number(length))
        return { halt: HALT_NONE, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
      }
      const halt = charge(frame, cost, opPc)
      if (halt !== HALT_NONE) {
        return { halt, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
      }
      stack._len = sp - 4
      return { halt: HALT_NONE, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
    }
    case 0x54: {
      if (sp < 1) return { halt: HALT_STACK_UNDERFLOW, sp, pc: opPc + 1, gasLeft }
      slotFromStackWord(frame, stack._store[sp - 1]!)
      const stored = stateManager.getStorageSync?.(frame.addressBytes, frame.slotScratch)
      if (stored === undefined) return pending(sp, opPc, gasLeft)
      let cost = base
      if (fork.hasEip2929) {
        if (frame.journal.isWarmedStorage(frame.addressBytes, frame.slotScratch)) {
          cost += fork.warmStorageReadGas
        } else {
          frame.journal.addWarmedStorage(frame.addressBytes, frame.slotScratch)
          cost += fork.coldSloadGas
        }
      }
      const halt = charge(frame, cost, opPc)
      if (halt !== HALT_NONE) {
        return { halt, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
      }
      stack._len = sp - 1
      push(frame, stored.length > 0 ? bytesToBigInt(stored) : 0n)
      return { halt: HALT_NONE, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
    }
    case 0x55: {
      if (!fork.isIstanbul) return pending(sp, opPc, gasLeft)
      if (frame.env.isStatic) return { halt: HALT_STATIC_STATE_CHANGE, sp, pc: opPc + 1, gasLeft }
      if (sp < 2) return { halt: HALT_STACK_UNDERFLOW, sp, pc: opPc + 1, gasLeft }
      slotFromStackWord(frame, stack._store[sp - 1]!)
      const word = stack._store[sp - 2]!
      const valueBytes = word === 0n ? EMPTY : bigIntToBytes(word)
      const currentRaw = stateManager.getStorageSync?.(frame.addressBytes, frame.slotScratch)
      if (currentRaw === undefined) return pending(sp, opPc, gasLeft)
      const originalRaw = stateManager.getOriginalStorageSync?.(
        frame.addressBytes,
        frame.slotScratch,
      )
      if (originalRaw === undefined) return pending(sp, opPc, gasLeft)
      if (stateManager.putStorageSync === undefined) return pending(sp, opPc, gasLeft)
      const current = setLengthLeftStorage(currentRaw)
      const original = setLengthLeftStorage(originalRaw)
      const newValue = setLengthLeftStorage(valueBytes)
      const dynamic = sstoreGas2200(frame, current, original, newValue, frame.slotScratch)
      if (dynamic < 0) return { halt: -dynamic, sp, pc: opPc + 1, gasLeft: frame.gasLeft }
      let cost = base + dynamic
      if (
        fork.hasEip2929 &&
        !frame.journal.isWarmedStorage(frame.addressBytes, frame.slotScratch)
      ) {
        frame.journal.addWarmedStorage(frame.addressBytes, frame.slotScratch)
        cost += fork.coldSloadGas
      }
      const halt = charge(frame, cost, opPc)
      if (halt !== HALT_NONE) {
        return { halt, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
      }
      const stored = stateManager.putStorageSync(frame.addressBytes, frame.slotScratch, valueBytes)
      if (!stored) {
        throw EthereumJSErrorWithoutCode('putStorage() called on non-existing account')
      }
      stack._len = sp - 2
      return { halt: HALT_NONE, sp: stack._len, pc: frame.pc, gasLeft: frame.gasLeft }
    }
    default:
      return pending(sp, opPc, gasLeft)
  }
}

/**
 * Dynamic gas, charge, `pc` advance and body for hot leaf state opcodes (`BALANCE`,
 * `EXTCODE*`, `SLOAD`, Istanbul+ `SSTORE`).
 *
 * Consensus-heavy frame/lifecycle opcodes (`BLOCKHASH`, `CREATE`, `CREATE2`,
 * `SELFDESTRUCT`, `CALL`, `CALLCODE`, `DELEGATECALL`, `STATICCALL`, and pre-Istanbul
 * `SSTORE`) delegate directly to canonical `Interpreter.runStep`, sharing the unified
 * `Stack`, `Memory`, `Journal`, and `RunResult` with zero buffer allocation; nested
 * `CALL`/`CREATE` child frames re-enter `BinaryInterpreter` automatically via `evm.runCall`.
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
    case 0x54:
      return sload(frame, opPc, base)
    case 0x55:
      return frame.fork.isIstanbul ? sstore(frame, opPc, base) : frame.delegateClassicStep(op, opPc)
    case 0x40:
    case 0xf0:
    case 0xf1:
    case 0xf2:
    case 0xf4:
    case 0xf5:
    case 0xfa:
    case 0xff:
      return frame.delegateClassicStep(op, opPc)
    default:
      throw EthereumJSErrorWithoutCode(
        `BinaryInterpreter: opcode 0x${op.toString(16)} is not async`,
      )
  }
}

async function accountRead(frame: BinaryFrame, op: number, opPc: number, base: number) {
  const stack = frame.stack
  if (stack._len < 1) return HALT_STACK_UNDERFLOW
  const address = createAddressFromStackBigInt(stack._store[stack._len - 1])
  const halt = charge(frame, base + accountAccessGas(frame, address.bytes), opPc)
  if (halt !== HALT_NONE) return halt
  stack._len--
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
  const items = stack._store
  const sp = stack._len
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
  stack._len = sp - 4
  if (length !== 0n) {
    const code = await frame.evm.stateManager.getCode(address)
    const src = codeOffset > BigInt(code.length) ? code.length : Number(codeOffset)
    frame.mem.writeSlice(Number(memOffset), code, src, Number(length))
  }
  return HALT_NONE
}

async function sload(frame: BinaryFrame, opPc: number, base: number) {
  const stack = frame.stack
  if (stack._len < 1) return HALT_STACK_UNDERFLOW
  const key = storageKey(stack._store[stack._len - 1])
  let cost = base
  if (frame.fork.hasEip2929) {
    if (frame.journal.isWarmedStorage(frame.addressBytes, key)) {
      cost += frame.fork.warmStorageReadGas
    } else {
      frame.journal.addWarmedStorage(frame.addressBytes, key)
      cost += frame.fork.coldSloadGas
    }
  }
  const halt = charge(frame, cost, opPc)
  if (halt !== HALT_NONE) return halt
  stack._len--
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
  if (!frame.fork.hasEip2929) return defaultCost
  if (!frame.journal.isWarmedStorage(frame.addressBytes, key)) return defaultCost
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
    if (original.length === 0) {
      frame.gasRefund += adjustSstoreGas2929(frame, key, fork.sstoreInitRefundEIP2200, 'initRefund')
    } else {
      frame.gasRefund += adjustSstoreGas2929(
        frame,
        key,
        fork.sstoreCleanRefundEIP2200,
        'cleanRefund',
      )
    }
  }
  return fork.sstoreDirtyGasEIP2200
}

async function sstore(frame: BinaryFrame, opPc: number, base: number) {
  if (frame.env.isStatic) return HALT_STATIC_STATE_CHANGE
  const stack = frame.stack
  const sp = stack._len
  if (sp < 2) return HALT_STACK_UNDERFLOW
  const key = storageKey(stack._store[sp - 1])
  const word = stack._store[sp - 2]
  const value = word === 0n ? EMPTY : bigIntToBytes(word)
  const stateManager = frame.evm.stateManager
  const address = frame.env.address
  const current = setLengthLeftStorage(await stateManager.getStorage(address, key))
  const original = setLengthLeftStorage(await stateManager.originalStorageCache.get(address, key))
  const newValue = setLengthLeftStorage(value)
  const fork = frame.fork
  const dynamic = sstoreGas2200(frame, current, original, newValue, key)
  if (dynamic < 0) return -dynamic
  let cost = base + dynamic
  if (fork.hasEip2929 && !frame.journal.isWarmedStorage(frame.addressBytes, key)) {
    frame.journal.addWarmedStorage(frame.addressBytes, key)
    cost += fork.coldSloadGas
  }
  const halt = charge(frame, cost, opPc)
  if (halt !== HALT_NONE) return halt
  stack._len = sp - 2
  await stateManager.putStorage(address, key, value)
  const account = await stateManager.getAccount(address)
  if (!account) {
    throw EthereumJSErrorWithoutCode('could not read account while persisting memory')
  }
  frame.env.contract = account
  return HALT_NONE
}
