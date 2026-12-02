import type { FlatStateManager } from '@ethereumjs/statemanager'
import {
  type Account,
  Address,
  type BALInput,
  bytesToUnprefixedHex,
  createBlockLevelAccessListFromRLP,
  decodeBALToBinary,
  equalsBytes,
  setLengthLeft,
} from '@ethereumjs/util'

import { ethyKeccak256 } from '../crypto/keccak.ts'
import type { NoticeBoard } from '../notify/board.ts'
import { readBalTailBundle } from '../persist/balTailArchive.ts'
import type { EthySpine } from '../spine/types.ts'
import type { StatyAccountIndex, StatyWriteIndex } from '../staty/writeIndex.ts'
import { FINALITY_SAFETY_DEPTH_BLOCKS } from './blockCalendar.ts'

const MAX_UNDO_FRAMES = Number(FINALITY_SAFETY_DEPTH_BLOCKS)

export type ReorgAccountUndo = {
  address: Address
  prev: Account | undefined
}

export type ReorgStorageUndo = {
  address: Address
  slot: Uint8Array
  prev: Uint8Array
}

export type ReorgIndexDelta = {
  accounts: Map<string, StatyAccountIndex | undefined>
  slots: Map<string, number | undefined>
}

export type ReorgUndoFrame = {
  blockNumber: number
  blockHash: Uint8Array
  parentHash: Uint8Array
  accounts: ReorgAccountUndo[]
  storage: ReorgStorageUndo[]
  indexDelta: ReorgIndexDelta
}

/**
 * Capture exact pre-mutation account, storage, and `StatyWriteIndex` values for every key
 * touched by `bal` without using `FlatStateManager.checkpoint()` / `_deltaStack`.
 */
export async function capturePreBlockUndo(
  blockNumber: number,
  blockHash: Uint8Array,
  parentHash: Uint8Array,
  bal: BALInput,
  stateManager: FlatStateManager,
  writeIndex: StatyWriteIndex,
  keccak256: (data: Uint8Array) => Uint8Array = ethyKeccak256,
): Promise<ReorgUndoFrame> {
  const compact = decodeBALToBinary(bal)
  const accounts: ReorgAccountUndo[] = []
  const storage: ReorgStorageUndo[] = []
  const accHashes: string[] = []
  const slotKeys: string[] = []
  const seenAcc = new Set<string>()
  const seenSlot = new Set<string>()

  for (const row of compact) {
    const addr = new Address(row.address)
    const accHashHex = bytesToUnprefixedHex(keccak256(row.address))
    if (!seenAcc.has(accHashHex)) {
      seenAcc.add(accHashHex)
      accHashes.push(accHashHex)
      let prev: Account | undefined
      try {
        prev = await stateManager.getAccount(addr)
      } catch {
        prev = undefined
      }
      accounts.push({ address: addr, prev })
    }
    for (const [slotRaw] of row.storageChanges) {
      const slot32 = setLengthLeft(slotRaw, 32)
      const slotHashHex = bytesToUnprefixedHex(keccak256(slot32))
      const sk = `${accHashHex}:${slotHashHex}`
      if (seenSlot.has(sk)) continue
      seenSlot.add(sk)
      slotKeys.push(sk)
      let prevVal: Uint8Array = new Uint8Array(0)
      try {
        prevVal = await stateManager.getStorage(addr, slot32)
      } catch {
        prevVal = new Uint8Array(0)
      }
      storage.push({ address: addr, slot: slot32, prev: prevVal })
    }
  }

  return {
    blockNumber,
    blockHash: new Uint8Array(blockHash),
    parentHash: new Uint8Array(parentHash),
    accounts,
    storage,
    indexDelta: writeIndex.snapshotKeys(accHashes, slotKeys),
  }
}

/** Rolling in-memory undo log for PoS finality-window reorgs (WP-17 Item L). */
export class ReorgUndoLog {
  private readonly _frames: ReorgUndoFrame[] = []

  get depth(): number {
    return this._frames.length
  }

  tipBlockNumber(): number | undefined {
    return this._frames[this._frames.length - 1]?.blockNumber
  }

  tipBlockHash(): Uint8Array | undefined {
    return this._frames[this._frames.length - 1]?.blockHash
  }

  oldestBlockNumber(): number | undefined {
    return this._frames[0]?.blockNumber
  }

  recordFrame(frame: ReorgUndoFrame): void {
    this._frames.push(frame)
    while (this._frames.length > MAX_UNDO_FRAMES) {
      this._frames.shift()
    }
  }

  /**
   * Drop frames with `blockNumber > keepThrough` in LIFO order and restore
   * `FlatStateManager`, `StatyWriteIndex`, and `EthySpine` back to `keepThrough`.
   */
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
      // Restore accounts first so putStorage on restored accounts succeeds cleanly.
      for (const acc of frame.accounts) {
        if (acc.prev !== undefined) {
          await stateManager.putAccount(acc.address, acc.prev)
        }
      }
      for (const st of frame.storage) {
        const exists = await stateManager.getAccount(st.address).catch(() => undefined)
        if (exists !== undefined) {
          await stateManager.putStorage(st.address, st.slot, st.prev)
        }
      }
      for (const acc of frame.accounts) {
        if (acc.prev === undefined) {
          await stateManager.deleteAccount(acc.address)
        }
      }
      writeIndex.restoreKeys(frame.indexDelta)
    }

    const remaining = this._frames[this._frames.length - 1]
    if (remaining !== undefined) {
      spine.headBlockNumber = BigInt(remaining.blockNumber)
      spine.lastVerifiedBlockNumber = BigInt(remaining.blockNumber)
      trimBalWindowAbove(spine, remaining.blockNumber)
      return remaining.blockHash
    }
    trimBalWindowAbove(spine, keepThrough)
    spine.headBlockNumber = keepThrough > 0 ? BigInt(keepThrough) : undefined
    spine.lastVerifiedBlockNumber = keepThrough > 0 ? BigInt(keepThrough) : undefined
    return undefined
  }

  verifiedParentMismatch(parentHash: Uint8Array): boolean {
    const tip = this.tipBlockHash()
    if (tip === undefined) return false
    return !equalsBytes(parentHash, tip)
  }

  clear(): void {
    this._frames.length = 0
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

export type Tier2PivotReplayOpts = {
  spine: EthySpine
  stateManager: FlatStateManager
  writeIndex: StatyWriteIndex
  undoLog: ReorgUndoLog
  pivotRootDir: string
  commonAncestor: bigint
  /** Optional callback to re-hydrate immutable finalized pivot slabs into `stateManager` before replay. */
  rehydrateFromPivot?: () => Promise<void>
  truncationHooks?: ReorgTruncationHooks
  notices?: NoticeBoard
}

export type Tier2PivotReplayResult =
  | { outcome: 'replayed'; pivotBlock: bigint; replayedTo: bigint; replayedBlocks: number }
  | { outcome: 'catastrophic-reset'; commonAncestor: bigint; pivotBlock: bigint }

/**
 * Tier-2 deep non-finality recovery (`> 64`-block reorg, WP-17 Item O):
 * - If `commonAncestor >= localPivotBlock`: truncate `balTailArchive` from `commonAncestor + 1n`,
 *   clear RAM overlays & re-hydrate immutable pivot slabs, fast-replay canonical BALs
 *   `[pivotBlock + 1 .. commonAncestor]` via `consumeBALBatch`, and rebuild `StatyWriteIndex`.
 * - If `commonAncestor < localPivotBlock`: post high-visibility alert and signal pivot reset.
 */
export async function performTier2PivotReplay(
  opts: Tier2PivotReplayOpts,
): Promise<Tier2PivotReplayResult> {
  const pivot = opts.spine.pivotBlockNumber ?? 0n
  if (opts.commonAncestor < pivot) {
    postDeepReorgNotice(opts.spine, opts.commonAncestor, opts.notices)
    opts.undoLog.clear()
    opts.writeIndex.clearAll()
    truncateAfterRewind(Number(opts.commonAncestor), opts.truncationHooks ?? {})
    return {
      outcome: 'catastrophic-reset',
      commonAncestor: opts.commonAncestor,
      pivotBlock: pivot,
    }
  }

  truncateAfterRewind(Number(opts.commonAncestor), opts.truncationHooks ?? {})
  opts.undoLog.clear()
  opts.writeIndex.clearAll()
  await opts.rehydrateFromPivot?.()

  const balBatch: Uint8Array[] = []
  let replayedBlocks = 0
  for (let b = pivot + 1n; b <= opts.commonAncestor; b += 1n) {
    const bundle = readBalTailBundle(opts.pivotRootDir, b)
    if (bundle === undefined || bundle.balRlp.length === 0) break
    balBatch.push(bundle.balRlp)
    const balJson = createBlockLevelAccessListFromRLP(bundle.balRlp).toJSON()
    opts.writeIndex.ingestVerifiedBal(Number(b), balJson)
    replayedBlocks++
  }

  if (balBatch.length > 0) {
    await opts.stateManager.consumeBALBatch(balBatch)
  }

  const replayedTo = pivot + BigInt(replayedBlocks)
  opts.spine.headBlockNumber = replayedTo
  opts.spine.lastVerifiedBlockNumber = replayedTo
  trimBalWindowAbove(opts.spine, Number(replayedTo))
  return {
    outcome: 'replayed',
    pivotBlock: pivot,
    replayedTo,
    replayedBlocks,
  }
}

export type ClMismatchReorgOpts = {
  spine: EthySpine
  notices?: NoticeBoard
  commonAncestor?: bigint
  undoLog?: ReorgUndoLog
  writeIndex?: StatyWriteIndex
  stateManager?: FlatStateManager
  truncationHooks?: ReorgTruncationHooks
  onReorgRewind?: (keepThrough: number) => void
  onNeedTier2Replay?: (commonAncestor: bigint) => void
}

export async function handleClExecutionMismatch(opts: ClMismatchReorgOpts): Promise<void> {
  opts.spine.clStatus = 'mismatch'
  const ancestor = opts.commonAncestor
  if (ancestor === undefined) return
  const pivot = opts.spine.pivotBlockNumber
  if (pivot !== undefined && ancestor < pivot) {
    postDeepReorgNotice(opts.spine, ancestor, opts.notices)
    return
  }
  const oldestUndo = opts.undoLog?.oldestBlockNumber()
  if (
    opts.undoLog !== undefined &&
    opts.writeIndex !== undefined &&
    opts.stateManager !== undefined &&
    oldestUndo !== undefined &&
    Number(ancestor) >= oldestUndo - 1
  ) {
    await opts.undoLog.rewindTo(Number(ancestor), opts.spine, opts.writeIndex, opts.stateManager)
    truncateAfterRewind(Number(ancestor), opts.truncationHooks ?? {})
    opts.onReorgRewind?.(Number(ancestor))
    return
  }
  opts.onNeedTier2Replay?.(ancestor)
}
