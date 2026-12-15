import assert from 'node:assert/strict'
/**
 * This file is deprecated.
 *
 * The new runner in executionSpecBlockchain.test.ts will become the main
 * entry point for blockchain tests.
 *
 * If you discover functionality here which is still missing in the new runner,
 * please open a PR against executionSpecBlockchain.test.ts.
 *
 * PLEASE DO NOT COPY LARGER PARTS OF THE CODE TO THE NEW RUNNER BUT RE-IMPLEMENT
 * (USE COMMON SENSE).
 */
import { createBlock, createBlockFromRLP } from '@ethereumjs/block'
import { EthashConsensus, createBlockchain } from '@ethereumjs/blockchain'
import { ConsensusAlgorithm } from '@ethereumjs/common'
import { Ethash } from '@ethereumjs/ethash'
import { MerklePatriciaTrie } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import { Caches, MerkleStateManager } from '@ethereumjs/statemanager'
import { createTxFromRLP } from '@ethereumjs/tx'
import {
  MapDB,
  bytesToBigInt,
  bytesToHex,
  hexToBytes,
  isHexString,
  stripHexPrefix,
} from '@ethereumjs/util'

import { buildBlock, createVM, runBlock } from '../../../src/index.ts'
import { setupPreConditions, verifyPostConditions } from '../../util.ts'

import type { Block } from '@ethereumjs/block'
import type { Blockchain, ConsensusDict } from '@ethereumjs/blockchain'
import type { Common, StateManagerInterface } from '@ethereumjs/common'
import type { PrefixedHexString } from '@ethereumjs/util'

function logComment(t: typeof assert, message: string): void {
  console.log(`[TEST] ${message}`)
}

function incrementCount(options: any) {
  options.testCount = (options.testCount ?? 0) + 1
}

function formatBlockHeader(data: any) {
  const formatted: any = {}
  for (const [key, value] of Object.entries(data) as [string, string][]) {
    formatted[key] = isHexString(value) ? value : BigInt(value)
  }
  return formatted
}

export async function runBlockchainTest(options: any, testData: any) {
  // ensure that the test data is the right fork data
  if (testData.network !== options.forkConfigTestSuite) {
    logComment(assert, `skipping test: no data available for ${options.forkConfigTestSuite}`)
    return
  }

  // fix for BlockchainTests/GeneralStateTests/stRandom/*
  testData.lastblockhash = stripHexPrefix(testData.lastblockhash)

  let common = options.common.copy() as Common
  common.setHardforkBy({ blockNumber: 0 })

  let cacheDB = new MapDB()
  let stateTree: MerklePatriciaTrie
  let stateManager: StateManagerInterface

  stateTree = new MerklePatriciaTrie({ useKeyHashing: true, common })
  stateManager = new MerkleStateManager({
    caches: new Caches(),
    trie: stateTree,
    common,
  })

  let validatePow = false
  // Only run with block validation when sealEngine present in test file
  // and being set to Ethash PoW validation
  if (testData.sealEngine === 'Ethash') {
    if (common.consensusAlgorithm() !== ConsensusAlgorithm.Ethash) {
      // Return early - test is filtered in blockchain.spec.ts
      return
    }
    validatePow = true
  }

  // create and add genesis block
  const header = formatBlockHeader(testData.genesisBlockHeader)
  const withdrawals = common.isActivatedEIP(4895) ? [] : undefined
  const blockData = { header, withdrawals }
  const genesisBlock = createBlock(blockData, { common })

  if (typeof testData.genesisRLP === 'string') {
    const rlp = hexToBytes(testData.genesisRLP)
    assert.deepEqual(genesisBlock.serialize(), rlp, 'correct genesis RLP')
    incrementCount(options)
  }

  const consensusDict: ConsensusDict = {}
  consensusDict[ConsensusAlgorithm.Ethash] = new EthashConsensus(new Ethash())
  let blockchain = await createBlockchain({
    common,
    validateBlocks: true,
    validateConsensus: validatePow,
    consensusDict,
    genesisBlock,
  })

  if (validatePow) {
    ;(blockchain.consensus as EthashConsensus)._ethash!.cacheDB = cacheDB
  }

  const evmOpts = {
    bls: options.bls,
    bn254: options.bn254,
  }
  let vm = await createVM({
    stateManager,
    blockchain,
    common,
    setHardfork: true,
    evmOpts,
    binary: options.binary === true,
    profilerOpts: {
      reportAfterBlock: options.profile,
    },
  })

  // set up pre-state
  await setupPreConditions(vm.stateManager, testData)

  assert.deepEqual(
    await vm.stateManager.getStateRoot(),
    genesisBlock.header.stateRoot,
    'correct pre stateRoot',
  )
  incrementCount(options)

  async function handleError(error: string | undefined, expectException: string | boolean) {
    if (expectException !== false) {
      assert.ok(true, `Expected exception ${expectException}`)
      incrementCount(options)
    } else {
      assert.fail(error)
    }
  }

  let currentBlock = BigInt(0)
  for (const raw of testData.blocks) {
    const paramFork = `expectException${options.forkConfigTestSuite}`
    // Two naming conventions in ethereum/tests to indicate "exception occurs on all HFs" semantics
    // Last checked: ethereumjs-testing v1.3.1 (2020-05-11)
    const paramAll1 = 'expectExceptionALL'
    const paramAll2 = 'expectException'
    const expectException = (raw[paramFork] ??
      raw[paramAll1] ??
      raw[paramAll2] ??
      raw.blockHeader === undefined) as PrefixedHexString | boolean

    // Here we decode the rlp to extract the block number
    // The block library cannot be used, as this throws on certain EIP1559 blocks when trying to convert
    try {
      const blockRlp = hexToBytes(raw.rlp as PrefixedHexString)
      const decodedRLP: any = RLP.decode(Uint8Array.from(blockRlp))
      currentBlock = bytesToBigInt(decodedRLP[0][8])
    } catch (e: any) {
      await handleError(e, expectException)
      continue
    }

    try {
      const blockRlp = hexToBytes(raw.rlp as PrefixedHexString)
      // Update common HF
      let timestamp: bigint | undefined = undefined
      try {
        const decoded: any = RLP.decode(blockRlp)
        timestamp = bytesToBigInt(decoded[0][11])
        // eslint-disable-next-line no-empty
      } catch {}

      common.setHardforkBy({ blockNumber: currentBlock, timestamp })

      // transactionSequence is provided when txs are expected to be rejected.
      // To run this field we try to import them on the current state.
      if (raw.transactionSequence !== undefined) {
        const parentBlock = await (vm.blockchain as Blockchain).getIteratorHead()
        const blockBuilder = await buildBlock(vm, {
          parentBlock,
          blockOpts: { calcDifficultyFromHeader: parentBlock.header },
        })

        for (const txData of raw.transactionSequence as Record<
          'exception' | 'rawBytes' | 'valid',
          string
        >[]) {
          const shouldFail = txData.valid === 'false'
          try {
            const txRLP = hexToBytes(txData.rawBytes as PrefixedHexString)
            const tx = createTxFromRLP(txRLP, { common })
            await blockBuilder.addTransaction(tx)
            if (shouldFail) {
              assert.fail('tx should fail, but did not fail')
            }
          } catch (e: any) {
            if (!shouldFail) {
              assert.fail(`tx should not fail, but failed: ${e.message}`)
            } else {
              assert.ok(true, 'tx successfully failed')
              incrementCount(options)
            }
          }
        }
        await blockBuilder.revert() // will only revert if checkpointed
      }

      const blockRLP = hexToBytes(raw.rlp as PrefixedHexString)
      const block = createBlockFromRLP(blockRLP, { common, setHardfork: true })

      await blockchain.putBlock(block)

      // This is a trick to avoid generating the canonical genesis
      // state. Generating the genesis state is not needed because
      // blockchain tests come with their own `pre` world state.
      // TODO: Add option to `runBlockchain` not to generate genesis state.
      //
      //vm.common.genesis().stateRoot = await vm.stateManager.getStateRoot()
      try {
        await blockchain.iterator('vm', async (block: Block) => {
          const parentBlock = await blockchain!.getBlock(block.header.parentHash)
          const parentState = parentBlock.header.stateRoot
          // run block, update head if valid
          try {
            await runBlock(vm, { block, root: parentState, setHardfork: true })
            // set as new head block
          } catch (error: any) {
            // remove invalid block
            await blockchain!.delBlock(block.header.hash())
            throw error
          }
        })
      } catch (e: any) {
        // if the test fails, then block.header is the prev because
        // vm.runBlock has a check that prevents the actual postState from being
        // imported if it is not equal to the expected postState. it is useful
        // for debugging to skip this, so that verifyPostConditions will compare
        // testData.postState to the actual postState, rather than to the preState.
        if (options.debug !== true) {
          // make sure the state is set before checking post conditions
          const headBlock = await (vm.blockchain as Blockchain).getIteratorHead()
          await vm.stateManager.setStateRoot(headBlock.header.stateRoot)
        } else {
          await verifyPostConditions(stateTree, testData.postState, assert as never)
        }

        throw e
      }

      if (expectException !== false) {
        assert.fail(`expected exception but test did not throw an exception: ${expectException}`)
        return
      }
    } catch (error: any) {
      // caught an error, reduce block number
      currentBlock--
      await handleError(error, expectException)
    }
  }

  assert.strictEqual(
    bytesToHex(blockchain['_headHeaderHash']!),
    '0x' + testData.lastblockhash,
    'correct last header block',
  )
  incrementCount(options)
  // Explicitly delete objects for memory optimization (early GC)
  common = blockchain = stateTree = stateManager = vm = cacheDB = null as any
}
