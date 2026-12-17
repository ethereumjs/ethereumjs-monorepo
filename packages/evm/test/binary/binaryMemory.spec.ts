import { assert, describe, it } from 'vitest'

import { Memory } from '../../src/memory.ts'

describe('[EVM/Binary]: Memory fast-path primitives', () => {
  it('fresh memory starts empty', () => {
    const mem = new Memory()
    assert.strictEqual(mem.wordCount, 0)
    assert.strictEqual(mem.byteLength(), 0)
    assert.deepEqual([...mem.read(0, 3)], [0, 0, 0])
  })

  it('zero size read write leaves wordCount at 0 even at huge offset', () => {
    const mem = new Memory()
    mem.write(2 ** 35, 0, new Uint8Array())
    const out = mem.read(2 ** 35, 0)
    assert.strictEqual(out.length, 0)
    assert.strictEqual(mem.wordCount, 0)
  })

  it('write rejects mismatched length, invalid offsets, and capacity overflow', () => {
    const mem = new Memory()
    assert.throws(() => mem.write(0, 4, new Uint8Array(3)), /Invalid value size/)
    assert.throws(() => mem.read(-1, 4), /Memory offset out of range/)
    assert.throws(() => mem.writeByte(1.5, 0xff), /Memory offset out of range/)
    assert.throws(() => mem.writeWord32(0, -1n), /Memory word out of range/)
    assert.throws(() => mem.writeWord32(0, 1n << 256n), /Memory word out of range/)
    assert.throws(() => mem.read(2 ** 30, 32), /Memory capacity exceeded/)
  })

  it('expandGas quadratic formula', () => {
    const mem = new Memory()
    assert.strictEqual(mem.expandGas(0, 64, 3, 512), 6)
    assert.strictEqual(mem.wordCount, 2)
    assert.strictEqual(mem.highestCost, 6)
    assert.strictEqual(mem.expandGas(0, 96, 3, 512), 3)
    assert.strictEqual(mem.wordCount, 3)
    assert.strictEqual(mem.highestCost, 9)
    const fresh = new Memory()
    assert.strictEqual(fresh.expandGas(0, 0, 3, 512), 0)
    assert.strictEqual(fresh.wordCount, 0)
    const huge = new Memory()
    const bad = huge.expandGas(2 ** 40, 32, 3, 512)
    assert.strictEqual(Number.isFinite(bad), false)
    assert.strictEqual(huge.wordCount, 0)
  })

  it('readWord32 writeWord32 round-trip for 64-bit fast path and full 256-bit words', () => {
    const mem = new Memory()
    const values = [0n, 1n, 0xffffffffffffffffn, 1n << 64n, 2n ** 256n - 1n]
    for (const v of values) {
      mem.writeWord32(0, v)
      assert.strictEqual(mem.readWord32(0), v)
      mem.writeWord32(31, v)
      assert.strictEqual(mem.readWord32(31), v)
    }
    // Writing a small word over a previous 256-bit word clears upper 24 bytes
    mem.writeWord32(0, 2n ** 256n - 1n)
    mem.writeWord32(0, 42n)
    assert.strictEqual(mem.readWord32(0), 42n)
  })

  it('writeByte masks to one byte', () => {
    const mem = new Memory()
    mem.writeByte(1, 0x1ab)
    assert.strictEqual(mem.read(0, 3)[1], 0xab)
    assert.strictEqual(mem.read(0, 3)[0], 0)
    assert.strictEqual(mem.read(0, 3)[2], 0)
  })

  it('writeSlice zero-pads both small (<= 64B) and large (> 64B) copies', () => {
    const mem = new Memory()
    mem.writeSlice(0, new Uint8Array([0xde, 0xad]), 0, 4)
    assert.deepEqual([...mem.read(0, 4)], [0xde, 0xad, 0, 0])

    const largeSrc = new Uint8Array(80).fill(0x77)
    mem.writeSlice(128, largeSrc, 10, 96)
    const got = mem.read(128, 96)
    assert.deepEqual([...got.subarray(0, 70)], [...new Uint8Array(70).fill(0x77)])
    assert.deepEqual([...got.subarray(70, 96)], [...new Uint8Array(26)])
  })

  it('copyWithin handles forward/backward overlap and geometric buffer grow', () => {
    const mem = new Memory()
    mem.write(0, 4, new Uint8Array([1, 2, 3, 4]))
    mem.copyWithin(1, 0, 3) // backward loop (dst > src)
    assert.deepEqual([...mem.read(0, 4)], [1, 1, 2, 3])
    mem.copyWithin(0, 2, 2) // forward loop (dst <= src)
    assert.deepEqual([...mem.read(0, 4)], [2, 3, 2, 3])

    // Large (> 64B) copy + geometric grow past 8192
    const big = new Uint8Array(128)
    for (let i = 0; i < 128; i++) big[i] = i
    mem.write(0, 128, big)
    mem.copyWithin(8180, 0, 128)
    assert.deepEqual([...mem.read(8180, 128)], [...big])
  })

  it('readSliceView and readSliceCopy semantics', () => {
    const mem = new Memory()
    mem.write(0, 4, new Uint8Array([9, 8, 7, 6]))
    const view = mem.readSliceView(1, 2)
    const copy = mem.readSliceCopy(1, 2)
    assert.deepEqual([...view], [8, 7])
    copy[0] = 0xff
    assert.strictEqual(mem.read(1, 1)[0], 8)
  })
})
