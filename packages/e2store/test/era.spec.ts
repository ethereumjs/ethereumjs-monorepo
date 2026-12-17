import { readFileSync } from 'fs'
import { assert, beforeAll, describe, it } from 'vitest'

import {
  readBeaconBlock,
  readBeaconState,
  readBlocksFromEra,
  readSlotIndex,
} from '../src/era/index.ts'
import { readBinaryFile } from '../src/index.ts'

describe('[E2Store/Era]: read mainnet fixture', () => {
  let data: Uint8Array
  beforeAll(() => {
    data = readBinaryFile(__dirname + '/mainnet-00001-40cf2f3c.era')
  })

  it('readSlotIndex() returns start slot from era fixture', () => {
    const slotIndex = readSlotIndex(data)
    assert.strictEqual(slotIndex.startSlot, 8192)
    assert.strictEqual(slotIndex.slotOffsets.length, 1)
  })

  it('readBeaconState() returns decompressed SSZ bytes', async () => {
    const state = await readBeaconState(data)
    assert.instanceOf(state, Uint8Array)
    assert.isAbove(state.length, 0)
    // Phase0 BeaconState fixed header: genesis_time (u64) + genesis_validators_root (32B) + slot (u64 at offset 40)
    const slot = Number(
      new DataView(state.buffer, state.byteOffset, state.byteLength).getBigUint64(40, true),
    )
    assert.strictEqual(slot, 8192)
  }, 30000)

  it('readBeaconBlock() returns decompressed SSZ bytes', async () => {
    const block = await readBeaconBlock(data, 0)
    assert.instanceOf(block, Uint8Array)
    assert.isAbove(block.length, 0)
  })

  it('readBlocksFromEra() streams raw SSZ blocks', async () => {
    let count = 0
    for await (const block of readBlocksFromEra(data)) {
      assert.instanceOf(block, Uint8Array)
      assert.isAbove(block.length, 0)
      count++
      if (count >= 5) break
    }
    assert.strictEqual(count, 5)
  })
})

// To test this, download mainnet-01339-75d1c621.era from https://mainnet.era.nimbus.team/mainnet-01339-75d1c621.era
// This era file is around 500mb in size so don't commit it to the repo
describe.skip('[E2Store/Era]: beacon extraction (large download)', () => {
  let data: Uint8Array
  beforeAll(() => {
    data = readBinaryFile(__dirname + '/mainnet-01339-75d1c621.era')
  })
  it('readSlotIndex() returns start slot from era file', () => {
    const slotIndex = readSlotIndex(data)
    assert.strictEqual(slotIndex.startSlot, 10969088)
  })
  it('extracts the beacon state', async () => {
    const state = await readBeaconState(data)
    assert.isAbove(state.length, 0)
  }, 30000)
  it('reads a block from the era file and decompresses it', async () => {
    const block = await readBeaconBlock(data, 0)
    assert.isAbove(block.length, 0)
  })
  it('read blocks from an era file', async () => {
    let count = 0
    for await (const block of readBlocksFromEra(data)) {
      assert.isAbove(block.length, 0)
      count++
      if (count > 10) break
    }
  }, 30000)
  it('reads no blocks from the genesis era file', async () => {
    // https://mainnet.era.nimbus.team/mainnet-00000-4b363db9.era
    const genesisData = new Uint8Array(readFileSync(__dirname + '/mainnet-00000-4b363db9.era'))
    for await (const block of readBlocksFromEra(genesisData)) {
      assert.strictEqual(block, undefined)
    }
  })
})
