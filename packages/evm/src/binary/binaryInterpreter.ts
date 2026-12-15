import { ConsensusAlgorithm } from '@ethereumjs/common'
import {
  EthereumJSErrorWithoutCode,
  bigIntBitLength,
  bigIntToBytes,
  bytesToBigInt,
  bytesToHex,
  bytesToUnprefixedHex,
  setLengthRight,
  writeBigIntToBytes32,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

import { getBytecodeAnalysis } from '../bytecodeAnalysis.ts'
import {
  decodeEIP8024PairImmediate,
  decodeEIP8024SingleImmediate,
  isEIP8024PairImmediateValid,
  isEIP8024SingleImmediateValid,
} from '../eip8024.ts'
import { EVMError, EVMErrorTypeString } from '../errors.ts'
import { Interpreter } from '../interpreter.ts'
import { Memory } from '../memory.ts'
import { exponentiation } from '../opcodes/util.ts'
import { acquireStack, releaseStack } from '../stack.ts'

import { PENDING_ASYNC, runAsyncOpcode, trySyncLeaf } from './binaryCalls.ts'
import {
  HALT_DELEGATED_ERROR,
  HALT_INVALID_JUMP,
  HALT_INVALID_OPCODE,
  HALT_NONE,
  HALT_OUT_OF_GAS,
  HALT_REVERT,
  HALT_STACK_OVERFLOW,
  HALT_STACK_UNDERFLOW,
  HALT_STATIC_STATE_CHANGE,
  HALT_STOP,
  haltErrorMessage,
  syncDynamicGas,
} from './binaryDynamicGas.ts'

import type { Common } from '@ethereumjs/common'
import type { BytecodeAnalysis } from '../bytecodeAnalysis.ts'
import type { EVM } from '../evm.ts'
import type { EVMForkContext } from '../evmFeatureFlags.ts'
import type {
  Env,
  InterpreterOpts,
  InterpreterResult,
  RunResult,
  RunState,
} from '../interpreter.ts'
import type { Journal } from '../journal.ts'
import type { Message } from '../message.ts'
import type { Stack } from '../stack.ts'
import type { Log } from '../types.ts'
import type { BinaryFrame } from './binaryCalls.ts'

const MAX_256 = (1n << 256n) - 1n
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
const STACK_MAX = 1024
const EMPTY = new Uint8Array(0)

/** Gas-phase class per opcode: plain base fee, synchronous dynamic gas, memory word, async, sync state. */
const OP_STATIC = 0
const OP_DYNAMIC = 1
const OP_MEMORY = 2
const OP_ASYNC = 3
const OP_STATE = 4

const OP_CLASS = new Uint8Array(256)
for (const op of [0x0a, 0x20, 0x37, 0x39, 0x3e, 0x5e, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xf3, 0xfd]) {
  OP_CLASS[op] = OP_DYNAMIC
}
for (const op of [0x51, 0x52, 0x53]) {
  OP_CLASS[op] = OP_MEMORY
}
for (const op of [0x31, 0x3b, 0x3c, 0x3f, 0x54, 0x55]) {
  OP_CLASS[op] = OP_STATE
}
for (const op of [0x40, 0xf0, 0xf1, 0xf2, 0xf4, 0xf5, 0xfa, 0xff]) {
  OP_CLASS[op] = OP_ASYNC
}

/**
 * Synchronous binary interpreter for one frame (Frontier through Hegota).
 *
 * Internal to `@ethereumjs/evm`: reached through `createEVM({ binary: true })`.
 */
export class BinaryInterpreter implements BinaryFrame {
  readonly evm: EVM
  readonly common: Common
  readonly fork: EVMForkContext
  readonly env: Env
  readonly result: RunResult
  readonly stack: Stack
  readonly mem: Memory
  readonly journal: Journal
  readonly addressBytes: Uint8Array
  gasLeft: number
  gasRefund: number
  stateGasSpilled = 0n
  pc = 0
  returnBytes: Uint8Array = EMPTY

  private code: Uint8Array = EMPTY
  private analysis: BytecodeAnalysis | undefined
  private lastOp = 0xfe
  private haltPc = 0
  private delegatedException: EVMError | undefined
  private classicDelegate: Interpreter | undefined

  private _addressWord: bigint | undefined
  private _addressHex: string | undefined
  private _coinbase: bigint | undefined
  private _prevRandao: bigint | undefined
  private _baseFee: bigint | undefined
  private _blobBaseFee: bigint | undefined

  readonly addressScratch = new Uint8Array(20)
  readonly slotScratch = new Uint8Array(32)
  readonly wordScratch = new Uint8Array(32)
  readonly accountScratch = new Uint8Array(104)

  get addressHex(): string {
    return (this._addressHex ??= bytesToUnprefixedHex(this.addressBytes))
  }

  constructor(evm: EVM, env: Env, message: Message, fork: EVMForkContext) {
    this.evm = evm
    this.common = evm.common
    this.fork = fork
    this.env = env
    if (this.common.consensusType() === 'poa' && evm['_optsCached'].cliqueSigner === undefined) {
      throw EthereumJSErrorWithoutCode(
        'Must include cliqueSigner function if clique/poa is being used for consensus type',
      )
    }
    this.journal = evm.journal
    this.addressBytes = env.address.bytes
    this.gasLeft = Number(message.gasLimit)
    this.gasRefund = Number(env.gasRefund)
    this.result = {
      logs: env.initialLogs ? [...env.initialLogs] : [],
      returnValue: undefined,
      selfdestruct: new Map(),
    }
    this.stack = acquireStack()
    this.mem = new Memory()
  }

  async delegateClassicStep(op: number, opPc: number): Promise<number> {
    let delegate = this.classicDelegate
    if (delegate === undefined) {
      delegate = new Interpreter(
        this.evm,
        this.evm.stateManager,
        this.evm.blockchain,
        this.env,
        BigInt(this.gasLeft),
        this.journal,
        this.evm['performanceLogger'],
        this.evm['_optsCached'].profiler,
        { stack: this.stack, memory: this.mem, result: this.result },
      )
      delegate['_runState'].code = this.code
      this.classicDelegate = delegate
    }
    const rs = delegate['_runState']
    rs.programCounter = opPc
    rs.opCode = op
    rs.gasLeft = BigInt(this.gasLeft)
    rs.gasRefund = BigInt(this.gasRefund)
    rs.stateGasSpilled = this.stateGasSpilled
    rs.memoryWordCount = BigInt(this.mem.wordCount)
    rs.highestMemCost = BigInt(this.mem.highestCost)
    rs.returnBytes = this.returnBytes
    try {
      await delegate.runStep(this.evm['_opcodeMap'][op])
      return HALT_NONE
    } catch (e: unknown) {
      if (
        typeof e !== 'object' ||
        e === null ||
        !('errorType' in e) ||
        (e as { errorType: unknown }).errorType !== EVMErrorTypeString
      ) {
        throw e
      }
      const evmError = e as EVMError
      if (evmError.error === EVMError.errorMessages.STOP) {
        return HALT_STOP
      }
      this.delegatedException = evmError
      return HALT_DELEGATED_ERROR
    } finally {
      this.pc = rs.programCounter
      this.gasLeft = Number(rs.gasLeft)
      this.gasRefund = Number(rs.gasRefund)
      this.stateGasSpilled = rs.stateGasSpilled
      this.mem.wordCount = Number(rs.memoryWordCount)
      this.mem.highestCost = Number(rs.highestMemCost)
      this.returnBytes = rs.returnBytes
    }
  }

  async run(code: Uint8Array, opts: InterpreterOpts = {}): Promise<InterpreterResult> {
    try {
      this.code = code
      const pc = opts.pc ?? 0
      if (pc !== 0 && (pc < 0 || pc >= code.length)) {
        throw EthereumJSErrorWithoutCode('Internal error: program counter not in range')
      }
      this.pc = pc
      this.analysis = getBytecodeAnalysis(code, this.fork.hasEip8024)
      let halt: number
      for (;;) {
        halt = this.runSync()
        if (halt !== PENDING_ASYNC) break
        const op = this.lastOp
        halt = await runAsyncOpcode(this, op, this.pc, this.fork.opcodeBaseGas[op])
        if (halt !== HALT_NONE) break
      }
      if (
        (halt === HALT_NONE || halt === HALT_STOP) &&
        this.classicDelegate?.['_runState'].eip8037BurnLeftoverAfterCreateHaltOntoAlive === true &&
        this.gasLeft > 0
      ) {
        this.gasLeft = 0
        halt = HALT_OUT_OF_GAS
      }
      return this.snapshot(halt)
    } finally {
      releaseStack(this.stack)
    }
  }

  private snapshot(halt: number): InterpreterResult {
    let exceptionError: EVMError | undefined
    if (halt === HALT_DELEGATED_ERROR) {
      exceptionError = this.delegatedException
    } else if (halt !== HALT_NONE && halt !== HALT_STOP) {
      let message = haltErrorMessage(halt)!
      if (halt === HALT_INVALID_JUMP) {
        const keccak = this.common.customCrypto.keccak256 ?? keccak_256
        const location = `${bytesToHex(keccak(this.code))}/${this.env.address.toString()}:${this.haltPc}`
        message = `${message} at ${location}` as typeof message
      }
      exceptionError = new EVMError(message)
    }

    const runState = {
      programCounter: this.pc,
      opCode: this.lastOp,
      memory: this.mem,
      memoryWordCount: BigInt(this.mem.wordCount),
      highestMemCost: BigInt(this.mem.highestCost),
      stack: this.stack,
      code: this.code,
      shouldDoJumpAnalysis: false,
      validJumps: EMPTY,
      cachedPushes: {},
      stateManager: this.evm.stateManager,
      blockchain: this.evm.blockchain,
      env: this.env,
      gasRefund: BigInt(this.gasRefund),
      gasLeft: BigInt(this.gasLeft),
      stateGasSpilled: this.stateGasSpilled,
      returnBytes: this.returnBytes,
    }
    return { runState: runState as unknown as RunState, exceptionError }
  }

  /**
   * Runs opcodes until the frame halts or reaches an async opcode. Returns a halt code, or
   * {@link PENDING_ASYNC} with `pc` at that opcode and its gas not yet charged.
   */
  private runSync(): number {
    const code = this.code
    const codeLength = code.length
    const codeLengthBigInt = BigInt(codeLength)
    const fork = this.fork
    const baseGas = fork.opcodeBaseGas
    const analysis = this.analysis!
    const validJumps = analysis.validJumps
    const pushIndex = analysis.pushIndex
    const pushValues = analysis.pushValues
    const mem = this.mem
    const stack = this.stack
    const items = stack._store
    const env = this.env
    const callData = env.callData
    const callDataLengthBigInt = BigInt(callData.length)
    let callDataView: DataView | undefined

    let sp = stack._len
    let pc = this.pc
    let gasLeft = this.gasLeft
    let op = this.lastOp
    let halt = HALT_NONE
    let memOff = 0

    loop: while (pc < codeLength) {
      const opPc = pc
      op = code[opPc]
      const base = baseGas[op]
      if (base < 0) {
        halt = HALT_INVALID_OPCODE
        break
      }

      let cost = base
      const opClass = OP_CLASS[op]
      if (opClass !== OP_STATIC) {
        if (opClass === OP_STATE) {
          halt = trySyncLeaf(this, op, opPc, base, sp, gasLeft)
          if (halt === PENDING_ASYNC) break
          sp = stack._len
          pc = this.pc
          gasLeft = this.gasLeft
          if (halt !== HALT_NONE) break
          continue
        }
        if (opClass === OP_ASYNC) {
          halt = PENDING_ASYNC
          break
        }
        let dynamic: number
        if (opClass === OP_MEMORY) {
          if (sp < 1) {
            halt = HALT_STACK_UNDERFLOW
            break
          }
          const offBig = items[sp - 1]
          const size = op === 0x53 ? 1 : 32
          const memBytes = mem.wordCount * 32
          if (offBig <= MAX_SAFE_BIGINT) {
            memOff = Number(offBig)
            dynamic =
              memOff + size <= memBytes
                ? 0
                : mem.expandGas(memOff, size, fork.memoryGas, fork.quadCoefficientDivGas)
          } else {
            dynamic = Number.POSITIVE_INFINITY
          }
        } else {
          dynamic = syncDynamicGas(op, items, sp, mem, fork, env.isStatic, this.returnBytes.length)
          if (dynamic < 0) {
            halt = -dynamic
            break
          }
        }
        cost += dynamic
      }
      if (gasLeft < cost) {
        gasLeft = 0
        halt = HALT_OUT_OF_GAS
        break
      }
      gasLeft -= cost
      pc = opPc + 1

      switch (op) {
        case 0x00:
          halt = HALT_STOP
          break loop
        case 0x01:
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          items[sp - 1] = (items[sp] + items[sp - 1]) & MAX_256
          break
        case 0x02:
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          items[sp - 1] = (items[sp] * items[sp - 1]) & MAX_256
          break
        case 0x03:
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          items[sp - 1] = (items[sp] - items[sp - 1]) & MAX_256
          break
        case 0x04: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          const b = items[sp - 1]
          items[sp - 1] = b === 0n ? 0n : items[sp] / b
          break
        }
        case 0x05: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          const b = items[sp - 1]
          items[sp - 1] =
            b === 0n
              ? 0n
              : BigInt.asUintN(256, BigInt.asIntN(256, items[sp]) / BigInt.asIntN(256, b))
          break
        }
        case 0x06: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          const b = items[sp - 1]
          items[sp - 1] = b === 0n ? 0n : items[sp] % b
          break
        }
        case 0x07: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          const b = items[sp - 1]
          items[sp - 1] =
            b === 0n
              ? 0n
              : BigInt.asUintN(256, BigInt.asIntN(256, items[sp]) % BigInt.asIntN(256, b))
          break
        }
        case 0x08:
        case 0x09: {
          if (sp < 3) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp -= 2
          const a = items[sp + 1]
          const b = items[sp]
          const n = items[sp - 1]
          items[sp - 1] = n === 0n ? 0n : (op === 0x08 ? a + b : a * b) % n
          break
        }
        case 0x0a: {
          sp--
          items[sp - 1] = exp(items[sp], items[sp - 1])
          break
        }
        case 0x0b: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          const k = items[sp]
          let val = items[sp - 1]
          if (k < 31n) {
            const signBit = k * 8n + 7n
            const mask = (1n << signBit) - 1n
            val = ((val >> signBit) & 1n) !== 0n ? val | (MAX_256 ^ mask) : val & mask
          }
          items[sp - 1] = val
          break
        }
        case 0x10:
        case 0x11:
        case 0x12:
        case 0x13:
        case 0x14: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          const a = items[sp]
          const b = items[sp - 1]
          let r: boolean
          if (op === 0x10) r = a < b
          else if (op === 0x11) r = a > b
          else if (op === 0x12) r = BigInt.asIntN(256, a) < BigInt.asIntN(256, b)
          else if (op === 0x13) r = BigInt.asIntN(256, a) > BigInt.asIntN(256, b)
          else r = a === b
          items[sp - 1] = r ? 1n : 0n
          break
        }
        case 0x15:
          if (sp < 1) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          items[sp - 1] = items[sp - 1] === 0n ? 1n : 0n
          break
        case 0x16:
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          items[sp - 1] = items[sp] & items[sp - 1]
          break
        case 0x17:
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          items[sp - 1] = items[sp] | items[sp - 1]
          break
        case 0x18:
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          items[sp - 1] = items[sp] ^ items[sp - 1]
          break
        case 0x19:
          if (sp < 1) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          items[sp - 1] = MAX_256 ^ items[sp - 1]
          break
        case 0x1a: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          const pos = items[sp]
          items[sp - 1] = pos >= 32n ? 0n : (items[sp - 1] >> ((31n - pos) * 8n)) & 0xffn
          break
        }
        case 0x1b: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          const shift = items[sp]
          items[sp - 1] = shift >= 256n ? 0n : (items[sp - 1] << shift) & MAX_256
          break
        }
        case 0x1c: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          const shift = items[sp]
          items[sp - 1] = shift >= 256n ? 0n : items[sp - 1] >> shift
          break
        }
        case 0x1d: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          const shift = items[sp]
          const value = items[sp - 1]
          const negative = value >> 255n === 1n
          if (shift > 256n) {
            items[sp - 1] = negative ? MAX_256 : 0n
          } else if (negative) {
            const shiftedOutWidth = 255n - shift
            const mask = (MAX_256 >> shiftedOutWidth) << shiftedOutWidth
            items[sp - 1] = (value >> shift) | mask
          } else {
            items[sp - 1] = value >> shift
          }
          break
        }
        case 0x1e:
          if (sp < 1) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          items[sp - 1] = BigInt(256 - bigIntBitLength(items[sp - 1]))
          break
        case 0x20: {
          sp--
          const length = items[sp - 1]
          const data = length === 0n ? EMPTY : mem.readSliceView(Number(items[sp]), Number(length))
          const keccak = this.common.customCrypto.keccak256 ?? keccak_256
          items[sp - 1] = bytesToBigInt(keccak(data))
          break
        }
        case 0x30:
        case 0x32:
        case 0x33:
        case 0x34:
        case 0x36:
        case 0x38:
        case 0x3a:
        case 0x3d:
        case 0x41:
        case 0x42:
        case 0x43:
        case 0x44:
        case 0x45:
        case 0x46:
        case 0x47:
        case 0x48:
        case 0x4a:
        case 0x4b:
        case 0x58:
        case 0x59:
        case 0x5a:
        case 0x5f:
          if (sp >= STACK_MAX) {
            halt = HALT_STACK_OVERFLOW
            break loop
          }
          if (op === 0x58) items[sp++] = BigInt(opPc)
          else if (op === 0x59) items[sp++] = BigInt(mem.byteLength())
          else if (op === 0x5a) items[sp++] = BigInt(gasLeft)
          else if (op === 0x5f) items[sp++] = 0n
          else items[sp++] = this.contextWord(op)
          break
        case 0x35: {
          if (sp < 1) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          const pos = items[sp - 1]
          if (pos >= callDataLengthBigInt) {
            items[sp - 1] = 0n
          } else {
            const i = Number(pos)
            const remaining = callData.length - i
            if (remaining >= 32) {
              if (callDataView === undefined) {
                callDataView = new DataView(
                  callData.buffer,
                  callData.byteOffset,
                  callData.byteLength,
                )
              }
              items[sp - 1] =
                (callDataView.getBigUint64(i, false) << 192n) |
                (callDataView.getBigUint64(i + 8, false) << 128n) |
                (callDataView.getBigUint64(i + 16, false) << 64n) |
                callDataView.getBigUint64(i + 24, false)
            } else {
              items[sp - 1] = bytesToBigInt(callData.subarray(i)) << BigInt(8 * (32 - remaining))
            }
          }
          break
        }
        case 0x37:
        case 0x39:
        case 0x3e: {
          sp -= 3
          const length = items[sp]
          if (length !== 0n) {
            const src = op === 0x37 ? callData : op === 0x39 ? code : this.returnBytes
            const srcLenBig =
              op === 0x37
                ? callDataLengthBigInt
                : op === 0x39
                  ? codeLengthBigInt
                  : BigInt(src.length)
            const srcOffset = items[sp + 1]
            const from = srcOffset > srcLenBig ? src.length : Number(srcOffset)
            mem.writeSlice(Number(items[sp + 2]), src, from, Number(length))
          }
          break
        }
        case 0x49: {
          if (sp < 1) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          const hashes = env.blobVersionedHashes
          const index = items[sp - 1]
          items[sp - 1] = index < BigInt(hashes.length) ? BigInt(hashes[Number(index)]) : 0n
          break
        }
        case 0x50:
          if (sp < 1) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp--
          break
        case 0x51:
          items[sp - 1] = mem.readWord32(memOff)
          break
        case 0x52:
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp -= 2
          mem.writeWord32(memOff, items[sp])
          break
        case 0x53:
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp -= 2
          mem.writeByte(memOff, Number(items[sp] & 0xffn))
          break
        case 0x56: {
          if (sp < 1) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          const dest = items[--sp]
          if (dest >= codeLengthBigInt) {
            halt = HALT_INVALID_JUMP
            this.haltPc = opPc
            break loop
          }
          const d = Number(dest)
          if ((validJumps[d >>> 3] & (1 << (d & 7))) === 0) {
            halt = HALT_INVALID_JUMP
            this.haltPc = opPc
            break loop
          }
          pc = d
          break
        }
        case 0x57: {
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp -= 2
          if (items[sp] !== 0n) {
            const dest = items[sp + 1]
            if (dest >= codeLengthBigInt) {
              halt = HALT_INVALID_JUMP
              this.haltPc = opPc
              break loop
            }
            const d = Number(dest)
            if ((validJumps[d >>> 3] & (1 << (d & 7))) === 0) {
              halt = HALT_INVALID_JUMP
              this.haltPc = opPc
              break loop
            }
            pc = d
          }
          break
        }
        case 0x5b:
          break
        case 0x5c: {
          if (sp < 1) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          const key = new Uint8Array(32)
          writeBigIntToBytes32(items[sp - 1], key, 0)
          const transient = this.evm.transientStorage
          const value = transient.getBytes(this.addressBytes, key)
          items[sp - 1] = value.length > 0 ? bytesToBigInt(value) : 0n
          break
        }
        case 0x5d: {
          if (env.isStatic) {
            halt = HALT_STATIC_STATE_CHANGE
            break loop
          }
          if (sp < 2) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          sp -= 2
          const key = new Uint8Array(32)
          writeBigIntToBytes32(items[sp + 1], key, 0)
          const word = items[sp]
          const transient = this.evm.transientStorage
          transient.putBytes(this.addressBytes, key, word === 0n ? EMPTY : bigIntToBytes(word))
          break
        }
        case 0x5e: {
          sp -= 3
          const length = items[sp]
          if (length !== 0n) {
            mem.copyWithin(Number(items[sp + 2]), Number(items[sp + 1]), Number(length))
          }
          break
        }
        case 0x80:
        case 0x81:
        case 0x82:
        case 0x83:
        case 0x84:
        case 0x85:
        case 0x86:
        case 0x87:
        case 0x88:
        case 0x89:
        case 0x8a:
        case 0x8b:
        case 0x8c:
        case 0x8d:
        case 0x8e:
        case 0x8f: {
          const position = op - 0x7f
          if (sp < position) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          if (sp >= STACK_MAX) {
            halt = HALT_STACK_OVERFLOW
            break loop
          }
          items[sp] = items[sp - position]
          sp++
          break
        }
        case 0x90:
        case 0x91:
        case 0x92:
        case 0x93:
        case 0x94:
        case 0x95:
        case 0x96:
        case 0x97:
        case 0x98:
        case 0x99:
        case 0x9a:
        case 0x9b:
        case 0x9c:
        case 0x9d:
        case 0x9e:
        case 0x9f: {
          const distance = op - 0x8f
          if (sp <= distance) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          const head = sp - 1
          const other = head - distance
          const tmp = items[head]
          items[head] = items[other]
          items[other] = tmp
          break
        }
        case 0xa0:
        case 0xa1:
        case 0xa2:
        case 0xa3:
        case 0xa4: {
          sp -= 2
          const offset = items[sp + 1]
          const length = items[sp]
          const topicCount = op - 0xa0
          if (sp < topicCount) {
            halt = HALT_STACK_UNDERFLOW
            break loop
          }
          const topics: Uint8Array[] = new Array(topicCount)
          for (let i = 0; i < topicCount; i++) {
            const topic = new Uint8Array(32)
            writeBigIntToBytes32(items[--sp], topic, 0)
            topics[i] = topic
          }
          const data = length === 0n ? EMPTY : mem.readSliceCopy(Number(offset), Number(length))
          this.log(data, topics)
          break
        }
        case 0xf3:
        case 0xfd: {
          sp -= 2
          const length = items[sp]
          this.result.returnValue =
            length === 0n
              ? new Uint8Array(0)
              : mem.readSliceCopy(Number(items[sp + 1]), Number(length))
          halt = op === 0xf3 ? HALT_STOP : HALT_REVERT
          break loop
        }
        case 0xe6:
        case 0xe7:
        case 0xe8: {
          const immediate = code[pc] ?? 0
          pc++
          if (op === 0xe8) {
            if (!isEIP8024PairImmediateValid(immediate)) {
              halt = HALT_INVALID_OPCODE
              break loop
            }
            const [n, m] = decodeEIP8024PairImmediate(immediate)
            const i1 = sp - 1 - n
            const i2 = sp - 1 - m
            if (i1 < 0 || i2 < 0) {
              halt = HALT_STACK_UNDERFLOW
              break loop
            }
            const tmp = items[i1]!
            items[i1] = items[i2]!
            items[i2] = tmp
            break
          }
          if (!isEIP8024SingleImmediateValid(immediate)) {
            halt = HALT_INVALID_OPCODE
            break loop
          }
          const depth = decodeEIP8024SingleImmediate(immediate)
          if (op === 0xe6) {
            if (sp < depth) {
              halt = HALT_STACK_UNDERFLOW
              break loop
            }
            if (sp >= STACK_MAX) {
              halt = HALT_STACK_OVERFLOW
              break loop
            }
            items[sp] = items[sp - depth]!
            sp++
          } else {
            if (sp <= depth) {
              halt = HALT_STACK_UNDERFLOW
              break loop
            }
            const top = sp - 1
            const other = top - depth
            const tmp = items[top]!
            items[top] = items[other]!
            items[other] = tmp
          }
          break
        }
        default:
          if (op >= 0x60 && op <= 0x7f) {
            if (sp >= STACK_MAX) {
              halt = HALT_STACK_OVERFLOW
              break loop
            }
            const width = op - 0x5f
            const slot = pushIndex[opPc + 1]
            items[sp++] = slot >= 0 ? pushValues[slot] : readPush(code, opPc + 1, width)
            pc = opPc + 1 + width
            break
          }
          throw EthereumJSErrorWithoutCode(
            `BinaryInterpreter: unhandled opcode 0x${op.toString(16)}`,
          )
      }
    }

    stack._len = sp
    this.gasLeft = gasLeft
    this.lastOp = op
    this.pc = pc
    return halt
  }

  private contextWord(op: number): bigint {
    const env = this.env
    const header = env.block.header
    switch (op) {
      case 0x30:
        return (this._addressWord ??= bytesToBigInt(this.addressBytes))
      case 0x32:
        return bytesToBigInt(env.origin.bytes)
      case 0x33:
        return bytesToBigInt(env.caller.bytes)
      case 0x34:
        return env.callValue
      case 0x36:
        return BigInt(env.callData.length)
      case 0x38:
        return BigInt(this.code.length)
      case 0x3a:
        return env.gasPrice
      case 0x3d:
        return BigInt(this.returnBytes.length)
      case 0x41:
        return (this._coinbase ??= this.coinbase())
      case 0x42:
        return header.timestamp
      case 0x43:
        return header.number
      case 0x44:
        if (this.fork.hasEip4399) {
          return (this._prevRandao ??= bytesToBigInt(header.prevRandao))
        }
        return header.difficulty
      case 0x45:
        return header.gasLimit
      case 0x46:
        return this.common.chainId()
      case 0x47:
        return env.contract.balance
      case 0x48:
        if (this._baseFee === undefined) {
          const baseFee = header.baseFeePerGas
          if (baseFee === undefined) throw EthereumJSErrorWithoutCode('Block has no Base Fee')
          this._baseFee = baseFee
        }
        return this._baseFee
      case 0x4a:
        if (this._blobBaseFee === undefined) {
          const blobBaseFee = header.getBlobGasPrice()
          if (blobBaseFee === undefined) {
            throw EthereumJSErrorWithoutCode('Block has no Blob Base Fee')
          }
          this._blobBaseFee = blobBaseFee
        }
        return this._blobBaseFee
      case 0x4b:
        if (header.slotNumber === undefined) {
          throw EthereumJSErrorWithoutCode('slotNumber is not available on this block')
        }
        return header.slotNumber
      default:
        throw EthereumJSErrorWithoutCode(
          `BinaryInterpreter: no context word for 0x${op.toString(16)}`,
        )
    }
  }

  private coinbase(): bigint {
    const header = this.env.block.header
    if (this.common.consensusAlgorithm() === ConsensusAlgorithm.Clique) {
      return bytesToBigInt(this.evm['_optsCached'].cliqueSigner!(header).toBytes())
    }
    return bytesToBigInt(header.coinbase.toBytes())
  }

  private log(data: Uint8Array, topics: Uint8Array[]): void {
    const env = this.env
    const log: Log = [this.addressBytes, topics, data]
    this.result.logs.push(log)
    void this.evm.emitLog({ log, origin: 'opcode', depth: env.depth, address: env.address })
  }
}

/** `EXP` body (classic `0x0a` fast paths, then square-and-multiply mod 2^256). */
function exp(base: bigint, exponent: bigint): bigint {
  if (base === 2n) {
    if (exponent === 96n) return 1n << 96n
    if (exponent === 160n) return 1n << 160n
    if (exponent === 224n) return 1n << 224n
  }
  if (exponent === 0n) return 1n
  if (base === 0n) return 0n
  return exponentiation(base, exponent)
}

/** PUSH immediate read straight from code (only when `pc` started inside push data). */
function readPush(code: Uint8Array, start: number, width: number): bigint {
  let bytes = code.subarray(start, start + width)
  if (bytes.length < width) bytes = setLengthRight(bytes, width)
  return bytesToBigInt(bytes)
}
