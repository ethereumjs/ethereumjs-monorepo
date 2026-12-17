import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { bytesToHex, randomBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  createBlock,
  createBlockFromBeaconPayloadJSON,
  createBlockFromExecutionPayload,
  createBlockHeaderFromBytesArray,
  executionPayloadFromBeaconPayload,
} from '../src/index.ts'

import type { BeaconPayloadJSON } from '../src/index.ts'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })

describe('[Block/EIP-7928]: behavior', () => {
  it('accepts and correctly assign new blockAccessListHash field (main constructor)', () => {
    const blockAccessListHash = randomBytes(32)
    const block = createBlock(
      {
        header: {
          blockAccessListHash,
        },
      },
      { common },
    )
    assert.deepEqual(block.header.blockAccessListHash, blockAccessListHash)
  })

  it('round-trips Amsterdam blockAccessListHash and slotNumber through toExecutionPayload()', async () => {
    const blockAccessListHash = randomBytes(32)
    const slotNumber = 42n
    const block = createBlock(
      {
        header: {
          number: 1n,
          gasLimit: 30_000_000n,
          baseFeePerGas: 1n,
          blockAccessListHash,
          slotNumber,
        },
      },
      { common },
    )
    const payload = block.toExecutionPayload()
    assert.strictEqual(payload.blockAccessListHash, bytesToHex(blockAccessListHash))
    assert.strictEqual(payload.slotNumber, '0x2a')

    const roundTripped = await createBlockFromExecutionPayload(payload, { common })
    assert.deepEqual(roundTripped.hash(), block.hash())
    assert.deepEqual(roundTripped.header.blockAccessListHash, blockAccessListHash)
    assert.strictEqual(roundTripped.header.slotNumber, slotNumber)
  })

  it('maps block_access_list_hash and slot_number in executionPayloadFromBeaconPayload()', async () => {
    const blockAccessListHash = randomBytes(32)
    const slotNumber = 12345n
    const block = createBlock(
      {
        header: {
          number: 1n,
          gasLimit: 30_000_000n,
          baseFeePerGas: 1n,
          blockAccessListHash,
          slotNumber,
        },
      },
      { common },
    )
    const payload = block.toExecutionPayload()
    const beaconPayload: BeaconPayloadJSON = {
      parent_hash: payload.parentHash,
      fee_recipient: payload.feeRecipient,
      state_root: payload.stateRoot,
      receipts_root: payload.receiptsRoot,
      logs_bloom: payload.logsBloom,
      prev_randao: payload.prevRandao,
      block_number: `${Number(payload.blockNumber)}`,
      gas_limit: `${Number(payload.gasLimit)}`,
      gas_used: `${Number(payload.gasUsed)}`,
      timestamp: `${Number(payload.timestamp)}`,
      extra_data: payload.extraData,
      base_fee_per_gas: `${Number(payload.baseFeePerGas)}`,
      block_hash: payload.blockHash,
      transactions: payload.transactions,
      withdrawals: [],
      blob_gas_used: `${Number(payload.blobGasUsed!)}`,
      excess_blob_gas: `${Number(payload.excessBlobGas!)}`,
      parent_beacon_block_root: payload.parentBeaconBlockRoot,
      requests_hash: payload.requestsHash,
      block_access_list_hash: bytesToHex(blockAccessListHash),
      slot_number: `${Number(slotNumber)}`,
    }

    const converted = executionPayloadFromBeaconPayload(beaconPayload)
    assert.strictEqual(converted.blockAccessListHash, bytesToHex(blockAccessListHash))
    assert.strictEqual(converted.slotNumber, '0x3039')

    const reconstructed = await createBlockFromBeaconPayloadJSON(beaconPayload, { common })
    assert.deepEqual(reconstructed.hash(), block.hash())
    assert.deepEqual(reconstructed.header.blockAccessListHash, blockAccessListHash)
    assert.strictEqual(reconstructed.header.slotNumber, slotNumber)
  })

  it('rejects RLP header missing blockAccessListHash when EIP-7928 is active', () => {
    const block = createBlock(
      {
        header: {
          number: 1n,
          blockAccessListHash: randomBytes(32),
          slotNumber: 7n,
        },
      },
      { common },
    )
    const raw = block.header.raw()
    // Remove blockAccessListHash (index 21), keeping slotNumber (index 22 -> index 21)
    const missingBalHash = [...raw.slice(0, 21), raw[22]]
    assert.throws(
      () => createBlockHeaderFromBytesArray(missingBalHash, { common }),
      /blockAccessListHash should be provided/,
    )
  })
})
