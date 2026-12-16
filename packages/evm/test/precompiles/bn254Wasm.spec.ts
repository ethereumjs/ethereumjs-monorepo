import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { bytesToHex, createAddressFromString, hexToBytes, setLengthRight } from '@ethereumjs/util'
import { initRustBN } from 'rustbn-wasm'
import { assert, describe, it } from 'vitest'

import { createEVM } from '../../src/index.ts'
import { NobleBN254, RustBN254 } from '../../src/precompiles/bn254/index.ts'
import { pushBigInt as p } from '../bytecodeHelpers.ts'

import type { Address } from '@ethereumjs/util'
import type { EVMBN254Interface } from '../../src/types.ts'

const p20 = (address: Address) => `73${address.toString().slice(2)}`

function staticPrecompileProgram(to: Address, inLen: number, outLen: number): Uint8Array {
  const hex =
    `${p(BigInt(inLen))}${p(0n)}${p(0n)}37` +
    `${p(BigInt(outLen))}${p(0n)}${p(BigInt(inLen))}${p(0n)}${p20(to)}${p(500_000n)}fa` +
    `${p(BigInt(outLen))}${p(0n)}f3`
  return hexToBytes(`0x${hex}`)
}

const BN254_ADD_ADDR = createAddressFromString('0x0000000000000000000000000000000000000006')
const BN254_ADD_CALL_PROGRAM = staticPrecompileProgram(BN254_ADD_ADDR, 0x80, 0x40)

describe('[EVM/Precompile]: bN254 WASM backend', () => {
  it('add and mul match noble', async () => {
    const noble = new NobleBN254()
    const rustbn = await initRustBN()
    const wasm = new RustBN254(rustbn)

    const addInput = setLengthRight(new Uint8Array(0), 128)
    assert.deepEqual(wasm.add(addInput), noble.add(addInput))

    const mulInput = setLengthRight(new Uint8Array(0), 128)
    assert.deepEqual(wasm.mul(mulInput), noble.mul(mulInput))
  })

  it('createEVM keeps RustBN254 on classic and binary', async () => {
    const rustbn = await initRustBN()
    const pragueCommon = new Common({ chain: Mainnet, hardfork: Hardfork.Prague })

    function countingBn254(): EVMBN254Interface & { addCount: number } {
      const inner = new RustBN254(rustbn)
      let addCount = 0
      return {
        get addCount() {
          return addCount
        },
        add(input) {
          addCount++
          return inner.add(input)
        },
        mul(input) {
          return inner.mul(input)
        },
        pairing(input) {
          return inner.pairing(input)
        },
      }
    }

    const classicWrapper = countingBn254()
    const binaryWrapper = countingBn254()
    const classicEvm = await createEVM({ common: pragueCommon, bn254: classicWrapper })
    const binaryEvm = await createEVM({ common: pragueCommon, bn254: binaryWrapper, binary: true })
    const calldata = setLengthRight(new Uint8Array(0), 128)
    const nobleExpected = new NobleBN254().add(calldata)

    const classic = await classicEvm.runCode!({
      code: BN254_ADD_CALL_PROGRAM,
      data: calldata,
      gasLimit: 1_000_000n,
    })
    const binary = await binaryEvm.runCode!({
      code: BN254_ADD_CALL_PROGRAM,
      data: calldata,
      gasLimit: 1_000_000n,
    })

    assert.strictEqual(classicWrapper.addCount, 1)
    assert.strictEqual(binaryWrapper.addCount, 1)
    assert.strictEqual(classic.exceptionError, undefined)
    assert.strictEqual(binary.exceptionError, undefined)
    assert.strictEqual(classic.executionGasUsed, binary.executionGasUsed)
    assert.strictEqual(bytesToHex(classic.returnValue), bytesToHex(binary.returnValue))
    assert.strictEqual(bytesToHex(binary.returnValue), bytesToHex(nobleExpected))
    assert.notStrictEqual(classic.runState?.interpreter, undefined)
    assert.strictEqual(binary.runState?.interpreter, undefined)
  })
})
