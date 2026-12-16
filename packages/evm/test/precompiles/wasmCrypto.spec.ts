import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import {
  bytesToHex,
  bytesToUnprefixedHex,
  createAddressFromString,
  hexToBytes,
  setLengthLeft,
  utf8ToBytes,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { waitReady } from '@polkadot/wasm-crypto'
import { assert, beforeAll, describe, it } from 'vitest'

import { wasmCustomCrypto } from '../../benchmarks/wasmCustomCrypto.ts'
import { createEVM, getActivePrecompiles } from '../../src/index.ts'
import { precompile02 } from '../../src/precompiles/02-sha256.ts'
import { pushBigInt as p } from '../bytecodeHelpers.ts'

import type { Address } from '@ethereumjs/util'
import type { EVM } from '../../src/evm.ts'

const p20 = (address: Address) => `73${address.toString().slice(2)}`

function staticPrecompileProgram(to: Address, inLen: number, outLen: number): Uint8Array {
  const hex =
    `${p(BigInt(inLen))}${p(0n)}${p(0n)}37` +
    `${p(BigInt(outLen))}${p(BigInt(inLen))}${p(BigInt(inLen))}${p(0n)}${p20(to)}${p(500_000n)}fa` +
    `${p(BigInt(outLen))}${p(BigInt(inLen))}f3`
  return hexToBytes(`0x${hex}`)
}

const ECRECOVER_ADDR = createAddressFromString('0x0000000000000000000000000000000000000001')
const SHA256_ADDR = createAddressFromString('0x0000000000000000000000000000000000000002')

const KECCAK_CODE = hexToBytes(`0x7f${'ab'.repeat(32)}20${'50'.repeat(8)}`)
const SHA256_INPUT = hexToBytes(`0x${'ab'.repeat(32)}`)

describe('[EVM/Precompile]: customCrypto WASM backend (EVM)', () => {
  beforeAll(async () => {
    await waitReady()
  })

  it('KECCAK256 opcode matches noble', async () => {
    const nobleCommon = new Common({ chain: Mainnet, hardfork: Hardfork.Prague })
    const wasmCommon = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Prague,
      customCrypto: await wasmCustomCrypto(),
    })

    const nobleEvm = await createEVM({ common: nobleCommon })
    const wasmEvm = await createEVM({ common: wasmCommon })

    const nobleResult = await nobleEvm.runCode!({ code: KECCAK_CODE, gasLimit: BigInt(1_000_000) })
    const wasmResult = await wasmEvm.runCode!({ code: KECCAK_CODE, gasLimit: BigInt(1_000_000) })

    assert.strictEqual(
      bytesToHex(wasmResult.returnValue),
      bytesToHex(nobleResult.returnValue),
      'stack top after KECCAK256',
    )
  })

  it('ECRECOVER precompile matches noble', async () => {
    const prefix = bytesToUnprefixedHex(utf8ToBytes('\x19Ethereum Signed Message:\n32'))
    const hash = '852daa74cc3c31fe64542bb9b8764cfb91cc30f9acf9389071ffb44a9eefde46'
    const v = '000000000000000000000000000000000000000000000000000000000000001b'
    const r = 'b814eaab5953337fed2cf504a5b887cddd65a54b7429d7b191ff1331ca0726b1'
    const s = '264de2660d307112075c15f08ba9c25c9a0cc6f8119aff3e7efb0a942773abb0'
    const expectedAddress = '0xa6fb229e9b0a4e4ef52ea6991adcfc59207c7711'

    const nobleCommon = new Common({ chain: Mainnet, hardfork: Hardfork.Petersburg })
    const wasmCommon = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Petersburg,
      customCrypto: await wasmCustomCrypto(),
    })

    const nobleEvm = await createEVM({ common: nobleCommon })
    const wasmEvm = await createEVM({ common: wasmCommon })
    const ecrecover = getActivePrecompiles(nobleCommon).get(
      '0000000000000000000000000000000000000001',
    )!

    const prefixedMessage = bytesToUnprefixedHex(keccak_256(hexToBytes(`0x${prefix}${hash}`)))
    const data = hexToBytes(`0x${prefixedMessage}${v}${r}${s}`)

    const nobleResult = await ecrecover({
      data,
      gasLimit: BigInt(0xffff),
      common: nobleCommon,
      _EVM: nobleEvm as EVM,
    })
    const wasmResult = await ecrecover({
      data,
      gasLimit: BigInt(0xffff),
      common: wasmCommon,
      _EVM: wasmEvm as EVM,
    })

    assert.strictEqual(
      bytesToHex(wasmResult.returnValue.slice(-20)),
      bytesToHex(nobleResult.returnValue.slice(-20)),
    )
    assert.strictEqual(bytesToHex(wasmResult.returnValue.slice(-20)), expectedAddress)
  })

  it('SHA256 precompile matches noble', async () => {
    const nobleCommon = new Common({ chain: Mainnet, hardfork: Hardfork.Petersburg })
    const wasmCommon = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Petersburg,
      customCrypto: await wasmCustomCrypto(),
    })

    const nobleEvm = await createEVM({ common: nobleCommon })
    const wasmEvm = await createEVM({ common: wasmCommon })

    const nobleResult = precompile02({
      data: SHA256_INPUT,
      gasLimit: BigInt(0xffff),
      common: nobleCommon,
      _EVM: nobleEvm as EVM,
    })
    const wasmResult = precompile02({
      data: SHA256_INPUT,
      gasLimit: BigInt(0xffff),
      common: wasmCommon,
      _EVM: wasmEvm as EVM,
    })

    assert.strictEqual(bytesToHex(wasmResult.returnValue), bytesToHex(nobleResult.returnValue))
  })
})

const KECCAK256_OPCODE_PROGRAM = hexToBytes('0x6001600052602060002060005260206000f3')
const ECRECOVER_CALL_PROGRAM = staticPrecompileProgram(ECRECOVER_ADDR, 0x80, 0x20)
const SHA256_CALL_PROGRAM = staticPrecompileProgram(SHA256_ADDR, 0x20, 0x20)

describe('[EVM/Precompile]: customCrypto WASM backend on BinaryInterpreter', () => {
  it('KECCAK256 opcode matches on BinaryInterpreter', async () => {
    const baseCrypto = await wasmCustomCrypto()
    let classicKeccakCalls = 0
    let binaryKeccakCalls = 0
    const classicCommon = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Prague,
      customCrypto: {
        ...baseCrypto,
        keccak256: (msg) => {
          classicKeccakCalls++
          return baseCrypto.keccak256!(msg)
        },
      },
    })
    const binaryCommon = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Prague,
      customCrypto: {
        ...baseCrypto,
        keccak256: (msg) => {
          binaryKeccakCalls++
          return baseCrypto.keccak256!(msg)
        },
      },
    })
    const classicEvm = await createEVM({ common: classicCommon })
    const binaryEvm = await createEVM({ common: binaryCommon, binary: true })
    const expected = keccak_256(setLengthLeft(hexToBytes('0x01'), 32))

    const classic = await classicEvm.runCode!({
      code: KECCAK256_OPCODE_PROGRAM,
      gasLimit: 1_000_000n,
    })
    const binary = await binaryEvm.runCode!({
      code: KECCAK256_OPCODE_PROGRAM,
      gasLimit: 1_000_000n,
    })

    assert.isAbove(classicKeccakCalls, 0, 'classic must call customCrypto.keccak256')
    assert.isAbove(binaryKeccakCalls, 0, 'binary must call customCrypto.keccak256')
    assert.strictEqual(classic.exceptionError, undefined)
    assert.strictEqual(binary.exceptionError, undefined)
    assert.strictEqual(classic.executionGasUsed, binary.executionGasUsed)
    assert.strictEqual(bytesToHex(classic.returnValue), bytesToHex(binary.returnValue))
    assert.strictEqual(bytesToHex(binary.returnValue), bytesToHex(expected))
    assert.notStrictEqual(classic.runState?.interpreter, undefined)
    assert.strictEqual(binary.runState?.interpreter, undefined)
  })

  it('ECRECOVER matches on BinaryInterpreter', async () => {
    const prefix = bytesToUnprefixedHex(utf8ToBytes('\x19Ethereum Signed Message:\n32'))
    const hash = '852daa74cc3c31fe64542bb9b8764cfb91cc30f9acf9389071ffb44a9eefde46'
    const v = '000000000000000000000000000000000000000000000000000000000000001b'
    const r = 'b814eaab5953337fed2cf504a5b887cddd65a54b7429d7b191ff1331ca0726b1'
    const s = '264de2660d307112075c15f08ba9c25c9a0cc6f8119aff3e7efb0a942773abb0'
    const expectedAddress = '0xa6fb229e9b0a4e4ef52ea6991adcfc59207c7711'

    const baseCrypto = await wasmCustomCrypto()
    let classicEcrecoverCalls = 0
    let binaryEcrecoverCalls = 0
    const classicCommon = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Prague,
      customCrypto: {
        ...baseCrypto,
        ecrecover: (...args) => {
          classicEcrecoverCalls++
          return baseCrypto.ecrecover!(...args)
        },
      },
    })
    const binaryCommon = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Prague,
      customCrypto: {
        ...baseCrypto,
        ecrecover: (...args) => {
          binaryEcrecoverCalls++
          return baseCrypto.ecrecover!(...args)
        },
      },
    })
    const classicEvm = await createEVM({ common: classicCommon })
    const binaryEvm = await createEVM({ common: binaryCommon, binary: true })

    const prefixedMessage = bytesToUnprefixedHex(keccak_256(hexToBytes(`0x${prefix}${hash}`)))
    const data = hexToBytes(`0x${prefixedMessage}${v}${r}${s}`)

    const classic = await classicEvm.runCode!({
      code: ECRECOVER_CALL_PROGRAM,
      data,
      gasLimit: 1_000_000n,
    })
    const binary = await binaryEvm.runCode!({
      code: ECRECOVER_CALL_PROGRAM,
      data,
      gasLimit: 1_000_000n,
    })

    assert.strictEqual(classicEcrecoverCalls, 1)
    assert.strictEqual(binaryEcrecoverCalls, 1)
    assert.strictEqual(classic.exceptionError, undefined)
    assert.strictEqual(binary.exceptionError, undefined)
    assert.strictEqual(classic.executionGasUsed, binary.executionGasUsed)
    assert.strictEqual(bytesToHex(classic.returnValue), bytesToHex(binary.returnValue))
    assert.strictEqual(bytesToHex(binary.returnValue.slice(-20)), expectedAddress)
    assert.notStrictEqual(classic.runState?.interpreter, undefined)
    assert.strictEqual(binary.runState?.interpreter, undefined)
  })

  it('SHA256 matches on BinaryInterpreter', async () => {
    const baseCrypto = await wasmCustomCrypto()
    let classicSha256Calls = 0
    let binarySha256Calls = 0
    const classicCommon = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Prague,
      customCrypto: {
        ...baseCrypto,
        sha256: (msg) => {
          classicSha256Calls++
          return baseCrypto.sha256!(msg)
        },
      },
    })
    const binaryCommon = new Common({
      chain: Mainnet,
      hardfork: Hardfork.Prague,
      customCrypto: {
        ...baseCrypto,
        sha256: (msg) => {
          binarySha256Calls++
          return baseCrypto.sha256!(msg)
        },
      },
    })
    const classicEvm = await createEVM({ common: classicCommon })
    const binaryEvm = await createEVM({ common: binaryCommon, binary: true })

    const classic = await classicEvm.runCode!({
      code: SHA256_CALL_PROGRAM,
      data: SHA256_INPUT,
      gasLimit: 1_000_000n,
    })
    const binary = await binaryEvm.runCode!({
      code: SHA256_CALL_PROGRAM,
      data: SHA256_INPUT,
      gasLimit: 1_000_000n,
    })

    assert.strictEqual(classicSha256Calls, 1)
    assert.strictEqual(binarySha256Calls, 1)
    assert.strictEqual(classic.exceptionError, undefined)
    assert.strictEqual(binary.exceptionError, undefined)
    assert.strictEqual(classic.executionGasUsed, binary.executionGasUsed)
    assert.strictEqual(bytesToHex(classic.returnValue), bytesToHex(binary.returnValue))
    assert.strictEqual(
      bytesToHex(binary.returnValue),
      bytesToHex(
        precompile02({
          data: SHA256_INPUT,
          gasLimit: 0xffffn,
          common: classicCommon,
          _EVM: classicEvm as EVM,
        }).returnValue,
      ),
    )
    assert.notStrictEqual(classic.runState?.interpreter, undefined)
    assert.strictEqual(binary.runState?.interpreter, undefined)
  })
})
