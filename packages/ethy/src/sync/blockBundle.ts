import { createBlockHeaderFromBytesArray, peekBlockHeaderRlp } from '@ethereumjs/block'
import { Common } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { equalsBytes, intToUnpaddedBytes } from '@ethereumjs/util'

import { hardforkForHeaderRlp } from '../net/chainHardfork.ts'
import {
  EthMessageCodes,
  type ParsedPivotHeader,
  encodeGetBlockAccessListsPayload,
  encodeGetBlockBodiesPayload,
  encodeGetBlockHeadersByNumberPayload,
  encodeGetReceiptsPayload,
  ethReplyRequestId,
  firstHeaderRlpFromBlockHeadersPayload,
  parseFirstBalFromBlockAccessListsPayload,
  parseFirstBodyFromBlockBodiesPayload,
  parsePivotHeaderFromBlockHeadersPayload,
  parseReceiptsReplyPayload,
  peerIdToBytes,
} from '../net/pivotHeader.ts'

import { applyBlockBal, pushBalWindow } from './balSync.ts'
import { verifyBundleRoots } from './verifyBundleRoots.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { Devp2pWorkerClient } from '@ethereumjs/devp2p'
import type { FlatStateManager } from '@ethereumjs/statemanager'
import type { BALJSONBlockAccessList } from '@ethereumjs/util'
import type { ETHEconomyDataManager } from '../economy/economyDataManager.ts'
import type { RpcBundleNote } from '../rpc/types.ts'
import type { EthySpine, SnapBucket } from '../spine/types.ts'
import type { VerifiedBalBlock } from './balSync.ts'

export type BlockBundleStage = 'headers' | 'bodies' | 'receipts' | 'bal'

export type InFlightBlockBundle = {
  peerId: string
  ethVersion: number
  blockNumber: bigint
  hash?: Uint8Array
  headerRlp?: Uint8Array
  bodyRlp?: Uint8Array
  receiptsEth69Rlp?: Uint8Array
  balRlp?: Uint8Array
  stage: BlockBundleStage
  startedAt: number
  headerRequestId?: number
  bodiesRequestId?: number
  receiptsRequestId?: number
  balRequestId?: number
  hasBalHash?: boolean
  parentHashMismatch?: boolean
  observedParentHash?: Uint8Array
}

export type PivotHealSequence = {
  peerId: string
  ethVersion: number
  fromBlock: bigint
  toBlock: bigint
  nextBlock: bigint
  targetPivot: ParsedPivotHeader
  /** Header RLP for `toBlock` when the pivot response already returned it. */
  finalHeaderRlp?: Uint8Array
  inFlight?: InFlightBlockBundle
}

export type FinalizeBlockBundleOpts = {
  spine: EthySpine
  stateManager: FlatStateManager
  chain: ChainConfig
  hardfork: string
  bundle: InFlightBlockBundle
  putServableBlock: Devp2pWorkerClient['putServableBlock']
  onBalApplied?: (
    balJson: BALJSONBlockAccessList,
    meta?: { blockNumber?: bigint; stateRoot?: Uint8Array },
  ) => void
  appendHealBal?: (blockNumber: bigint, balRlp: Uint8Array) => void
  appendHealBundle?: (entry: VerifiedBalBlock) => void
  syncBuckets?: SnapBucket[]
  /** When true, servable registration runs but state apply is deferred to pivot step. */
  deferStateApply?: boolean
  /** When false, skip heal RLP / bundle journal writes (WP-07e catch-up). */
  persistHeal?: boolean
  economy?: ETHEconomyDataManager
  /** Pre-decoded BAL JSON when caller already verified and applied the batch (WP-07e). */
  preDecodedBalJson?: BALJSONBlockAccessList
  onRpcBundle?: (note: RpcBundleNote) => void
  onVerifiedHeader?: (blockNumber: bigint, timestamp: bigint) => void
}

/** Register servable bundle and apply BAL when present. */
export async function finalizeBlockBundle(
  opts: FinalizeBlockBundleOpts,
): Promise<{ ok: boolean; reason?: string }> {
  const { bundle } = opts
  if (
    bundle.bodyRlp === undefined ||
    bundle.receiptsEth69Rlp === undefined ||
    bundle.hash === undefined ||
    bundle.headerRlp === undefined
  ) {
    return { ok: false, reason: 'incomplete bundle' }
  }
  const roots = await verifyBundleRoots({
    headerRlp: bundle.headerRlp,
    bodyRlp: bundle.bodyRlp,
    receiptsEth69Rlp: bundle.receiptsEth69Rlp,
    chain: opts.chain,
    hardfork: opts.hardfork,
  })
  if (!roots.ok) {
    return { ok: false, reason: roots.reason }
  }
  const peeked = peekBlockHeaderRlp(bundle.headerRlp)
  if (peeked !== undefined) {
    opts.onVerifiedHeader?.(peeked.number, peeked.timestamp)
  }
  let economyBalJson: BALJSONBlockAccessList | undefined = opts.preDecodedBalJson
  if (opts.deferStateApply !== true) {
    const applied = await applyBlockBal(
      opts.stateManager,
      bundle.headerRlp,
      bundle.balRlp,
      opts.chain,
      opts.hardfork,
      opts.syncBuckets,
    )
    if (!applied.ok) {
      return { ok: false, reason: applied.reason ?? 'BAL apply failed' }
    }
    if (applied.balJson !== undefined) {
      economyBalJson = applied.balJson
      const headerFields = headFieldsFromHeaderRlp(bundle.headerRlp, opts.chain, opts.hardfork)
      pushBalWindow(opts.spine, bundle.blockNumber, applied.balJson, headerFields?.stateRoot)
      opts.onBalApplied?.(applied.balJson, {
        blockNumber: bundle.blockNumber,
        stateRoot: headerFields?.stateRoot,
      })
    }
  }
  opts.putServableBlock({
    number: bundle.blockNumber,
    hash: bundle.hash,
    headerRlp: bundle.headerRlp,
    bodyRlp: bundle.bodyRlp,
    receiptsEth69Rlp: bundle.receiptsEth69Rlp,
    balRlp: bundle.balRlp,
  })
  if (bundle.balRlp !== undefined && bundle.balRlp.length > 0 && opts.persistHeal !== false) {
    opts.appendHealBal?.(bundle.blockNumber, bundle.balRlp)
  }
  if (opts.persistHeal !== false && bundle.balRlp !== undefined && bundle.balRlp.length > 0) {
    const fields = headFieldsFromHeaderRlp(bundle.headerRlp, opts.chain, opts.hardfork)
    if (fields !== null && bundle.hash !== undefined) {
      opts.appendHealBundle?.({
        blockNumber: bundle.blockNumber,
        blockHash: bundle.hash,
        stateRoot: fields.stateRoot,
        headerRlp: bundle.headerRlp,
        balRlp: bundle.balRlp,
      })
    }
  }
  const rpcNote: RpcBundleNote = {
    blockNumber: bundle.blockNumber,
    headerRlp: bundle.headerRlp,
    bodyRlp: bundle.bodyRlp,
    receiptsEth69Rlp: bundle.receiptsEth69Rlp,
    balJson: economyBalJson,
  }
  if (
    opts.spine.phase === 'HEAD_FOLLOWING' ||
    opts.spine.phase === 'BAL_CATCHUP' ||
    opts.spine.demoClock === true
  ) {
    opts.economy?.noteBundle({ ...rpcNote, balRlp: bundle.balRlp })
    opts.onRpcBundle?.(rpcNote)
  }
  return { ok: true }
}

export function headFieldsFromHeaderRlp(
  headerRlp: Uint8Array,
  chain: ChainConfig,
  hardfork: string,
): { number: bigint; stateRoot: Uint8Array; blockHash: Uint8Array } | null {
  const blockHardfork = hardforkForHeaderRlp(headerRlp, chain, hardfork)
  const common = new Common({ chain, hardfork: blockHardfork })
  try {
    const raw = RLP.decode(headerRlp) as never
    const header = createBlockHeaderFromBytesArray(raw, {
      common,
      skipConsensusFormatValidation: true,
    })
    return { number: header.number, stateRoot: header.stateRoot, blockHash: header.hash() }
  } catch {
    try {
      const raw = RLP.decode(headerRlp)
      const parsed = parsePivotHeaderFromBlockHeadersPayload(
        69,
        RLP.encode([intToUnpaddedBytes(1), [raw]] as never),
        undefined,
        chain,
      )
      if (parsed !== null) {
        return { number: parsed.number, stateRoot: parsed.stateRoot, blockHash: parsed.hash }
      }
    } catch {
      // ignore
    }
    return null
  }
}

export function startBlockBundleByNumber(
  client: Devp2pWorkerClient,
  peerId: string,
  ethVersion: number,
  blockNumber: bigint,
  headerRequestId = 1,
): InFlightBlockBundle {
  const payload = encodeGetBlockHeadersByNumberPayload(ethVersion, blockNumber, headerRequestId)
  client.sendEthMessage(peerIdToBytes(peerId), EthMessageCodes.GET_BLOCK_HEADERS, payload)
  return {
    peerId,
    ethVersion,
    blockNumber,
    stage: 'headers',
    startedAt: Date.now(),
    headerRequestId,
  }
}

function requestIdMatches(
  ethVersion: number,
  payload: Uint8Array,
  expected: number | undefined,
): boolean {
  if (expected === undefined) return true
  const got = ethReplyRequestId(ethVersion, payload)
  return got === expected
}

export function parentHashFromHeaderRlp(
  headerRlp: Uint8Array,
  _chain?: ChainConfig,
): Uint8Array | undefined {
  return peekBlockHeaderRlp(headerRlp)?.parentHash
}

export function advanceBlockBundleEthMessage(
  chain: ChainConfig,
  bundle: InFlightBlockBundle,
  msg: { peerId: string; code: number; payload: Uint8Array },
  sendEth: (peerId: string, code: number, payload: Uint8Array) => void,
  expectedParentHash?: Uint8Array,
): 'progress' | 'complete' | 'failed' | 'ignore' {
  if (msg.peerId !== bundle.peerId) return 'ignore'
  if (msg.code === EthMessageCodes.BLOCK_HEADERS && bundle.stage === 'headers') {
    if (!requestIdMatches(bundle.ethVersion, msg.payload, bundle.headerRequestId)) {
      return 'ignore'
    }
    const headerRlp = firstHeaderRlpFromBlockHeadersPayload(bundle.ethVersion, msg.payload)
    const parsed = parsePivotHeaderFromBlockHeadersPayload(
      bundle.ethVersion,
      msg.payload,
      undefined,
      chain,
    )
    if (headerRlp === null || parsed === null || parsed.number !== bundle.blockNumber) {
      return 'failed'
    }
    if (expectedParentHash !== undefined) {
      const parent = parentHashFromHeaderRlp(headerRlp, chain)
      if (parent === undefined || !equalsBytes(parent, expectedParentHash)) {
        bundle.parentHashMismatch = true
        bundle.observedParentHash = parent
        return 'failed'
      }
    }
    bundle.headerRlp = headerRlp
    bundle.hash = parsed.hash
    bundle.hasBalHash =
      parsed.blockAccessListHash !== undefined && parsed.blockAccessListHash.length > 0
    bundle.stage = 'bodies'
    bundle.startedAt = Date.now()
    const bodiesRequestId = 2
    bundle.bodiesRequestId = bodiesRequestId
    sendEth(
      bundle.peerId,
      EthMessageCodes.GET_BLOCK_BODIES,
      encodeGetBlockBodiesPayload(bundle.ethVersion, parsed.hash, bodiesRequestId),
    )
    return 'progress'
  }
  if (msg.code === EthMessageCodes.BLOCK_BODIES && bundle.stage === 'bodies') {
    if (!requestIdMatches(bundle.ethVersion, msg.payload, bundle.bodiesRequestId)) {
      return 'ignore'
    }
    const bodyRlp = parseFirstBodyFromBlockBodiesPayload(bundle.ethVersion, msg.payload)
    if (bodyRlp === null) return 'failed'
    bundle.bodyRlp = bodyRlp
    bundle.stage = 'receipts'
    bundle.startedAt = Date.now()
    const receiptsRequestId = 3
    bundle.receiptsRequestId = receiptsRequestId
    sendEth(
      bundle.peerId,
      EthMessageCodes.GET_RECEIPTS,
      encodeGetReceiptsPayload(bundle.ethVersion, bundle.hash!, receiptsRequestId),
    )
    return 'progress'
  }
  if (msg.code === EthMessageCodes.RECEIPTS && bundle.stage === 'receipts') {
    if (!requestIdMatches(bundle.ethVersion, msg.payload, bundle.receiptsRequestId)) {
      return 'ignore'
    }
    const parsed = parseReceiptsReplyPayload(bundle.ethVersion, msg.payload)
    if (parsed === null || parsed.lastBlockIncomplete) return 'failed'
    bundle.receiptsEth69Rlp = parsed.receiptsListRlp
    if (bundle.ethVersion >= 71 && bundle.hasBalHash === true) {
      bundle.stage = 'bal'
      bundle.startedAt = Date.now()
      const balRequestId = 4
      bundle.balRequestId = balRequestId
      sendEth(
        bundle.peerId,
        EthMessageCodes.GET_BLOCK_ACCESS_LISTS,
        encodeGetBlockAccessListsPayload(bundle.ethVersion, bundle.hash!, balRequestId),
      )
      return 'progress'
    }
    return 'complete'
  }
  if (msg.code === EthMessageCodes.BLOCK_ACCESS_LISTS && bundle.stage === 'bal') {
    if (!requestIdMatches(bundle.ethVersion, msg.payload, bundle.balRequestId)) {
      return 'ignore'
    }
    bundle.balRlp = parseFirstBalFromBlockAccessListsPayload(msg.payload)
    return 'complete'
  }
  return 'ignore'
}
