import { bytesToBigInt, bytesToUnprefixedHex, setLengthRight } from '@ethereumjs/util'

import { isEIP8024PairImmediateValid, isEIP8024SingleImmediateValid } from '../eip8024.ts'

export type BytecodeAnalysis = {
  readonly codeLength: number
  readonly eip8024Active: boolean
  readonly validJumps: Uint8Array
  readonly pushIndex: Int32Array
  readonly pushValues: readonly bigint[]
  readonly immediateSkip: Uint8Array
  isValidJump(dest: number): boolean
  pushAt(immediatePc: number): bigint | undefined
}

const WEAK_FALSE = new WeakMap<Uint8Array, BytecodeAnalysis>()
const WEAK_TRUE = new WeakMap<Uint8Array, BytecodeAnalysis>()
const LRU_FALSE = new Map<string, BytecodeAnalysis>()
const LRU_TRUE = new Map<string, BytecodeAnalysis>()
const LRU_MAX = 512

function buildAnalysis(code: Uint8Array, eip8024Active: boolean): BytecodeAnalysis {
  const codeLength = code.length
  const validJumps = new Uint8Array((codeLength + 7) >>> 3)
  // Length codeLength + 1 so a truncated PUSH at the final byte stores its 0n value at immediatePc === codeLength
  const pushIndex = new Int32Array(codeLength + 1).fill(-1)
  const immediateSkip = new Uint8Array(codeLength)
  const pushValues: bigint[] = []

  for (let i = 0; i < codeLength; i++) {
    const opcode = code[i]
    if (opcode <= 0x7f) {
      if (opcode >= 0x60) {
        const bytesToPush = opcode - 0x5f
        immediateSkip[i] = bytesToPush
        let pushBytes = code.subarray(i + 1, i + opcode - 0x5e)
        if (pushBytes.length < bytesToPush) {
          pushBytes = setLengthRight(pushBytes, bytesToPush)
        }
        const push = bytesToBigInt(pushBytes)
        const immediatePc = i + 1
        pushIndex[immediatePc] = pushValues.length
        pushValues.push(push)
        i += bytesToPush
      } else if (opcode === 0x5b) {
        const byteIndex = i >>> 3
        const bit = 1 << (i & 7)
        validJumps[byteIndex] |= bit
      }
    } else if (eip8024Active && (opcode === 0xe6 || opcode === 0xe7 || opcode === 0xe8)) {
      const immediate = code[i + 1]
      if (immediate === undefined) {
        continue
      }
      const skipImmediate =
        opcode === 0xe8
          ? isEIP8024PairImmediateValid(immediate)
          : isEIP8024SingleImmediateValid(immediate)
      if (skipImmediate === true) {
        immediateSkip[i] = 1
        i++
      }
    }
  }

  const frozenPush = Object.freeze(pushValues.slice()) as readonly bigint[]

  const analysis: BytecodeAnalysis = {
    codeLength,
    eip8024Active,
    validJumps,
    pushIndex,
    pushValues: frozenPush,
    immediateSkip,
    isValidJump(dest: number): boolean {
      if (!Number.isInteger(dest) || dest < 0 || dest >= codeLength) {
        return false
      }
      const byteIndex = dest >>> 3
      const bit = 1 << (dest & 7)
      return (validJumps[byteIndex] & bit) !== 0
    },
    pushAt(immediatePc: number): bigint | undefined {
      if (immediatePc < 0 || immediatePc > codeLength) {
        return undefined
      }
      const ix = pushIndex[immediatePc]
      if (ix === -1) {
        return undefined
      }
      return frozenPush[ix]
    },
  }

  return Object.freeze(analysis) as BytecodeAnalysis
}

function lruGet(map: Map<string, BytecodeAnalysis>, key: string): BytecodeAnalysis | undefined {
  const hit = map.get(key)
  if (hit === undefined) {
    return undefined
  }
  map.delete(key)
  map.set(key, hit)
  return hit
}

function lruSet(map: Map<string, BytecodeAnalysis>, key: string, value: BytecodeAnalysis): void {
  if (map.has(key)) {
    map.delete(key)
  }
  map.set(key, value)
  while (map.size > LRU_MAX) {
    const oldest = map.keys().next().value as string
    map.delete(oldest)
  }
}

export function analyzeBytecode(code: Uint8Array, eip8024Active: boolean): BytecodeAnalysis {
  return buildAnalysis(code, eip8024Active)
}

export function getBytecodeAnalysis(code: Uint8Array, eip8024Active: boolean): BytecodeAnalysis {
  const weak = eip8024Active ? WEAK_TRUE : WEAK_FALSE
  const hit = weak.get(code)
  if (hit !== undefined) {
    return hit
  }
  const analysis = buildAnalysis(code, eip8024Active)
  weak.set(code, analysis)
  return analysis
}

export function getBytecodeAnalysisByHash(
  codeHash: Uint8Array,
  code: Uint8Array,
  eip8024Active: boolean,
): BytecodeAnalysis {
  const lru = eip8024Active ? LRU_TRUE : LRU_FALSE
  const key = bytesToUnprefixedHex(codeHash) + (eip8024Active ? ':1' : ':0')
  const cached = lruGet(lru, key)
  if (cached !== undefined) {
    return cached
  }
  const analysis = buildAnalysis(code, eip8024Active)
  lruSet(lru, key, analysis)
  const weak = eip8024Active ? WEAK_TRUE : WEAK_FALSE
  weak.set(code, analysis)
  return analysis
}
