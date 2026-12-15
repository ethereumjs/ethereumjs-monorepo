import { assert, describe, it } from 'vitest'

import { BinaryMemory } from '../../src/binary/binaryMemory.ts'
import { Memory } from '../../src/memory.ts'

describe('[EVM/Binary]: BinaryMemory', () => {
  it('fresh memory starts empty', () => {
    const mem = new BinaryMemory()
    assert.strictEqual(mem.wordCount, 0)
    assert.strictEqual(mem.byteLength(), 0)
    assert.deepEqual([...mem.read(0, 3)], [0, 0, 0])
  })

  it('write read matches classic Memory', () => {
    const cases: Array<{ offset: number; data: Uint8Array }> = [
      { offset: 29, data: new Uint8Array([1, 2, 3]) },
      { offset: 4096, data: new Uint8Array([0xaa, 0xbb]) },
      { offset: 4090, data: new Uint8Array(32).fill(0xcc) },
    ]
    for (const { offset, data } of cases) {
      const classic = new Memory()
      const binary = new BinaryMemory()
      classic.write(offset, data.length, data)
      binary.write(offset, data.length, data)
      assert.deepEqual(
        [...binary.read(offset, data.length)],
        [...classic.read(offset, data.length)],
      )
    }
  })

  it('zero size read write leaves wordCount at 0 even at huge offset', () => {
    const mem = new BinaryMemory()
    mem.write(2 ** 35, 0, new Uint8Array())
    const out = mem.read(2 ** 35, 0)
    assert.strictEqual(out.length, 0)
    assert.strictEqual(mem.wordCount, 0)
  })

  it('write rejects mismatched length and invalid offsets', () => {
    const mem = new BinaryMemory()
    assert.throws(() => mem.write(0, 4, new Uint8Array(3)), /Invalid value size/)
    assert.throws(() => mem.read(-1, 4), /BinaryMemory offset out of range/)
    assert.throws(() => mem.writeByte(1.5, 0xff), /BinaryMemory offset out of range/)
    assert.throws(() => mem.writeWord32(0, -1n), /BinaryMemory word out of range/)
    assert.throws(() => mem.writeWord32(0, 1n << 256n), /BinaryMemory word out of range/)
    assert.throws(() => mem.read(2 ** 30, 32), /BinaryMemory capacity exceeded/)
  })

  it('expandGas quadratic formula', () => {
    const mem = new BinaryMemory()
    assert.strictEqual(mem.expandGas(0, 64, 3, 512), 6)
    assert.strictEqual(mem.wordCount, 2)
    assert.strictEqual(mem.highestCost, 6)
    assert.strictEqual(mem.expandGas(0, 96, 3, 512), 3)
    assert.strictEqual(mem.wordCount, 3)
    assert.strictEqual(mem.highestCost, 9)
    const fresh = new BinaryMemory()
    assert.strictEqual(fresh.expandGas(0, 0, 3, 512), 0)
    assert.strictEqual(fresh.wordCount, 0)
    const huge = new BinaryMemory()
    const bad = huge.expandGas(2 ** 40, 32, 3, 512)
    assert.strictEqual(Number.isFinite(bad), false)
    assert.strictEqual(huge.wordCount, 0)
  })

  it('readWord32 writeWord32 round-trip', () => {
    const mem = new BinaryMemory()
    const values = [0n, 1n, 2n ** 256n - 1n]
    for (const v of values) {
      mem.writeWord32(0, v)
      assert.strictEqual(mem.readWord32(0), v)
      mem.writeWord32(31, v)
      assert.strictEqual(mem.readWord32(31), v)
    }
  })

  it('writeByte masks to one byte', () => {
    const mem = new BinaryMemory()
    mem.writeByte(1, 0x1ab)
    assert.strictEqual(mem.read(0, 3)[1], 0xab)
    assert.strictEqual(mem.read(0, 3)[0], 0)
    assert.strictEqual(mem.read(0, 3)[2], 0)
  })

  it('writeSlice zero-pads calldata copy shape', () => {
    const mem = new BinaryMemory()
    const src = new Uint8Array([0xde, 0xad])
    mem.writeSlice(0, src, 0, 4)
    assert.deepEqual([...mem.read(0, 4)], [0xde, 0xad, 0, 0])
  })

  it('copyWithin overlap and grow', () => {
    const mem = new BinaryMemory()
    mem.write(0, 4, new Uint8Array([1, 2, 3, 4]))
    mem.copyWithin(1, 0, 3)
    assert.deepEqual([...mem.read(0, 4)], [1, 1, 2, 3])
    const classic = new Memory()
    const grow = new BinaryMemory()
    classic.write(0, 16, new Uint8Array(16).fill(0x11))
    grow.write(0, 16, new Uint8Array(16).fill(0x11))
    classic.write(4090, 16, classic.read(0, 16, true))
    grow.copyWithin(4090, 0, 16)
    assert.deepEqual([...grow.read(4090, 16)], [...classic.read(4090, 16)])
  })

  it('readSliceView and readSliceCopy semantics', () => {
    const mem = new BinaryMemory()
    mem.write(0, 4, new Uint8Array([9, 8, 7, 6]))
    const view = mem.readSliceView(1, 2)
    const copy = mem.readSliceCopy(1, 2)
    assert.deepEqual([...view], [8, 7])
    copy[0] = 0xff
    assert.strictEqual(mem.read(1, 1)[0], 8)
  })
})
