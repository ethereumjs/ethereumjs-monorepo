import { bytesToHex, hexToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  extractBytecodeSelectors,
  hasEip1967ProxySlots,
  parseEip1167Proxy,
  parseEip7702Delegation,
  walkBytecode,
} from '../src/index.ts'

describe('static bytecode utilities', () => {
  it('walks immediate operands and extracts dispatcher selectors', () => {
    const code = hexToBytes('0x63a9059cbb1460055763deadbeef00')
    assert.deepEqual(
      Array.from(walkBytecode(code)).map(({ pc, opcode }) => [pc, opcode]),
      [
        [0, 0x63],
        [5, 0x14],
        [6, 0x60],
        [8, 0x57],
        [9, 0x63],
        [14, 0x00],
      ],
    )
    assert.deepEqual(extractBytecodeSelectors(code), ['0xa9059cbb'])

    // PUSH1 0x14 immediate byte must not trigger a false-positive EQ dispatcher match
    const nonDispatcher = hexToBytes('0x63deadbeef6014600000')
    assert.deepEqual(extractBytecodeSelectors(nonDispatcher), [])
  })

  it('parses exact EIP-7702 and EIP-1167 proxy bytecode', () => {
    const target = '11'.repeat(20)
    assert.equal(parseEip7702Delegation(hexToBytes(`0xef0100${target}`))?.toString(), `0x${target}`)
    const proxy = hexToBytes(`0x363d3d373d3d3d363d73${target}5af43d82803e903d91602b57fd5bf3`)
    assert.equal(parseEip1167Proxy(proxy)?.toString(), `0x${target}`)
    assert.isUndefined(parseEip1167Proxy(new Uint8Array([...proxy, 0])))
  })

  it('finds EIP-1967 slots only in PUSH32 operands', () => {
    const implementation = hexToBytes(
      '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
    )
    const code = new Uint8Array([0x7f, ...implementation, 0x54])
    assert.deepEqual(hasEip1967ProxySlots(code), {
      implementation: true,
      beacon: false,
      admin: false,
    })
    assert.equal(
      bytesToHex(Array.from(walkBytecode(code))[0]!.immediate),
      bytesToHex(implementation),
    )
  })
})
