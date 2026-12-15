import { bytesToBigInt, setLengthRight } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  analyzeBytecode,
  getBytecodeAnalysis,
  getBytecodeAnalysisByHash,
} from '../../src/binary/bytecodeAnalysis.ts'
import {
  encodeEIP8024PairImmediate,
  encodeEIP8024SingleImmediate,
  isEIP8024PairImmediateValid,
  isEIP8024SingleImmediateValid,
} from '../../src/eip8024.ts'

function classicAnalysis(code: Uint8Array, eip8024Active: boolean) {
  const jumps = new Uint8Array(code.length)
  const pushes: Record<number, bigint> = {}
  for (let i = 0; i < code.length; i++) {
    const opcode = code[i]
    if (opcode <= 0x7f) {
      if (opcode >= 0x60) {
        const bytesToPush = opcode - 0x5f
        let pushBytes = code.subarray(i + 1, i + opcode - 0x5e)
        if (pushBytes.length < bytesToPush) {
          pushBytes = setLengthRight(pushBytes, bytesToPush)
        }
        pushes[i + 1] = bytesToBigInt(pushBytes)
        i += bytesToPush
      } else if (opcode === 0x5b) {
        jumps[i] = 1
      }
    } else if (eip8024Active && (opcode === 0xe6 || opcode === 0xe7 || opcode === 0xe8)) {
      const immediate = code[i + 1]
      if (immediate === undefined) {
        continue
      }
      const skip =
        opcode === 0xe8
          ? isEIP8024PairImmediateValid(immediate)
          : isEIP8024SingleImmediateValid(immediate)
      if (skip) {
        i++
      }
    }
  }
  return { jumps, pushes }
}

function assertParity(code: Uint8Array, eip8024Active: boolean) {
  const oracle = classicAnalysis(code, eip8024Active)
  const analysis = analyzeBytecode(code, eip8024Active)
  for (let pc = 0; pc < code.length; pc++) {
    const classicJump = oracle.jumps[pc] === 1
    assert.strictEqual(analysis.isValidJump(pc), classicJump)
  }
  // Check pc 0..code.length inclusive (handles truncated PUSH at the last byte)
  for (let pc = 0; pc <= code.length; pc++) {
    assert.strictEqual(analysis.pushAt(pc), oracle.pushes[pc])
  }
}

describe('[EVM/Binary]: BytecodeAnalysis', () => {
  it('matches classic jumpdest and push analysis with and without EIP-8024', () => {
    const empty = new Uint8Array(0)
    assertParity(empty, false)
    assertParity(empty, true)
    assert.isFalse(analyzeBytecode(empty, false).isValidJump(0))

    const jump0 = new Uint8Array([0x5b])
    assertParity(jump0, false)
    const jumpLast = new Uint8Array([0x00, 0x5b])
    assertParity(jumpLast, false)
    const hidden = new Uint8Array([0x61, 0x5b, 0x5b, 0x5b])
    assertParity(hidden, false)
    const trunc2 = new Uint8Array([0x61, 0xff])
    assertParity(trunc2, false)
    assert.strictEqual(analyzeBytecode(trunc2, false).pushAt(1), 0xff00n)
    const trunc1 = new Uint8Array([0x60])
    assertParity(trunc1, false)
    assert.strictEqual(analyzeBytecode(trunc1, false).pushAt(1), 0n)
    const push32 = new Uint8Array(33)
    push32[0] = 0x7f
    push32.fill(0xff, 1)
    assertParity(push32, false)
    const push32trunc = new Uint8Array(32)
    push32trunc[0] = 0x7f
    push32trunc.fill(0xff, 1)
    assertParity(push32trunc, false)

    const imm = encodeEIP8024SingleImmediate(17)
    const eip = new Uint8Array([0xe6, imm, 0x5b])
    assertParity(eip, true)
    assertParity(eip, false)
    const eip7 = new Uint8Array([0xe7, imm, 0x5b])
    assertParity(eip7, true)
    const pair = encodeEIP8024PairImmediate(1, 2)
    const eip8 = new Uint8Array([0xe8, pair, 0x5b])
    assertParity(eip8, true)
    const invalidImm = new Uint8Array([0xe6, 0x5b, 0x5b])
    assertParity(invalidImm, true)
    const eof = new Uint8Array([0xe6])
    assertParity(eof, true)
  })

  it('caches via WeakMap and evicts oldest entry past 512 in hash LRU', () => {
    const code = new Uint8Array([0x5b])
    const a = getBytecodeAnalysis(code, false)
    const b = getBytecodeAnalysis(code, false)
    assert.strictEqual(a, b)
    const longer = new Uint8Array([0x5b, 0x00])
    assert.notStrictEqual(getBytecodeAnalysis(longer, false), a)

    const hash = new Uint8Array(32).fill(0x11)
    const other = new Uint8Array([0x5b])
    const byHash1 = getBytecodeAnalysisByHash(hash, code, false)
    const byHash2 = getBytecodeAnalysisByHash(hash, other, false)
    assert.strictEqual(byHash1, byHash2)

    // Flag separation (:0 vs :1)
    const byHashFlagTrue = getBytecodeAnalysisByHash(hash, code, true)
    assert.notStrictEqual(byHashFlagTrue, byHash1)

    // Fill 513 genuinely distinct 32-byte hashes so hash[0] is evicted and hash[1] survives
    const hashes: Uint8Array[] = []
    const analyses = []
    for (let i = 0; i < 513; i++) {
      const h = new Uint8Array(32)
      h[29] = 0x55
      h[30] = (i >>> 8) & 0xff
      h[31] = i & 0xff
      hashes.push(h)
      analyses.push(getBytecodeAnalysisByHash(h, new Uint8Array([i & 0xff]), false))
    }
    const secondHit = getBytecodeAnalysisByHash(hashes[1], new Uint8Array([0x99]), false)
    assert.strictEqual(secondHit, analyses[1])
    const firstAfterEvict = getBytecodeAnalysisByHash(hashes[0], new Uint8Array([0x00]), false)
    assert.notStrictEqual(firstAfterEvict, analyses[0])
  })
})
