import {
  EthereumJSErrorWithoutCode,
  bigIntToBytes,
  bytesToBigInt,
  bytesToHex,
  equalsBytes,
  getBinaryAccountBalance,
  getBinaryAccountCodeHash,
  isBinaryAccountEmpty,
  writeBigIntToBytes32,
} from '@ethereumjs/util'

import { createAddressFromStackBigInt } from '../opcodes/util.ts'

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
import type { Env } from '../interpreter.ts'
import type { Journal } from '../journal.ts'
import type { Memory } from '../memory.ts'
import type { Stack } from '../stack.ts'

/** Minimal frame view shared between `BinaryInterpreter` and leaf state opcode helpers. */
export interface BinaryFrame {
  readonly evm: EVM
  readonly common: Common
  readonly fork: EVMForkContext
  readonly env: Env
  readonly stack: Stack
  readonly mem: Memory
  readonly journal: Journal
  readonly addressBytes: Uint8Array
  readonly addressHex: string
  readonly addressScratch: Uint8Array
  readonly slotScratch: Uint8Array
  readonly wordScratch: Uint8Array
  readonly accountScratch: Uint8Array
  gasLeft: number
  gasRefund: number
  stateGasSpilled: bigint
  pc: number
  returnBytes: Uint8Array
  delegateClassicStep(op: number, opPc: number): Promise<number>
}

/** Loop exit when a leaf state opcode must use {@link runAsyncOpcode}. */
export const PENDING_ASYNC = -1

const EMPTY = new Uint8Array(0)

function addressFromStackWord(frame: BinaryFrame, word: bigint): void {
  writeBigIntToBytes32(word, frame.wordScratch, 0)
  frame.addressScratch.set(frame.wordScratch.subarray(12, 32))
}

function slotFromStackWord(frame: BinaryFrame, word: bigint): void {
  writeBigIntToBytes32(word, frame.slotScratch, 0)
}

/** Charge `cost`, advance `frame.pc` past `opPc`, or halt on OOG. */
function charge(frame: BinaryFrame, cost: number, opPc: number): number {
  const next = frame.gasLeft - cost
  if (next < 0) {
    frame.gasLeft = 0
    return HALT_OUT_OF_GAS
  }
  frame.gasLeft = next
  frame.pc = opPc + 1
  return HALT_NONE
}

function extcodeReadingSurcharge(fork: EVMForkContext): number {
  return fork.hasEip8038 ? fork.warmStorageReadGas : 0
}

function recordBalAddress(frame: BinaryFrame, addressBytes: Uint8Array): void {
  if (frame.fork.hasEip7928) {
    frame.evm.blockLevelAccessList?.addAddress(bytesToHex(addressBytes))
  }
}

function recordBalStorageRead(frame: BinaryFrame): void {
  if (frame.fork.hasEip7928) {
    frame.evm.blockLevelAccessList?.addStorageRead(
      bytesToHex(frame.addressBytes),
      frame.slotScratch,
    )
  }
}

function recordBalStorageWrite(
  frame: BinaryFrame,
  valueBytes: Uint8Array,
  originalRaw: Uint8Array,
): void {
  if (!frame.fork.hasEip7928) return
  const list = frame.evm.blockLevelAccessList
  if (list === undefined) return
  list.addStorageWrite(
    bytesToHex(frame.addressBytes),
    frame.slotScratch,
    valueBytes,
    list.blockAccessIndex,
    originalRaw,
  )
}

/** EIP-8038 access gate; returns access fee or a halt code (gas unchanged on gate failure). */
function sstoreAccessGate8038(frame: BinaryFrame, slotWord: bigint, isWarm: boolean): number {
  const fork = frame.fork
  const accessFee = isWarm ? fork.warmStorageReadGas : fork.coldSloadGas
  const gate = Math.max(accessFee, fork.sstoreReentryGasEIP2200 + 1)
  if (frame.gasLeft < gate) return -HALT_OUT_OF_GAS
  if (fork.hasEip2929 && !isWarm) {
    frame.journal.addWarmedStorageWord(frame.addressHex, slotWord)
  }
  return accessFee
}

/**
 * EIP-8038 write fee and refunds after the access gate passed.
 * Returns write gas to add, or `-halt` for refund exhaustion.
 */
function sstoreWriteFee8038(
  frame: BinaryFrame,
  current: bigint,
  original: bigint,
  value: bigint,
): number {
  const fork = frame.fork
  let writeFee = 0
  if (original === current && current !== value) {
    writeFee += fork.storageWriteGas
  }
  if (current !== value) {
    if (original !== 0n && current !== 0n && value === 0n) {
      frame.gasRefund += fork.refundStorageClearGas
    }
    if (original !== 0n && current === 0n && value !== 0n) {
      frame.gasRefund -= fork.refundStorageClearGas
      if (frame.gasRefund < 0) {
        frame.gasRefund = 0
        return -HALT_REFUND_EXHAUSTED
      }
    }
    if (value === original && current !== value) {
      frame.gasRefund += fork.storageWriteGas
    }
  }
  return writeFee
}

function applySstoreStateGas8037(
  frame: BinaryFrame,
  original: bigint,
  current: bigint,
  value: bigint,
): number {
  if (!frame.fork.hasEip8037 || original !== 0n) return HALT_NONE
  const amount =
    BigInt(frame.fork.stateBytesPerStorageSet) *
    frame.evm.stateGasAccountant.costPerStateByte(frame.env.block.header.gasLimit)
  if (amount === 0n) return HALT_NONE
  const addrKey = bytesToHex(frame.addressBytes)
  const evm = frame.evm
  if (current === 0n && value !== 0n) {
    let remaining = amount
    if (evm.stateGasReservoir > 0n) {
      const fromReservoir = remaining < evm.stateGasReservoir ? remaining : evm.stateGasReservoir
      evm.stateGasReservoir -= fromReservoir
      remaining -= fromReservoir
    }
    if (remaining > 0n) {
      if (BigInt(frame.gasLeft) < remaining) {
        frame.gasLeft = 0
        return HALT_OUT_OF_GAS
      }
      frame.gasLeft -= Number(remaining)
      frame.stateGasSpilled += remaining
    }
    evm.executionStateGasUsed += amount
    const prior = evm.createdAccountStateGas.get(addrKey) ?? 0n
    evm.createdAccountStateGas.set(addrKey, prior + amount)
  } else if (current !== 0n && value === 0n) {
    const fromGasLeft = amount < frame.stateGasSpilled ? amount : frame.stateGasSpilled
    frame.gasLeft += Number(fromGasLeft)
    frame.stateGasSpilled -= fromGasLeft
    evm.stateGasReservoir += amount - fromGasLeft
    evm.executionStateGasUsed -= amount
    const prior = evm.createdAccountStateGas.get(addrKey) ?? 0n
    const next = prior > amount ? prior - amount : 0n
    evm.createdAccountStateGas.set(addrKey, next)
  }
  return HALT_NONE
}

/** EIP-2929 account access cost for `BALANCE` / `EXTCODE*` (cold warms the address). */
function accountAccessGas(frame: BinaryFrame, addressBytes: Uint8Array): number {
  const fork = frame.fork
  if (!fork.hasEip2929) return 0
  if (frame.journal.isWarmedAddress(addressBytes)) return fork.warmStorageReadGas
  frame.journal.addWarmedAddress(addressBytes)
  return fork.coldAccountAccessGas
}

function push(frame: BinaryFrame, value: bigint): void {
  const stack = frame.stack
  stack._store[stack._len++] = value
}

/**
 * Synchronous fast path for leaf state opcodes when the state manager returns resident hits.
 *
 * Returns `HALT_NONE` on completion (updating `frame.stack._len`, `frame.pc`, `frame.gasLeft`),
 * `PENDING_ASYNC` with zero side effects when async fallback is required, or an error halt code.
 */
export function trySyncLeaf(
  frame: BinaryFrame,
  op: number,
  opPc: number,
  base: number,
  sp: number,
  gasLeft: number,
): number {
  frame.gasLeft = gasLeft
  const stack = frame.stack
  stack._len = sp
  const stateManager = frame.evm.stateManager
  const fork = frame.fork

  switch (op) {
    case 0x31: {
      if (sp < 1) return HALT_STACK_UNDERFLOW
      addressFromStackWord(frame, stack._store[sp - 1]!)
      if (equalsBytes(frame.addressScratch, frame.addressBytes)) {
        const halt = charge(frame, base + accountAccessGas(frame, frame.addressScratch), opPc)
        if (halt !== HALT_NONE) return halt
        recordBalAddress(frame, frame.addressScratch)
        stack._len = sp - 1
        push(frame, frame.env.contract.balance)
        return HALT_NONE
      }
      const accountView = stateManager.getBinaryAccountSync?.(
        frame.addressScratch,
        frame.accountScratch,
        0,
      )
      if (accountView === undefined) return PENDING_ASYNC
      const halt = charge(frame, base + accountAccessGas(frame, frame.addressScratch), opPc)
      if (halt !== HALT_NONE) return halt
      recordBalAddress(frame, frame.addressScratch)
      stack._len = sp - 1
      push(frame, accountView === null ? 0n : getBinaryAccountBalance(accountView))
      return HALT_NONE
    }
    case 0x3b: {
      if (sp < 1) return HALT_STACK_UNDERFLOW
      addressFromStackWord(frame, stack._store[sp - 1]!)
      let codeLen = 0n
      const code = stateManager.getCodeSync?.(frame.addressScratch)
      if (code !== undefined) {
        codeLen = BigInt(code.length)
      } else {
        const accountView = stateManager.getBinaryAccountSync?.(
          frame.addressScratch,
          frame.accountScratch,
          0,
        )
        if (accountView !== null) return PENDING_ASYNC
      }
      const halt = charge(
        frame,
        base + accountAccessGas(frame, frame.addressScratch) + extcodeReadingSurcharge(fork),
        opPc,
      )
      if (halt !== HALT_NONE) return halt
      recordBalAddress(frame, frame.addressScratch)
      stack._len = sp - 1
      push(frame, codeLen)
      return HALT_NONE
    }
    case 0x3f: {
      if (sp < 1) return HALT_STACK_UNDERFLOW
      addressFromStackWord(frame, stack._store[sp - 1]!)
      const accountView = stateManager.getBinaryAccountSync?.(
        frame.addressScratch,
        frame.accountScratch,
        0,
      )
      if (accountView === undefined) return PENDING_ASYNC
      const halt = charge(frame, base + accountAccessGas(frame, frame.addressScratch), opPc)
      if (halt !== HALT_NONE) return halt
      recordBalAddress(frame, frame.addressScratch)
      stack._len = sp - 1
      if (accountView === null || isBinaryAccountEmpty(accountView)) {
        push(frame, 0n)
      } else {
        push(frame, bytesToBigInt(getBinaryAccountCodeHash(accountView)))
      }
      return HALT_NONE
    }
    case 0x3c: {
      if (sp < 4) return HALT_STACK_UNDERFLOW
      const items = stack._store
      addressFromStackWord(frame, items[sp - 1]!)
      const memOffset = items[sp - 2]!
      const codeOffset = items[sp - 3]!
      const length = items[sp - 4]!
      if (length !== 0n) {
        // Probe code BEFORE mutating memory wordCount or journal warmth!
        let code = stateManager.getCodeSync?.(frame.addressScratch)
        if (code === undefined) {
          const accountView = stateManager.getBinaryAccountSync?.(
            frame.addressScratch,
            frame.accountScratch,
            0,
          )
          if (accountView !== null) return PENDING_ASYNC
          code = EMPTY
        }
        let cost = base + memoryExpansionGas(frame.mem, memOffset, length, fork)
        cost += accountAccessGas(frame, frame.addressScratch)
        cost += extcodeReadingSurcharge(fork)
        cost += wordGas(length, fork.copyGas)
        const halt = charge(frame, cost, opPc)
        if (halt !== HALT_NONE) return halt
        recordBalAddress(frame, frame.addressScratch)
        stack._len = sp - 4
        const src = codeOffset > BigInt(code.length) ? code.length : Number(codeOffset)
        frame.mem.writeSlice(Number(memOffset), code, src, Number(length))
        return HALT_NONE
      }
      const cost =
        base + accountAccessGas(frame, frame.addressScratch) + extcodeReadingSurcharge(fork)
      const halt = charge(frame, cost, opPc)
      if (halt !== HALT_NONE) return halt
      recordBalAddress(frame, frame.addressScratch)
      stack._len = sp - 4
      return HALT_NONE
    }
    case 0x54: {
      if (sp < 1) return HALT_STACK_UNDERFLOW
      const slotWord = stack._store[sp - 1]!
      slotFromStackWord(frame, slotWord)
      const stored = stateManager.getStorageSync?.(frame.addressBytes, frame.slotScratch)
      if (stored === undefined) return PENDING_ASYNC
      let cost = base
      if (fork.hasEip2929) {
        if (frame.journal.isWarmedStorageWord(frame.addressHex, slotWord)) {
          cost += fork.warmStorageReadGas
        } else {
          frame.journal.addWarmedStorageWord(frame.addressHex, slotWord)
          cost += fork.coldSloadGas
        }
      }
      const halt = charge(frame, cost, opPc)
      if (halt !== HALT_NONE) return halt
      recordBalStorageRead(frame)
      stack._len = sp - 1
      push(frame, stored.length > 0 ? bytesToBigInt(stored) : 0n)
      return HALT_NONE
    }
    case 0x55: {
      if (!fork.isIstanbul) return PENDING_ASYNC
      if (frame.env.isStatic) return HALT_STATIC_STATE_CHANGE
      if (sp < 2) return HALT_STACK_UNDERFLOW
      if (stateManager.putStorageSync === undefined) return PENDING_ASYNC
      const slotWord = stack._store[sp - 1]!
      const word = stack._store[sp - 2]!
      slotFromStackWord(frame, slotWord)
      const currentRaw = stateManager.getStorageSync?.(frame.addressBytes, frame.slotScratch)
      if (currentRaw === undefined) return PENDING_ASYNC
      const originalRaw = stateManager.getOriginalStorageSync?.(
        frame.addressBytes,
        frame.slotScratch,
      )
      if (originalRaw === undefined) return PENDING_ASYNC
      const currentVal = currentRaw.length > 0 ? bytesToBigInt(currentRaw) : 0n
      const originalVal = originalRaw.length > 0 ? bytesToBigInt(originalRaw) : 0n
      const isWarm = fork.hasEip2929
        ? frame.journal.isWarmedStorageWord(frame.addressHex, slotWord)
        : false

      let cost: number
      if (fork.hasEip8038) {
        const accessFee = sstoreAccessGate8038(frame, slotWord, isWarm)
        if (accessFee < 0) return -accessFee
        const writeFee = sstoreWriteFee8038(frame, currentVal, originalVal, word)
        if (writeFee < 0) return -writeFee
        cost = base + accessFee + writeFee
      } else {
        const dynamic = sstoreGas2200Words(frame, currentVal, originalVal, word, isWarm)
        if (dynamic < 0) return -dynamic
        cost = base + dynamic
        if (fork.hasEip2929 && !isWarm) {
          frame.journal.addWarmedStorageWord(frame.addressHex, slotWord)
          cost += fork.coldSloadGas
        }
      }

      if (fork.hasEip7928) recordBalStorageRead(frame)

      const halt = charge(frame, cost, opPc)
      if (halt !== HALT_NONE) return halt
      stack._len = sp - 2
      const valueBytes = word === 0n ? EMPTY : bigIntToBytes(word)
      const stored = stateManager.putStorageSync(frame.addressBytes, frame.slotScratch, valueBytes)
      if (!stored) {
        throw EthereumJSErrorWithoutCode('putStorage() called on non-existing account')
      }
      recordBalStorageWrite(frame, valueBytes, originalRaw)
      const stateGasHalt = applySstoreStateGas8037(frame, originalVal, currentVal, word)
      if (stateGasHalt !== HALT_NONE) return stateGasHalt
      return HALT_NONE
    }
    default:
      return PENDING_ASYNC
  }
}

/**
 * Dynamic gas, charge, `pc` advance and body for hot leaf state opcodes (`BALANCE`,
 * `EXTCODE*`, `SLOAD`, Istanbul+ `SSTORE`).
 *
 * Cold/consensus-heavy opcodes (`BLOCKHASH`, `CREATE`, `CREATE2`, `SELFDESTRUCT`,
 * `CALL`/`CALLCODE`/`DELEGATECALL`/`STATICCALL`, and pre-Istanbul `SSTORE`) delegate directly
 * to canonical `Interpreter.runStep` sharing the unified `Stack`/`Memory`/`Journal`/`RunResult`.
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
  let accessCost = base + accountAccessGas(frame, address.bytes)
  if (op === 0x3b) accessCost += extcodeReadingSurcharge(frame.fork)
  const halt = charge(frame, accessCost, opPc)
  if (halt !== HALT_NONE) return halt
  recordBalAddress(frame, address.bytes)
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
  cost += extcodeReadingSurcharge(frame.fork)
  if (length !== 0n) cost += wordGas(length, frame.fork.copyGas)
  const halt = charge(frame, cost, opPc)
  if (halt !== HALT_NONE) return halt
  recordBalAddress(frame, address.bytes)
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
  const slotWord = stack._store[stack._len - 1]!
  slotFromStackWord(frame, slotWord)
  const key = frame.slotScratch
  let cost = base
  if (frame.fork.hasEip2929) {
    if (frame.journal.isWarmedStorageWord(frame.addressHex, slotWord)) {
      cost += frame.fork.warmStorageReadGas
    } else {
      frame.journal.addWarmedStorageWord(frame.addressHex, slotWord)
      cost += frame.fork.coldSloadGas
    }
  }
  const halt = charge(frame, cost, opPc)
  if (halt !== HALT_NONE) return halt
  recordBalStorageRead(frame)
  stack._len--
  const value = await frame.evm.stateManager.getStorage(frame.env.address, key)
  push(frame, value.length > 0 ? bytesToBigInt(value) : 0n)
  return HALT_NONE
}

/** EIP-2929 discount on the EIP-2200 noop and reset refunds when the slot is already warm. */
function adjustSstoreGas2929(
  frame: BinaryFrame,
  isWarm: boolean,
  defaultCost: number,
  kind: 'noop' | 'initRefund' | 'cleanRefund',
): number {
  if (!isWarm) return defaultCost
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
 * EIP-2200 net metering (Istanbul and later) operating directly on 256-bit `bigint` words
 * (zero 32-byte buffer padding or `equalsBytes` allocations).
 * Returns the cost, or `-halt` for the stipend sentry (`OUT_OF_GAS`, gas unchanged) and
 * refund underflow (`REFUND_EXHAUSTED`).
 */
function sstoreGas2200Words(
  frame: BinaryFrame,
  current: bigint,
  original: bigint,
  value: bigint,
  isWarm: boolean,
): number {
  const fork = frame.fork
  if (frame.gasLeft <= fork.sstoreReentryGasEIP2200) return -HALT_OUT_OF_GAS
  if (current === value) {
    return adjustSstoreGas2929(frame, isWarm, fork.sstoreNoopGasEIP2200, 'noop')
  }
  if (original === current) {
    if (original === 0n) return fork.sstoreInitGasEIP2200
    if (value === 0n) frame.gasRefund += fork.sstoreClearRefundEIP2200
    return fork.sstoreCleanGasEIP2200
  }
  if (original !== 0n) {
    if (current === 0n) {
      frame.gasRefund -= fork.sstoreClearRefundEIP2200
      if (frame.gasRefund < 0) {
        frame.gasRefund = 0
        return -HALT_REFUND_EXHAUSTED
      }
    } else if (value === 0n) {
      frame.gasRefund += fork.sstoreClearRefundEIP2200
    }
  }
  if (original === value) {
    if (original === 0n) {
      frame.gasRefund += adjustSstoreGas2929(
        frame,
        isWarm,
        fork.sstoreInitRefundEIP2200,
        'initRefund',
      )
    } else {
      frame.gasRefund += adjustSstoreGas2929(
        frame,
        isWarm,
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
  const slotWord = stack._store[sp - 1]!
  const word = stack._store[sp - 2]!
  slotFromStackWord(frame, slotWord)
  const key = frame.slotScratch
  const value = word === 0n ? EMPTY : bigIntToBytes(word)
  const stateManager = frame.evm.stateManager
  const address = frame.env.address
  const currentRaw = await stateManager.getStorage(address, key)
  const originalRaw = await stateManager.originalStorageCache.get(address, key)
  const currentVal = currentRaw.length > 0 ? bytesToBigInt(currentRaw) : 0n
  const originalVal = originalRaw.length > 0 ? bytesToBigInt(originalRaw) : 0n
  const fork = frame.fork
  const isWarm = fork.hasEip2929
    ? frame.journal.isWarmedStorageWord(frame.addressHex, slotWord)
    : false

  let cost: number
  if (fork.hasEip8038) {
    const accessFee = sstoreAccessGate8038(frame, slotWord, isWarm)
    if (accessFee < 0) return -accessFee
    const writeFee = sstoreWriteFee8038(frame, currentVal, originalVal, word)
    if (writeFee < 0) return -writeFee
    cost = base + accessFee + writeFee
  } else {
    const dynamic = sstoreGas2200Words(frame, currentVal, originalVal, word, isWarm)
    if (dynamic < 0) return -dynamic
    cost = base + dynamic
    if (fork.hasEip2929 && !isWarm) {
      frame.journal.addWarmedStorageWord(frame.addressHex, slotWord)
      cost += fork.coldSloadGas
    }
  }

  if (fork.hasEip7928) recordBalStorageRead(frame)

  const halt = charge(frame, cost, opPc)
  if (halt !== HALT_NONE) return halt
  stack._len = sp - 2
  await stateManager.putStorage(address, key, value)
  recordBalStorageWrite(frame, value, originalRaw)
  const stateGasHalt = applySstoreStateGas8037(frame, originalVal, currentVal, word)
  if (stateGasHalt !== HALT_NONE) return stateGasHalt
  const account = await stateManager.getAccount(address)
  if (!account) {
    throw EthereumJSErrorWithoutCode('could not read account while persisting memory')
  }
  frame.env.contract = account
  return HALT_NONE
}
