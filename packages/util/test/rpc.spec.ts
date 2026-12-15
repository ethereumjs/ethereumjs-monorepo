import { assert, describe, it } from 'vitest'

import { parseRpcData, parseRpcQuantity, toRpcQuantity } from '../src/rpc.ts'

describe('[Util/Rpc]: JSON-RPC quantity and data', () => {
  it('toRpcQuantity(0n) is 0x0 and rejects negative or non-integer values', () => {
    assert.equal(toRpcQuantity(0n), '0x0')
    assert.equal(toRpcQuantity(16), '0x10')
    assert.throws(() => toRpcQuantity(-1n))
    assert.throws(() => toRpcQuantity(-1))
    assert.throws(() => toRpcQuantity(Number.NaN))
    assert.throws(() => toRpcQuantity(1.5))
  })

  it('parseRpcQuantity rejects leading zero digits', () => {
    assert.isUndefined(parseRpcQuantity('0x01'))
    assert.equal(parseRpcQuantity('0x0'), 0n)
    assert.equal(parseRpcQuantity('0x1'), 1n)
    assert.isUndefined(parseRpcQuantity('0x10', { max: 15n }))
  })

  it('parseRpcData enforces exactBytes and maxBytes', () => {
    const twenty = `0x${'11'.repeat(20)}`
    assert.equal(parseRpcData(twenty, { exactBytes: 20 })?.length, 20)
    assert.isUndefined(parseRpcData(twenty, { exactBytes: 19 }))
    assert.isUndefined(parseRpcData(twenty, { maxBytes: 19 }))
    assert.isUndefined(parseRpcData(twenty, { maxBytes: -1 }))
  })

  it('parseRpcData rejects odd-length hex instead of left-padding it', () => {
    assert.isUndefined(parseRpcData('0x123'))
    assert.isUndefined(parseRpcData(`0x${'1'.repeat(63)}`, { exactBytes: 32 }))
    assert.deepEqual(parseRpcData('0x'), new Uint8Array(0))
    assert.deepEqual(parseRpcData('0x0123'), Uint8Array.from([0x01, 0x23]))
  })
})
