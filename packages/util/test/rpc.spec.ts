import { assert, describe, it } from 'vitest'

import { parseRpcData, parseRpcQuantity, toRpcQuantity } from '../src/rpc.ts'

describe('[Util/Rpc]: JSON-RPC quantity and data', () => {
  it('toRpcQuantity(0n) is 0x0', () => {
    assert.equal(toRpcQuantity(0n), '0x0')
  })

  it('parseRpcQuantity rejects leading zero digits', () => {
    assert.isUndefined(parseRpcQuantity('0x01'))
    assert.equal(parseRpcQuantity('0x0'), 0n)
    assert.equal(parseRpcQuantity('0x1'), 1n)
  })

  it('parseRpcData enforces exactBytes', () => {
    const twenty = `0x${'11'.repeat(20)}`
    assert.equal(parseRpcData(twenty, { exactBytes: 20 })?.length, 20)
    assert.isUndefined(parseRpcData(twenty, { exactBytes: 19 }))
  })
})
