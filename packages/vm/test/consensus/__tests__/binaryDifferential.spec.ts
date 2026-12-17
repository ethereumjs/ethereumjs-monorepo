import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBlock } from '@ethereumjs/block'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createLegacyTx } from '@ethereumjs/tx'
import {
  Account,
  bytesToHex,
  createAddressFromPrivateKey,
  createAddressFromString,
  hexToBytes,
  isDebugEnabled,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createVM } from '../../../src/constructors.ts'
import { runBlock } from '../../../src/runBlock.ts'
import { runTx } from '../../../src/runTx.ts'
import { setupPreConditions } from '../../util.ts'
import { loadEstFixtures } from '../fixtureLoader.ts'

import type { EVM } from '@ethereumjs/evm'
import type { StateTestFixtureData } from '../types.ts'

const sampleRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '../sample/fixtures')
const BINARY_ACTIVE = !isDebugEnabled('ethjs')

const PRIVATE_KEY = hexToBytes(`0x${'46'.repeat(32)}`)
const SENDER = createAddressFromPrivateKey(PRIVATE_KEY)
const CONTRACT = createAddressFromString('0x1000000000000000000000000000000000000001')
const PEER = createAddressFromString('0x2000000000000000000000000000000000000002')
const PEER_HEX = PEER.toString().slice(2)

describe('consensus binary differential', () => {
  it('Osaka sample fixture executes identically on classic and binary VMs', async () => {
    if (!BINARY_ACTIVE) {
      assert.fail('DEBUG=ethjs forces classic fallback; unset DEBUG for binary differential')
    }
    const cases = loadEstFixtures(sampleRoot, 'state_tests')
    assert.isAbove(cases.length, 0)
    const sample = cases[0]!
    assert.strictEqual(sample.fork, 'Osaka')

    const fixture = sample.data as StateTestFixtureData
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
    const classic = await createVM({ common: common.copy(), binary: false })
    const binary = await createVM({ common: common.copy(), binary: true })
    assert.strictEqual((binary.evm as EVM).binary, true)

    await setupPreConditions(classic.stateManager, { pre: fixture.pre })
    await setupPreConditions(binary.stateManager, { pre: fixture.pre })

    const secretKey = hexToBytes(fixture.transaction.secretKey as `0x${string}`)
    const tx = createLegacyTx(
      {
        nonce: BigInt(fixture.transaction.nonce ?? '0x00'),
        gasPrice: BigInt(fixture.transaction.gasPrice ?? '0x01'),
        gasLimit: BigInt(fixture.transaction.gasLimit[0]!),
        to: createAddressFromString(fixture.transaction.to!),
        value: BigInt(fixture.transaction.value[0]!),
        data: hexToBytes(fixture.transaction.data[0]! as `0x${string}`),
      },
      { common },
    ).sign(secretKey)

    const block = createBlock(
      {
        header: {
          coinbase: createAddressFromString(fixture.env.currentCoinbase),
          gasLimit: BigInt(fixture.env.currentGasLimit),
          number: BigInt(fixture.env.currentNumber),
          timestamp: BigInt(fixture.env.currentTimestamp),
          baseFeePerGas: 1n,
        },
      },
      { common },
    )

    const cRes = await runTx(classic, { tx, block, skipBalance: true, skipNonce: true })
    const bRes = await runTx(binary, { tx, block, skipBalance: true, skipNonce: true })

    assert.isUndefined(bRes.execResult.runState?.interpreter)
    assert.strictEqual(bRes.execResult.exceptionError?.error, cRes.execResult.exceptionError?.error)
    assert.strictEqual(bRes.totalGasSpent, cRes.totalGasSpent)
    assert.strictEqual(
      bytesToHex(await binary.stateManager.getStateRoot()),
      bytesToHex(await classic.stateManager.getStateRoot()),
    )
  })

  it('Amsterdam runBlock (SSTORE + value CALL) matches classic stateRoot, gasUsed, receiptsRoot, logsBloom, and BAL hash', async () => {
    if (!BINARY_ACTIVE) {
      assert.fail('DEBUG=ethjs forces classic fallback; unset DEBUG for binary differential')
    }
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
    const classic = await createVM({ common: common.copy(), binary: false })
    const binary = await createVM({ common: common.copy(), binary: true })
    assert.strictEqual((binary.evm as EVM).binary, true)

    // Contract executes SSTORE(1, 0x2a), then value-bearing CALL(50_000, PEER, 100, 0, 0, 0, 0), POP, STOP
    const contractCode = hexToBytes(`0x602a6001556000600060006000606473${PEER_HEX}61c350f15000`)
    for (const vm of [classic, binary]) {
      await vm.stateManager.putAccount(SENDER, new Account(0n, 10n ** 18n))
      await vm.stateManager.putAccount(CONTRACT, new Account(0n, 10n ** 18n))
      await vm.stateManager.putCode(CONTRACT, contractCode)
      await vm.stateManager.putAccount(PEER, new Account(0n, 1n))
      await vm.stateManager.putCode(PEER, hexToBytes('0x00'))
    }

    const tx = createLegacyTx(
      {
        nonce: 0n,
        gasPrice: 10n,
        gasLimit: 500_000n,
        to: CONTRACT,
        value: 0n,
      },
      { common },
    ).sign(PRIVATE_KEY)

    const block = createBlock(
      {
        header: {
          number: 1n,
          gasLimit: 30_000_000n,
          baseFeePerGas: 1n,
          timestamp: 1_000n,
          slotNumber: 1n,
          parentBeaconBlockRoot: new Uint8Array(32),
        },
        transactions: [tx],
        withdrawals: [],
      },
      { common },
    )

    const cBlock = await runBlock(classic, {
      block,
      generate: true,
      skipBlockValidation: true,
      setHardfork: false,
    })
    const bBlock = await runBlock(binary, {
      block,
      generate: true,
      skipBlockValidation: true,
      setHardfork: false,
    })

    assert.isUndefined(bBlock.results[0]?.execResult.exceptionError)
    assert.isUndefined(bBlock.results[0]?.execResult.runState?.interpreter)
    assert.strictEqual(bBlock.gasUsed, cBlock.gasUsed)
    assert.strictEqual(bytesToHex(bBlock.stateRoot), bytesToHex(cBlock.stateRoot))
    assert.strictEqual(bytesToHex(bBlock.receiptsRoot), bytesToHex(cBlock.receiptsRoot))
    assert.strictEqual(bytesToHex(bBlock.logsBloom), bytesToHex(cBlock.logsBloom))
    assert.isDefined(bBlock.blockLevelAccessList)
    assert.strictEqual(
      bytesToHex(bBlock.blockLevelAccessList!.hash()),
      bytesToHex(cBlock.blockLevelAccessList!.hash()),
    )
    assert.strictEqual(
      bytesToHex(bBlock.blockLevelAccessList!.serialize()),
      bytesToHex(cBlock.blockLevelAccessList!.serialize()),
    )
    assert.strictEqual(bBlock.results[0]?.execResult.logs?.length, 1)
    assert.deepEqual(bBlock.results[0]?.execResult.logs, cBlock.results[0]?.execResult.logs)
  })
})
