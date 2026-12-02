import type { FlatStateManager } from '@ethereumjs/statemanager'
import { equalsBytes } from '@ethereumjs/util'

import type { NoticeBoard } from '../notify/board.ts'
import type { EthySpine } from '../spine/types.ts'
import type { StatyAccountIndex, StatyWriteIndex } from '../staty/writeIndex.ts'
import { FINALITY_SAFETY_DEPTH_BLOCKS } from './blockCalendar.ts'

const MAX_UNDO_FRAMES = Number(FINALITY_SAFETY_DEPTH_BLOCKS)

export type ReorgUndoFrame = {
  blockNumber: number
  blockHash: Uint8Array
  parentHash: Uint8Array
  indexSnapshot: {
    accounts: Map<string, StatyAccountIndex>
    slots: Map<string, number>
  }
  stateCheckpointed: boolean
}

/** Rolling in-memory undo log for PoS finality-window reorgs (WP-17 Item L). */
export class ReorgUndoLog {
  private readonly _frames: ReorgUndoFrame[] = []

  get depth(): number {
    return this._frames.length
  }

  tipBlockHash(): Uint8Array | undefined {
    return this._frames[this._frames.length - 1]?.blockHash
  }

  recordFrame(
    blockNumber: number,
    blockHash: Uint8Array,
    parentHash: Uint8Array,
    indexSnapshot: { accounts: Map<string, StatyAccountIndex>; slots: Map<string, number> },
    stateCheckpointed: boolean,
  ): void {
    this._frames.push({
      blockNumber,
      blockHash,
      parentHash,
      indexSnapshot,
      stateCheckpointed,
    })
    while (this._frames.length > MAX_UNDO_FRAMES) {
      this._frames.shift()
    }
  }

  /** Drop frames with `blockNumber > keepThrough` and restore index/state to `keepThrough`. */
  async rewindTo(
    keepThrough: number,
    spine: EthySpine,
    writeIndex: StatyWriteIndex,
    stateManager: FlatStateManager,
  ): Promise<Uint8Array | undefined> {
    const toRevert: ReorgUndoFrame[] = []
    while (
      this._frames.length > 0 &&
      this._frames[this._frames.length - 1]!.blockNumber > keepThrough
    ) {
      toRevert.push(this._frames.pop()!)
    }
    for (const frame of toRevert) {
      if (frame.stateCheckpointed) {
        await stateManager.revert()
      }
    }
    const remaining = this._frames[this._frames.length - 1]
    if (remaining !== undefined) {
      writeIndex.restoreMaps(remaining.indexSnapshot)
      spine.headBlockNumber = BigInt(remaining.blockNumber)
      spine.lastVerifiedBlockNumber = BigInt(remaining.blockNumber)
      trimBalWindowAbove(spine, remaining.blockNumber)
      return remaining.blockHash
    }
    writeIndex.clearAll()
    spine.balWindow = spine.balWindow.filter((r) => Number(r.blockNumber) <= keepThrough)
    spine.headBlockNumber = keepThrough > 0 ? BigInt(keepThrough) : undefined
    spine.lastVerifiedBlockNumber = keepThrough > 0 ? BigInt(keepThrough) : undefined
    return undefined
  }

  verifiedParentMismatch(parentHash: Uint8Array): boolean {
    const tip = this.tipBlockHash()
    if (tip === undefined) return false
    return !equalsBytes(parentHash, tip)
  }
}

function trimBalWindowAbove(spine: EthySpine, keepThrough: number): void {
  spine.balWindow = spine.balWindow.filter((r) => Number(r.blockNumber) <= keepThrough)
}

export function shouldRecordUndoFrame(
  blockNumber: number,
  headBlock: bigint | undefined,
  finalizedBlock: bigint | undefined,
  p2pOnly: boolean,
): boolean {
  if (headBlock === undefined) return true
  const head = Number(headBlock)
  if (finalizedBlock !== undefined && blockNumber <= Number(finalizedBlock)) {
    return false
  }
  if (p2pOnly || finalizedBlock === undefined) {
    return head - blockNumber < MAX_UNDO_FRAMES
  }
  return blockNumber > Number(finalizedBlock)
}

export type ReorgTruncationHooks = {
  truncateBalTailFrom?: (fromBlock: bigint) => void
  truncateServableBlocksAbove?: (blockNumber: bigint) => void
}

/** Apply disk/window truncation after an in-memory rewind to `keepThrough`. */
export function truncateAfterRewind(keepThrough: number, hooks: ReorgTruncationHooks): void {
  const from = BigInt(keepThrough + 1)
  hooks.truncateBalTailFrom?.(from)
  hooks.truncateServableBlocksAbove?.(BigInt(keepThrough))
}

/** Tier-2 / catastrophic reorg hook when CL witnesses EL mismatch (WP-17 Item O). */
export function postDeepReorgNotice(
  spine: EthySpine,
  commonAncestor: bigint,
  notices?: NoticeBoard,
): void {
  const pivot = spine.pivotBlockNumber
  if (pivot !== undefined && commonAncestor < pivot) {
    notices?.post(
      {
        key: 'deep-reorg',
        level: 'alert',
        text: `Deep reorg below pivot: common ancestor #${commonAncestor.toString()} < pivot #${pivot.toString()}`,
        relevantForMs: 120_000,
      },
      Date.now(),
    )
    spine.clStatus = 'mismatch'
  }
}

export type ClMismatchReorgOpts = {
  spine: EthySpine
  notices?: NoticeBoard
  commonAncestor?: bigint
}

export function handleClExecutionMismatch(opts: ClMismatchReorgOpts): void {
  if (opts.commonAncestor !== undefined) {
    postDeepReorgNotice(opts.spine, opts.commonAncestor, opts.notices)
  } else {
    opts.spine.clStatus = 'mismatch'
  }
}
