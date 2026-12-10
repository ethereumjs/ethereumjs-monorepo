import {
  EthyChunkStore,
  EthyMessageCodeNames,
  EthyMessageCodes,
  EthyStorageStore,
  EthySubtreeRootBook,
  EthyWitnessStore,
  RollingBlockStore,
  SharedCodeDisk,
  tryServeEthyGet,
} from '@ethereumjs/devp2p'
import { MerklePatriciaTrie, createMerkleProof } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import { accountToBinaryAccount, setLengthLeft } from '@ethereumjs/util'

import { ethyKeccak256 } from '../../src/crypto/keccak.ts'
import { compareBytes32 } from '../../src/sync/syntheticPeer.ts'

import type { MapDB } from '@ethereumjs/util'
import type { ScenarioWorld, SyntheticBlock, SyntheticWorldAccount } from './scenarioWorld.ts'

const ACCOUNT_SLAB_STRIDE = 136
const EMPTY_BODY_RLP = RLP.encode([[], []] as never)
const EMPTY_RECEIPTS_RLP = RLP.encode([] as never)

export type ScenarioSeederContext = {
  chunks: EthyChunkStore
  blocks: RollingBlockStore
  code: SharedCodeDisk
  storage: EthyStorageStore
  witness: EthyWitnessStore
  subtree: EthySubtreeRootBook
  pivotBlock: bigint
  bucketsBitmask: number
  seederNodeId: Uint8Array
}

function slabFromAccounts(rows: SyntheticWorldAccount[]): Uint8Array {
  const out = new Uint8Array(rows.length * ACCOUNT_SLAB_STRIDE)
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    accountToBinaryAccount(row.account, out, i * ACCOUNT_SLAB_STRIDE + 32)
    out.set(row.accountHash, i * ACCOUNT_SLAB_STRIDE)
  }
  return out
}

async function ingestBucketChunk(
  chunks: EthyChunkStore,
  block: SyntheticBlock,
  viewDb: MapDB<string, Uint8Array>,
  bucketIndex: number,
  rows: SyntheticWorldAccount[],
): Promise<void> {
  if (rows.length === 0) return
  const sorted = [...rows].sort((a, b) => compareBytes32(a.accountHash, b.accountHash))
  const origin = sorted[0]!.accountHash
  const last = sorted[sorted.length - 1]!.accountHash
  const viewTrie = new MerklePatriciaTrie({
    db: viewDb,
    root: block.stateRoot,
    useKeyHashing: false,
    useKeyHashingFunction: ethyKeccak256,
  })
  const proof = [
    ...(await createMerkleProof(viewTrie, origin)),
    ...(await createMerkleProof(viewTrie, last)),
  ]
  const bucketMax = new Uint8Array(32)
  bucketMax[0] = (bucketIndex << 4) | 0x0f
  bucketMax.fill(0xff, 1)
  const hasRight = compareBytes32(last, bucketMax) < 0 ? 0 : 0
  chunks.put({
    bucketIndex,
    originHash: origin,
    lastHash: last,
    hasRight,
    chunkStateRoot: block.stateRoot,
    chunkBlockNumber: block.number,
    binaryAccountsSlab: slabFromAccounts(sorted),
    proofNodes: proof,
  })
}

function populateBalBlocks(blocks: RollingBlockStore, world: ScenarioWorld, through: bigint): void {
  const earliest = world.earliestBlockNumber()
  for (let n = earliest; n <= through; n++) {
    const row = world.getBlock(n)
    if (row === undefined) continue
    blocks.put({
      number: row.number,
      hash: row.hash,
      headerRlp: row.headerRlp,
      bodyRlp: EMPTY_BODY_RLP,
      receiptsEth69Rlp: EMPTY_RECEIPTS_RLP,
      balRlp: row.balRlp,
    })
  }
}

async function populateStorageAndCode(
  storage: EthyStorageStore,
  code: SharedCodeDisk,
  block: SyntheticBlock,
): Promise<void> {
  for (const row of block.accounts) {
    if (row.code !== undefined) {
      code.put(row.account.codeHash, row.code)
    }
    if (
      row.storageTrie === undefined ||
      row.slotHash === undefined ||
      row.slotValRlp === undefined
    ) {
      continue
    }
    const proof = await createMerkleProof(row.storageTrie, row.slotHash)
    const rawVal = RLP.decode(row.slotValRlp)
    const rawBytes = rawVal instanceof Uint8Array ? rawVal : new Uint8Array(0)
    const valPadded = setLengthLeft(rawBytes, 32)
    const slab64 = new Uint8Array(64)
    slab64.set(row.slotHash, 0)
    slab64.set(valPadded, 32)
    storage.put({
      accountHash: row.accountHash,
      storageRoot: row.account.storageRoot,
      chunkBlockNumber: block.number,
      slotsSlab64B: slab64,
      complete: true,
      proofNodes: proof,
    })
  }
}

export async function buildScenarioSeederContext(
  world: ScenarioWorld,
  pivotBlock: bigint,
  bucketsBitmask: number,
  seederNodeId: Uint8Array,
): Promise<ScenarioSeederContext> {
  const block = world.getBlock(pivotBlock)
  if (block === undefined) {
    throw new Error(`ScenarioWorld missing pivot block #${pivotBlock.toString()}`)
  }
  const chunks = new EthyChunkStore()
  const blocks = new RollingBlockStore(512)
  const code = new SharedCodeDisk()
  const storage = new EthyStorageStore()
  const witness = new EthyWitnessStore()
  const subtree = new EthySubtreeRootBook()

  const viewDb = world.snapshotTrieDatabase()
  const viewTrie = new MerklePatriciaTrie({
    db: viewDb,
    root: block.stateRoot,
    useKeyHashing: false,
    useKeyHashingFunction: ethyKeccak256,
  })
  for (let b = 0; b < 16; b++) {
    if ((bucketsBitmask & (1 << b)) === 0) continue
    const rows = block.accounts.filter((a) => a.bucket === b)
    await ingestBucketChunk(chunks, block, viewDb, b, rows)
    for (const row of rows) {
      const proofNodes = await createMerkleProof(viewTrie, row.accountHash)
      witness.putWitness({
        accountHash: row.accountHash,
        anchorBlock: block.number,
        anchorStateRoot: block.stateRoot,
        accountRlpOrEmpty: row.account.serialize(),
        slots: [],
        proofNodes,
      })
    }
  }
  populateBalBlocks(blocks, world, world.chainHead())
  await populateStorageAndCode(storage, code, block)

  return {
    chunks,
    blocks,
    code,
    storage,
    witness,
    subtree,
    pivotBlock,
    bucketsBitmask,
    seederNodeId,
  }
}

export function serveScenarioEthyGet(
  ctx: ScenarioSeederContext,
  code: number,
  rlpPayload: Uint8Array,
  corrupt?: 'chunk-proof' | 'witness-empty',
): { code: number; payload: Uint8Array } | undefined {
  const name = EthyMessageCodeNames[code as EthyMessageCodes]
  if (!name.startsWith('GET_')) return undefined
  const decoded = RLP.decode(rlpPayload) as unknown

  if (corrupt === 'witness-empty' && name === 'GET_STATE_WITNESS') {
    const reqId = (decoded as unknown[])[0] as Uint8Array
    return {
      code: EthyMessageCodes.STATE_WITNESS,
      payload: RLP.encode([reqId, new Uint8Array(0)] as never),
    }
  }

  const served = tryServeEthyGet(
    ctx.chunks,
    ctx.blocks,
    [],
    ctx.seederNodeId,
    undefined,
    name,
    decoded,
    ctx.code,
    ctx.storage,
    {
      witnessStore: ctx.witness,
      subtreeBook: ctx.subtree,
      remoteBucketsBitmask: ctx.bucketsBitmask,
      witnessThrottle: { windowStartMs: 0, count: 0 },
    },
  )
  if (served === undefined) return undefined

  if (corrupt === 'chunk-proof' && served.code === EthyMessageCodes.PROVEN_ACCOUNT_CHUNK) {
    const tuple = served.rlp as unknown[]
    if (Array.isArray(tuple) && tuple.length >= 8) {
      const proofNodes = tuple[7] as Uint8Array[]
      if (Array.isArray(proofNodes) && proofNodes.length > 0) {
        const bad = new Uint8Array(proofNodes[0]!)
        bad[0] ^= 0xff
        proofNodes[0] = bad
      }
    }
  }

  return { code: served.code, payload: RLP.encode(served.rlp as never) }
}
