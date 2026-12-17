import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import {
  bytesToHex,
  concatBytes,
  createAddressFromString,
  hexToBytes,
  setLengthLeft,
  setLengthRight,
} from '@ethereumjs/util'
import { initRustBN } from 'rustbn-wasm'
import { assert, beforeAll, describe, it } from 'vitest'

import { createEVM } from '../../src/index.ts'
import { NobleBN254, RustBN254 } from '../../src/precompiles/bn254/index.ts'
import { pushBigInt as p } from '../bytecodeHelpers.ts'

import type { Address } from '@ethereumjs/util'
import type { EVMBN254Interface } from '../../src/types.ts'

const p20 = (address: Address) => `73${address.toString().slice(2)}`

function staticPrecompileProgram(to: Address, inLen: number, outLen: number): Uint8Array {
  // Write STATICCALL return data at non-overlapping offset `inLen` so a silent
  // no-op can never echo input bytes; RETURN the `outLen` bytes written there.
  const hex =
    `${p(BigInt(inLen))}${p(0n)}${p(0n)}37` +
    `${p(BigInt(outLen))}${p(BigInt(inLen))}${p(BigInt(inLen))}${p(0n)}${p20(to)}${p(500_000n)}fa` +
    `${p(BigInt(outLen))}${p(BigInt(inLen))}f3`
  return hexToBytes(`0x${hex}`)
}

const BN254_ADD_ADDR = createAddressFromString('0x0000000000000000000000000000000000000006')
const BN254_ADD_CALL_PROGRAM = staticPrecompileProgram(BN254_ADD_ADDR, 0x80, 0x40)
// Non-zero BN254 G1 generator point (1, 2) added to itself -> non-zero 64-byte point 2*G1.
const G1_GENERATOR = concatBytes(
  setLengthLeft(hexToBytes('0x01'), 32),
  setLengthLeft(hexToBytes('0x02'), 32),
)
const BN254_G1_ADD_INPUT = concatBytes(G1_GENERATOR, G1_GENERATOR)

describe('[EVM/Precompile]: bN254 WASM backend', () => {
  let rustbn: Awaited<ReturnType<typeof initRustBN>>

  beforeAll(async () => {
    // rustbn-wasm keeps module-global WASM state and must only be initialized once per process.
    rustbn = await initRustBN()
  })

  it('add and mul match noble', () => {
    const noble = new NobleBN254()
    const wasm = new RustBN254(rustbn)

    const addInput = setLengthRight(new Uint8Array(0), 128)
    assert.deepEqual(wasm.add(addInput), noble.add(addInput))

    const mulInput = setLengthRight(new Uint8Array(0), 128)
    assert.deepEqual(wasm.mul(mulInput), noble.mul(mulInput))
  })

  it('createEVM keeps RustBN254 on classic and binary', async () => {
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
    const classicEvm = await createEVM({
      common: pragueCommon,
      bn254: classicWrapper,
      binary: false,
    })
    const binaryEvm = await createEVM({ common: pragueCommon, bn254: binaryWrapper, binary: true })
    const calldata = BN254_G1_ADD_INPUT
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
    assert.isTrue(
      binary.executionGasUsed < 10_000n,
      'STATICCALL to BN254_ADD must succeed without burning forwarded gas',
    )
    assert.strictEqual(bytesToHex(classic.returnValue), bytesToHex(binary.returnValue))
    assert.strictEqual(bytesToHex(binary.returnValue), bytesToHex(nobleExpected))
    assert.strictEqual(binary.returnValue.length, 64)
    assert.isTrue(
      binary.returnValue.some((b) => b !== 0),
      `2*G1 result must be non-zero (got ${bytesToHex(binary.returnValue)}, noble=${bytesToHex(nobleExpected)}, input=${bytesToHex(calldata)})`,
    )
    assert.notStrictEqual(classic.runState?.interpreter, undefined)
    assert.strictEqual(binary.runState?.interpreter, undefined)
  })
})
