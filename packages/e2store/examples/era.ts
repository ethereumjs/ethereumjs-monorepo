import { readFileSync } from 'fs'

import { readBeaconBlock, readBeaconState, readBlocksFromEra, readSlotIndex } from '../src/index.ts'

// Reference file downloaded from era.nimbus.team
const PATH_TO_ERA_FILE = './test/mainnet-00001-40cf2f3c.era'
const eraFile = new Uint8Array(readFileSync(PATH_TO_ERA_FILE))

// Read slot index from era file
const slotIndex = readSlotIndex(eraFile)
console.log('slotIndex', {
  startSlot: slotIndex.startSlot,
  recordStart: slotIndex.recordStart,
  slotOffsets: slotIndex.slotOffsets.length + ' slots',
})

// Read raw SSZ beacon state bytes from era file
const stateBytes = await readBeaconState(eraFile)
console.log('beaconState', {
  byteLength: stateBytes.length,
})

// Read a specific raw SSZ signed beacon block
const blockBytes = await readBeaconBlock(eraFile, 0)
console.log('beaconBlock', {
  byteLength: blockBytes.length,
})

// Stream raw SSZ signed beacon blocks from era file
const blocks = readBlocksFromEra(eraFile)
const firstBlock = (await blocks.next()).value!
console.log('firstBlock', {
  byteLength: firstBlock.length,
})
