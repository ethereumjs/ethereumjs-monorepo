import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import {
  BlockLevelAccessList,
  bytesToHex,
  createAddressFromString,
  hexToBytes,
  isDebugEnabled,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { encodeEIP8024PairImmediate, encodeEIP8024SingleImmediate } from '../../src/eip8024.ts'
import { EVMError } from '../../src/errors.ts'
import { createEVM } from '../../src/index.ts'
import { RETURN_TOP } from '../bytecodeHelpers.ts'

import { dumpState, enginePair, setupAccounts } from './enginePair.ts'

import type { Address, PrefixedHexString } from '@ethereumjs/util'
import type { ExecResult } from '../../src/types.ts'

const BINARY_ACTIVE = !isDebugEnabled('ethjs')
const amsterdam = () => new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })

const CALLER = createAddressFromString('0x000000000000000000000000000000000000aaaa')
const CONTRACT = createAddressFromString('0x1000000000000000000000000000000000000001')
const PEER = createAddressFromString('0x2000000000000000000000000000000000000002')
const PEER_HEX = PEER.toString().slice(2)

const hexByte = (n: number) => n.toString(16).padStart(2, '0')
const push1 = (n: number) => `60${hexByte(n)}`
const sstoreCode = (slot: number, val: number) => `${push1(val)}${push1(slot)}55`
const sloadPopCode = (slot: number) => `${push1(slot)}5450`

async function runPairCode(
  common: Common,
  code: Uint8Array,
  gasLimit = 500_000n,
  caller?: Address,
) {
  const { classic, binary } = await enginePair(common)
  const opts = { code, gasLimit, caller }
  const classicRes = await classic.runCode(opts)
  const binaryRes = await binary.runCode(opts)
  return { classic: classicRes, binary: binaryRes }
}

function assertEngineParity(classic: ExecResult, binary: ExecResult, expectBinaryEngine = true) {
  assert.strictEqual(binary.exceptionError?.error, classic.exceptionError?.error)
  assert.strictEqual(binary.executionGasUsed, classic.executionGasUsed)
  assert.strictEqual(binary.gas, classic.gas)
  assert.strictEqual(binary.gasRefund, classic.gasRefund)
  assert.strictEqual(binary.stateGasSpilled, classic.stateGasSpilled)
  assert.strictEqual(bytesToHex(binary.returnValue), bytesToHex(classic.returnValue))
  if (expectBinaryEngine && BINARY_ACTIVE) {
    assert.isUndefined(binary.runState?.interpreter, 'expected BinaryInterpreter, not fallback')
  }
}

describe('[EVM/Binary]: Amsterdam / Hegota parity', () => {
  it('EIP-8024 DUPN depth 17 matches classic and returns the 17th item', async () => {
    const common = amsterdam()
    const dup17Imm = encodeEIP8024SingleImmediate(17)
    // Push 0x42, then 16 zeros (17 items total), DUPN 17, RETURN top
    const code = hexToBytes(`0x6042${'6000'.repeat(16)}e6${hexByte(dup17Imm)}${RETURN_TOP}`)
    const { classic, binary } = await runPairCode(common, code)
    assertEngineParity(classic, binary)
    assert.isUndefined(binary.exceptionError)
    assert.strictEqual(bytesToHex(binary.returnValue), `0x${'00'.repeat(31)}42`)
  })

  it('EIP-8024 SWAPN (depth 20) and EXCHANGE (pairs 2,3 and 1,20) match classic', async () => {
    const common = amsterdam()
    // Push 0xaa, 19 zeros, 0xbb (21 items); SWAPN 20 brings 0xaa to top
    const swapImm = encodeEIP8024SingleImmediate(20)
    const swapCode = hexToBytes(`0x60aa${'6000'.repeat(19)}60bbe7${hexByte(swapImm)}${RETURN_TOP}`)
    const { classic: c1, binary: b1 } = await runPairCode(common, swapCode)
    assertEngineParity(c1, b1)
    assert.isUndefined(b1.exceptionError)
    assert.strictEqual(bytesToHex(b1.returnValue), `0x${'00'.repeat(31)}aa`)

    // Stack bottom->top: 0x11, 0x22, 0x33, 0x44; EXCHANGE(2,3) swaps 0x22 and 0x11; POP x2 -> 0x11
    const exchSmall = encodeEIP8024PairImmediate(2, 3)
    const { classic: c2, binary: b2 } = await runPairCode(
      common,
      hexToBytes(`0x6011602260336044e8${hexByte(exchSmall)}5050${RETURN_TOP}`),
    )
    assertEngineParity(c2, b2)
    assert.isUndefined(b2.exceptionError)
    assert.strictEqual(bytesToHex(b2.returnValue), `0x${'00'.repeat(31)}11`)

    // Deep pair (1, 20): bottom 0x77, 19 zeros, top 0x88 -> swap index 19 with index 0, POP -> 0x77
    const exchDeep = encodeEIP8024PairImmediate(1, 20)
    const { classic: c3, binary: b3 } = await runPairCode(
      common,
      hexToBytes(`0x6077${'6000'.repeat(19)}6088e8${hexByte(exchDeep)}50${RETURN_TOP}`),
    )
    assertEngineParity(c3, b3)
    assert.isUndefined(b3.exceptionError)
    assert.strictEqual(bytesToHex(b3.returnValue), `0x${'00'.repeat(31)}77`)
  })

  it('EIP-8024 invalid immediate, stack underflow, and DUPN stack overflow match classic', async () => {
    const common = amsterdam()
    // Invalid immediate bytes (0x5b..0x7f) halt INVALID_OPCODE after paying base fee
    for (const hex of ['0xe65b', '0xe77f', '0xe85b'] as const) {
      const { classic, binary } = await runPairCode(common, hexToBytes(hex), 50_000n)
      assertEngineParity(classic, binary)
      assert.strictEqual(binary.exceptionError?.error, EVMError.errorMessages.INVALID_OPCODE)
    }

    // Stack underflow on DUPN / SWAPN / EXCHANGE
    const dup17 = hexByte(encodeEIP8024SingleImmediate(17))
    const exch12 = hexByte(encodeEIP8024PairImmediate(1, 2))
    for (const hex of [
      `0x6001e6${dup17}`,
      `0x6001e7${dup17}`,
      `0x6001e8${exch12}`,
    ] as PrefixedHexString[]) {
      const { classic, binary } = await runPairCode(common, hexToBytes(hex), 50_000n)
      assertEngineParity(classic, binary)
      assert.strictEqual(binary.exceptionError?.error, EVMError.errorMessages.STACK_UNDERFLOW)
    }

    // DUPN stack overflow (1024 items via PUSH0 x1024, then DUPN 17)
    const overflowCode = hexToBytes(`0x${'5f'.repeat(1024)}e6${dup17}`)
    const { classic, binary } = await runPairCode(common, overflowCode, 500_000n)
    assertEngineParity(classic, binary)
    assert.strictEqual(binary.exceptionError?.error, EVMError.errorMessages.STACK_OVERFLOW)
  })

  it('EIP-8038 cold and warm BALANCE / EXTCODE* / SLOAD and code-reading surcharge match classic', async () => {
    const common = amsterdam()
    const peerCode = hexToBytes('0x600a600b01')

    const runOne = async (codeHex: PrefixedHexString) => {
      const { classic, binary } = await enginePair(common)
      const setup = [
        { address: CALLER, balance: 10n ** 18n },
        {
          address: CONTRACT,
          balance: 10n ** 18n,
          code: hexToBytes(codeHex),
          storage: [[1n, 42n]] as [bigint, bigint][],
        },
        { address: PEER, balance: 77n, code: peerCode },
      ]
      await setupAccounts(classic, setup)
      await setupAccounts(binary, setup)
      const opts = { to: CONTRACT, caller: CALLER, gasLimit: 200_000n }
      const c = (await classic.runCall(opts)).execResult
      const b = (await binary.runCall(opts)).execResult
      assertEngineParity(c, b)
      assert.isUndefined(b.exceptionError)
      return b.executionGasUsed
    }

    // Cold + warm pair for each opcode
    const balGas = await runOne(`0x73${PEER_HEX}315073${PEER_HEX}315000`)
    const sizeGas = await runOne(`0x73${PEER_HEX}3b5073${PEER_HEX}3b5000`)
    const hashGas = await runOne(`0x73${PEER_HEX}3f5073${PEER_HEX}3f5000`)
    // EXTCODECOPY zero-length (no mem expansion or copy cost) cold + warm
    const copy0Gas = await runOne(`0x60006000600073${PEER_HEX}3c60006000600073${PEER_HEX}3c00`)
    // EXTCODECOPY non-zero length cold + warm
    await runOne(`0x60046000600073${PEER_HEX}3c60046000600073${PEER_HEX}3c00`)
    // SLOAD cold + warm
    await runOne(`0x${sloadPopCode(1)}${sloadPopCode(1)}00`)

    // EIP-8038 adds warmStorageReadGas (100) per call on EXTCODESIZE / EXTCODECOPY only
    assert.strictEqual(hashGas, balGas)
    assert.strictEqual(sizeGas - balGas, 200n)
    // copy0 has 6 extra PUSH1 (18 gas) and 2 fewer POP (4 gas) -> +14 base delta plus +200 surcharge
    assert.strictEqual(copy0Gas - balGas, 214n)
  })

  it('EIP-8038 SSTORE transitions, refunds, gate OOG, and post-gate OOG match classic', async () => {
    const common = amsterdam()
    // Pre-seeded slot 1 = 5n; slot 2 = 0n (absent)
    // - slot 2: first write (0->1), dirty write (1->2), restore (2->0), noop (0->0)
    // - slot 1: clear (5->0), recreate (0->7), restore (7->5), noop (5->5)
    const sequence = hexToBytes(
      `0x${sstoreCode(2, 1)}${sstoreCode(2, 2)}${sstoreCode(2, 0)}${sstoreCode(2, 0)}${sstoreCode(1, 0)}${sstoreCode(1, 7)}${sstoreCode(1, 5)}${sstoreCode(1, 5)}00`,
    )
    const { classic, binary } = await enginePair(common)
    const setup = [
      { address: CALLER, balance: 10n ** 18n },
      {
        address: CONTRACT,
        balance: 10n ** 18n,
        code: sequence,
        storage: [[1n, 5n]] as [bigint, bigint][],
      },
    ]
    await setupAccounts(classic, setup)
    await setupAccounts(binary, setup)
    const opts = { to: CONTRACT, caller: CALLER, gasLimit: 500_000n }
    const c = (await classic.runCall(opts)).execResult
    const b = (await binary.runCall(opts)).execResult
    assertEngineParity(c, b)
    assert.isUndefined(b.exceptionError)
    assert.deepEqual(
      await dumpState(binary, [CONTRACT], [1n, 2n]),
      await dumpState(classic, [CONTRACT], [1n, 2n]),
    )

    // Gate OOG (gasLeft < 2301) vs post-gate charge OOG (gasLeft >= 2301 but < access + write)
    for (const gasLimit of [2_300n, 5_000n]) {
      const classicBal = new BlockLevelAccessList()
      const binaryBal = new BlockLevelAccessList()
      const classicEvm = await createEVM({
        common: common.copy(),
        binary: false,
        blockLevelAccessList: classicBal,
      })
      const binaryEvm = await createEVM({
        common: common.copy(),
        binary: true,
        blockLevelAccessList: binaryBal,
      })
      const code = hexToBytes(`0x${sstoreCode(9, 1)}00`)
      await setupAccounts(classicEvm, [
        { address: CALLER, balance: 10n ** 18n },
        { address: CONTRACT, balance: 10n ** 18n, code },
      ])
      await setupAccounts(binaryEvm, [
        { address: CALLER, balance: 10n ** 18n },
        { address: CONTRACT, balance: 10n ** 18n, code },
      ])
      const rc = (await classicEvm.runCall({ to: CONTRACT, caller: CALLER, gasLimit })).execResult
      const rb = (await binaryEvm.runCall({ to: CONTRACT, caller: CALLER, gasLimit })).execResult
      assertEngineParity(rc, rb)
      assert.strictEqual(rb.exceptionError?.error, EVMError.errorMessages.OUT_OF_GAS)
      assert.strictEqual(bytesToHex(binaryBal.serialize()), bytesToHex(classicBal.serialize()))
    }
  })

  it('EIP-8037 SSTORE state-gas spill, clear credit, and delegated CALL spill sync match classic', async () => {
    const common = amsterdam()
    // 1) Reservoir = 0n: SSTORE(1, 1) + SSTORE(2, 1) spill from gasLeft; SSTORE(1, 0) credits spill back
    {
      const { classic, binary } = await enginePair(common)
      const code = hexToBytes(`0x${sstoreCode(1, 1)}${sstoreCode(2, 1)}${sstoreCode(1, 0)}00`)
      const setup = [
        { address: CALLER, balance: 10n ** 18n },
        { address: CONTRACT, balance: 10n ** 18n, code },
      ]
      await setupAccounts(classic, setup)
      await setupAccounts(binary, setup)
      const opts = { to: CONTRACT, caller: CALLER, gasLimit: 500_000n }
      const c = (await classic.runCall(opts)).execResult
      const b = (await binary.runCall(opts)).execResult
      assertEngineParity(c, b)
      assert.isUndefined(b.exceptionError)
      assert.isTrue((b.stateGasSpilled ?? 0n) > 0n, 'expected non-zero stateGasSpilled')
      assert.strictEqual(binary.stateGasReservoir, classic.stateGasReservoir)
      assert.strictEqual(binary.executionStateGasUsed, classic.executionStateGasUsed)
      assert.strictEqual(
        binary.createdAccountStateGas.get(CONTRACT.toString()),
        classic.createdAccountStateGas.get(CONTRACT.toString()),
      )
    }

    // 2) Binary SSTORE spills, then delegated CALL executes child SSTORE + clear (cross-frame spill sync)
    {
      const { classic, binary } = await enginePair(common)
      const calleeCode = hexToBytes(`0x${sstoreCode(1, 1)}${sstoreCode(1, 0)}00`)
      // Parent: SSTORE(1, 1) [spills], then CALL(200_000, PEER, 0, 0, 0, 0, 0), POP, STOP
      const parentCode = hexToBytes(
        `0x${sstoreCode(1, 1)}6000600060006000600073${PEER_HEX}62030d40f15000`,
      )
      const setup = [
        { address: CALLER, balance: 10n ** 18n },
        { address: CONTRACT, balance: 10n ** 18n, code: parentCode },
        { address: PEER, balance: 1n, code: calleeCode },
      ]
      await setupAccounts(classic, setup)
      await setupAccounts(binary, setup)
      const opts = { to: CONTRACT, caller: CALLER, gasLimit: 500_000n }
      const c = (await classic.runCall(opts)).execResult
      const b = (await binary.runCall(opts)).execResult
      assertEngineParity(c, b)
      assert.isUndefined(b.exceptionError)
      assert.strictEqual(binary.stateGasReservoir, classic.stateGasReservoir)
      assert.strictEqual(binary.executionStateGasUsed, classic.executionStateGasUsed)
      assert.strictEqual(
        binary.createdAccountStateGas.get(CONTRACT.toString()),
        classic.createdAccountStateGas.get(CONTRACT.toString()),
      )
    }
  })

  it('EIP-7928 BAL records address accesses, reads, real writes, and no-op writes identically to classic', async () => {
    const common = amsterdam()
    const classicBalList = new BlockLevelAccessList()
    const binaryBalList = new BlockLevelAccessList()
    classicBalList.blockAccessIndex = 1
    binaryBalList.blockAccessIndex = 1
    const classic = await createEVM({
      common: common.copy(),
      binary: false,
      blockLevelAccessList: classicBalList,
    })
    const binary = await createEVM({
      common: common.copy(),
      binary: true,
      blockLevelAccessList: binaryBalList,
    })

    const peerCode = hexToBytes('0x6001600201')
    // BALANCE(PEER), EXTCODESIZE(PEER), EXTCODEHASH(PEER), EXTCODECOPY(PEER, 0, 0, 2),
    // SLOAD(1) [read], SSTORE(2, 99) [real write], SSTORE(3, 5) [no-op -> read],
    // SSTORE(4, 1) then SSTORE(4, 0) [restored to original 0 -> read]
    const contractCode = hexToBytes(
      `0x73${PEER_HEX}315073${PEER_HEX}3b5073${PEER_HEX}3f5060026000600073${PEER_HEX}3c${sloadPopCode(1)}${sstoreCode(2, 99)}${sstoreCode(3, 5)}${sstoreCode(4, 1)}${sstoreCode(4, 0)}00`,
    )
    const setup = [
      { address: CALLER, balance: 10n ** 18n },
      {
        address: CONTRACT,
        balance: 10n ** 18n,
        code: contractCode,
        storage: [
          [1n, 10n],
          [3n, 5n],
        ] as [bigint, bigint][],
      },
      { address: PEER, balance: 50n, code: peerCode },
    ]
    await setupAccounts(classic, setup)
    await setupAccounts(binary, setup)

    const opts = { to: CONTRACT, caller: CALLER, gasLimit: 500_000n }
    const c = (await classic.runCall(opts)).execResult
    const b = (await binary.runCall(opts)).execResult
    assertEngineParity(c, b)
    assert.isUndefined(b.exceptionError)

    const classicBal = classicBalList.toJSON()
    const binaryBal = binaryBalList.toJSON()
    assert.isAbove(binaryBal.length, 0)
    assert.deepEqual(binaryBal, classicBal)
    assert.strictEqual(
      bytesToHex(binaryBalList.serialize()),
      bytesToHex(classicBalList.serialize()),
    )
  })

  it('EIP-7708 value-bearing CALL logs match classic with binary parent frame', async () => {
    const common = amsterdam()
    const { classic, binary } = await enginePair(common)
    // CALL(gas=50000, addr=PEER, value=100, 0, 0, 0, 0), POP, STOP
    const callCode = hexToBytes(`0x6000600060006000606473${PEER_HEX}61c350f15000`)
    const setup = [
      { address: CALLER, balance: 10n ** 18n },
      { address: CONTRACT, balance: 10n ** 18n, code: callCode },
      { address: PEER, balance: 1n, code: hexToBytes('0x00') },
    ]
    await setupAccounts(classic, setup)
    await setupAccounts(binary, setup)
    const opts = { to: CONTRACT, caller: CALLER, gasLimit: 500_000n }
    const c = (await classic.runCall(opts)).execResult
    const b = (await binary.runCall(opts)).execResult
    assertEngineParity(c, b)
    assert.isUndefined(b.exceptionError)
    assert.strictEqual(b.logs?.length, 1, 'expected EIP-7708 value transfer log')
    assert.deepEqual(b.logs, c.logs)
  })

  it('EIP-8246 / EIP-7708 SELFDESTRUCT logs match classic with binary parent frame', async () => {
    const common = amsterdam()
    const { classic, binary } = await enginePair(common)
    // PUSH20 PEER, SELFDESTRUCT
    const sdCode = hexToBytes(`0x73${PEER_HEX}ff`)
    const setup = [
      { address: CALLER, balance: 10n ** 18n },
      { address: CONTRACT, balance: 1_000n, code: sdCode },
      { address: PEER, balance: 1n },
    ]
    await setupAccounts(classic, setup)
    await setupAccounts(binary, setup)
    const opts = { to: CONTRACT, caller: CALLER, gasLimit: 500_000n }
    const c = (await classic.runCall(opts)).execResult
    const b = (await binary.runCall(opts)).execResult
    assertEngineParity(c, b)
    assert.isUndefined(b.exceptionError)
    assert.strictEqual(b.logs?.length, 1, 'expected SELFDESTRUCT transfer log')
    assert.deepEqual(b.logs, c.logs)
  })

  it('Amsterdam/Hegota forks and standalone EIPs run on BinaryInterpreter (0 fallback bypasses)', async () => {
    const stop = hexToBytes('0x00')
    for (const hardfork of [Hardfork.Amsterdam, Hardfork.Hegota] as const) {
      const { classic, binary } = await enginePair(new Common({ chain: Mainnet, hardfork }))
      const c = await classic.runCode({ code: stop, gasLimit: 21_000n })
      const b = await binary.runCode({ code: stop, gasLimit: 21_000n })
      assertEngineParity(c, b)
    }

    // EIPs whose minimumHardfork permits standalone activation on Osaka
    for (const eip of [7708, 7928] as const) {
      const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
      common.setEIPs([eip])
      const { classic, binary } = await enginePair(common)
      const c = await classic.runCode({ code: stop, gasLimit: 21_000n })
      const b = await binary.runCode({ code: stop, gasLimit: 21_000n })
      assertEngineParity(c, b)
    }
  })
})
