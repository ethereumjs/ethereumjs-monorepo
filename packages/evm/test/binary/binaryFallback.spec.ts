import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { SimpleStateManager } from '@ethereumjs/statemanager'
import { bytesToHex, hexToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createEVM } from '../../src/index.ts'
import { RETURN_TOP } from '../bytecodeHelpers.ts'

import type { EVM } from '../../src/evm.ts'
import type { AddOpcode, EVMOpts, ExecResult } from '../../src/types.ts'

/** PUSH1 1, PUSH1 1, ADD, RETURN top word */
const ADD_CODE = hexToBytes(`0x6001600101${RETURN_TOP}`)
const STOP_CODE = hexToBytes('0x00')

const NOOP_OPCODE: AddOpcode = {
  opcode: 0x0c,
  opcodeName: 'NOOP',
  baseFee: 1,
  logicFunction() {},
}

async function runPair(
  opts: Partial<EVMOpts> | (() => Partial<EVMOpts>),
  code: Uint8Array,
  gasLimit = 100_000n,
  prepare?: (evm: EVM) => void,
): Promise<{ classic: ExecResult; binary: ExecResult; binaryEvm: EVM }> {
  const makeOpts = typeof opts === 'function' ? opts : () => opts
  const common = makeOpts().common ?? new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
  const classicEvm = await createEVM({ ...makeOpts(), common: common.copy(), binary: false })
  const binaryEvm = await createEVM({ ...makeOpts(), common: common.copy(), binary: true })
  prepare?.(classicEvm)
  prepare?.(binaryEvm)
  const classic = await classicEvm.runCode({ code, gasLimit })
  const binary = await binaryEvm.runCode({ code, gasLimit })
  return { classic, binary, binaryEvm }
}

function assertClassicFallback(res: { classic: ExecResult; binary: ExecResult }): void {
  assert.isDefined(res.binary.runState?.interpreter, 'binary EVM used the classic interpreter')
  assert.strictEqual(res.binary.exceptionError?.error, res.classic.exceptionError?.error)
  assert.strictEqual(res.binary.executionGasUsed, res.classic.executionGasUsed)
  assert.strictEqual(res.binary.gas, res.classic.gas)
  assert.strictEqual(bytesToHex(res.binary.returnValue), bytesToHex(res.classic.returnValue))
}

const hasProcessEnv = typeof globalThis.process?.env === 'object'

describe('binary fallback to the classic interpreter', () => {
  it('step listener', async () => {
    const res = await runPair({}, ADD_CODE, 100_000n, (evm) => {
      evm.events.on('step', () => {})
    })
    assertClassicFallback(res)
  })

  it('profiler enabled', async () => {
    const res = await runPair({ profiler: { enabled: true } }, ADD_CODE)
    assertClassicFallback(res)
  })

  it('custom opcodes', async () => {
    const code = hexToBytes(`0x0c6001600101${RETURN_TOP}`)
    const res = await runPair({ customOpcodes: [NOOP_OPCODE] }, code)
    assertClassicFallback(res)
    assert.isUndefined(res.binary.exceptionError)
  })

  it('gas limit above Number.MAX_SAFE_INTEGER', async () => {
    const res = await runPair({}, STOP_CODE, BigInt(Number.MAX_SAFE_INTEGER) + 1n)
    assertClassicFallback(res)
  })

  it('EIP-7864 common', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka, eips: [7864] })
    const res = await runPair(() => {
      const stateManager = Object.assign(new SimpleStateManager(), {
        checkChunkWitnessPresent: async () => true,
      })
      return { common, stateManager }
    }, STOP_CODE)
    assertClassicFallback(res)
  })

  it('Amsterdam common', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
    const res = await runPair({ common }, STOP_CODE)
    if (!res.binaryEvm.DEBUG) {
      assert.isUndefined(res.binary.runState?.interpreter, 'binary interpreter ran')
    }
    assert.strictEqual(res.binary.executionGasUsed, res.classic.executionGasUsed)
  })

  it('Hegota common', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Hegota })
    const res = await runPair({ common }, STOP_CODE)
    if (!res.binaryEvm.DEBUG) {
      assert.isUndefined(res.binary.runState?.interpreter, 'binary interpreter ran')
    }
    assert.strictEqual(res.binary.executionGasUsed, res.classic.executionGasUsed)
  })

  it('binary engine runs when no fallback applies', async () => {
    const res = await runPair({}, ADD_CODE)
    if (!res.binaryEvm.DEBUG) {
      assert.isUndefined(res.binary.runState?.interpreter, 'binary interpreter ran')
    }
    assert.strictEqual(res.binary.executionGasUsed, res.classic.executionGasUsed)
    assert.strictEqual(bytesToHex(res.binary.returnValue), bytesToHex(res.classic.returnValue))
  })
})

describe.skipIf(!hasProcessEnv)('binary fallback with DEBUG=ethjs', () => {
  it('DEBUG', async () => {
    const env = globalThis.process.env
    const previous = env.DEBUG
    env.DEBUG = 'ethjs'
    try {
      const res = await runPair({}, ADD_CODE)
      assert.isTrue(res.binaryEvm.DEBUG)
      assertClassicFallback(res)
    } finally {
      if (previous === undefined) delete env.DEBUG
      else env.DEBUG = previous
    }
  })

  it('BINARY_EVM env enables binary when opts.binary is unset and respects binary: false', async () => {
    const env = globalThis.process.env
    const previous = env.BINARY_EVM
    env.BINARY_EVM = '1'
    try {
      const fromEnv = await createEVM()
      assert.strictEqual(fromEnv.binary, true)
      const forcedClassic = await createEVM({ binary: false })
      assert.strictEqual(forcedClassic.binary, false)
    } finally {
      if (previous === undefined) delete env.BINARY_EVM
      else env.BINARY_EVM = previous
    }
  })
})
