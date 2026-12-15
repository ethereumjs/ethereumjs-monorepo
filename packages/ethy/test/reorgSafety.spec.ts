import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { FlatStateManager } from '@ethereumjs/statemanager'
import {
  Account,
  Address,
  type BALJSONBlockAccessList,
  bytesToUnprefixedHex,
  createBlockLevelAccessListFromJSON,
  equalsBytes,
  randomBytes,
  setLengthLeft,
} from '@ethereumjs/util'
import { assert, describe, it, vi } from 'vitest'

import { ethyKeccak256 } from '../src/crypto/keccak.ts'
import { encodeRootBranch } from '../src/custody/rootBranchAssembler.ts'
import { SubtreeCustodyRegistry } from '../src/custody/subtreeCustodyRegistry.ts'
import { macroPivotExportAllowed } from '../src/custody/subtreeProofServer.ts'
import { NoticeBoard } from '../src/notify/board.ts'
import {
  appendBalTailBundle,
  readBalTailBundle,
  readBalTailManifest,
  truncateBalTailFrom,
} from '../src/persist/balTailArchive.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { StatyWriteIndex } from '../src/staty/writeIndex.ts'
import {
  ReorgUndoLog,
  capturePreBlockUndo,
  handleClExecutionMismatch,
  performTier2PivotReplay,
  shouldRecordUndoFrame,
  truncateAfterRewind,
} from '../src/sync/reorgCoordinator.ts'

function balForAddress(
  address: Address,
  balanceWei: bigint,
  slotHex?: `0x${string}`,
  slotValHex?: `0x${string}`,
): BALJSONBlockAccessList {
  return [
    {
      address: address.toString(),
      balanceChanges: [{ blockAccessIndex: '0x1', postBalance: `0x${balanceWei.toString(16)}` }],
      nonceChanges: [],
      codeChanges: [],
      storageChanges:
        slotHex !== undefined && slotValHex !== undefined
          ? [{ slot: slotHex, slotChanges: [{ blockAccessIndex: '0x1', postValue: slotValHex }] }]
          : [],
      storageReads: [],
    },
  ]
}

describe('[Ethy/ReorgSafety]', () => {
  it('(a) 1-block normal reorg: ReorgUndoLog rewinds FlatStateManager + StatyWriteIndex without _deltaStack leaks', async () => {
    const spine = createSpine('sepolia', 11155111n)
    const stateManager = new FlatStateManager()
    const writeIndex = new StatyWriteIndex(ethyKeccak256)
    const log = new ReorgUndoLog()

    const addr = new Address(new Uint8Array(20).fill(0x11))
    const slotKey = setLengthLeft(new Uint8Array([0x01]), 32)
    const slotHex = `0x${bytesToUnprefixedHex(slotKey)}` as `0x${string}`
    const accHashHex = bytesToUnprefixedHex(ethyKeccak256(addr.bytes))
    const slotHashHex = bytesToUnprefixedHex(ethyKeccak256(slotKey))

    await stateManager.putAccount(addr, new Account(0n, 100n))
    await stateManager.putStorage(addr, slotKey, new Uint8Array([0x05]))

    const h10 = randomBytes(32)
    const h11Orphan = randomBytes(32)

    const bal10 = balForAddress(addr, 200n, slotHex, '0x0a')
    const f10 = await capturePreBlockUndo(
      10,
      h10,
      new Uint8Array(32),
      bal10,
      stateManager,
      writeIndex,
    )
    await stateManager.consumeBAL(bal10)
    writeIndex.ingestVerifiedBal(10, bal10)
    log.recordFrame(f10)

    const bal11 = balForAddress(addr, 999n, slotHex, '0xff')
    const f11 = await capturePreBlockUndo(11, h11Orphan, h10, bal11, stateManager, writeIndex)
    await stateManager.consumeBAL(bal11)
    writeIndex.ingestVerifiedBal(11, bal11)
    log.recordFrame(f11)

    spine.headBlockNumber = 11n
    spine.lastVerifiedBlockNumber = 11n
    spine.balWindow = [
      { blockNumber: 11n, accountCount: 1, stateRoot: randomBytes(32) },
      { blockNumber: 10n, accountCount: 1, stateRoot: randomBytes(32) },
    ]

    assert.equal((await stateManager.getAccount(addr))?.balance, 999n)
    assert.equal(writeIndex.lastSlotWriteBlock(accHashHex, slotHashHex), 11)

    const tip = await log.rewindTo(10, spine, writeIndex, stateManager)
    assert.isTrue(equalsBytes(tip!, h10))
    assert.equal(spine.headBlockNumber, 10n)
    assert.equal(spine.balWindow.length, 1)
    assert.equal((await stateManager.getAccount(addr))?.balance, 200n)
    assert.deepEqual(
      await stateManager.getStorage(addr, slotKey),
      setLengthLeft(new Uint8Array([0x0a]), 32),
    )
    assert.equal(writeIndex.lastSlotWriteBlock(accHashHex, slotHashHex), 10)
    // Verify FlatStateManager._deltaStack was never touched (zero checkpoint leak)
    assert.equal(
      (stateManager as unknown as { _deltaStack?: unknown[] })._deltaStack?.length ?? 0,
      0,
    )
  })

  it('(b) 4-block reorg across an #A % 32 === 0 anchor: REORG_SAFETY_LAG prevents trie drift & false Byzantine bans', async () => {
    const quarantined: Array<{ anchor: bigint; peers: string[] }> = []
    const registry = new SubtreeCustodyRegistry({
      localPeerIdHex: 'aa'.repeat(32),
      buckets: [0],
      onByzantinePeers: (anchor, peers) => quarantined.push({ anchor, peers }),
    })

    const addr = new Address(new Uint8Array(20).fill(0x22))
    // Feed blocks 30..33 while live chain head is 33 -> through = 33 - 4 = 29, so 30..33 stay in lag buffer!
    registry.noteChainHead(33n)
    for (let b = 30n; b <= 33n; b += 1n) {
      await registry.applyVerifiedBal(b, balForAddress(addr, b * 10n))
    }
    // Reorg at head 33 back to block 29 (4-block reorg across anchor #32)
    await registry.rewindTo(29n)
    // Trie never applied orphaned #32, so zero drift occurred and zero anchors were poisoned
    assert.isUndefined(registry.verifiedAnchor(32n))
    assert.equal(quarantined.length, 0)

    // Verify majority-first assembly + soft-rest finality gate when non-finalized anchor #32 has disagreement
    const localSlot0 = registry.trie(0)!.branchSlotReference()
    const honestSlots = Array.from({ length: 16 }, (_, b) => {
      if (b === 0) return localSlot0
      const h = new Uint8Array(32)
      h[0] = b + 1
      return h
    })
    const stateRoot = ethyKeccak256(encodeRootBranch(honestSlots))
    for (let b = 0; b < 16; b++) {
      registry.notePeerSubtreeRoot(32n, b, `honest-1-${b}`, honestSlots[b]!)
      registry.notePeerSubtreeRoot(32n, b, `honest-2-${b}`, honestSlots[b]!)
    }
    // Single peer reports stale orphaned hash across 3 buckets (would trigger 3-bucket conflict without majority-first!)
    for (const b of [1, 2, 3]) {
      registry.notePeerSubtreeRoot(32n, b, 'orphaned-peer', new Uint8Array(32).fill(0xee))
    }
    const verified = await registry.verifyAnchor(32n, stateRoot)
    assert.isDefined(verified)
    assert.deepEqual(verified!.byzantinePeerIds, ['orphaned-peer'])
  })

  it('(c) 32-block finality-window reorg: ReorgUndoLog + balTailArchive truncation + servable hook', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-reorg-32-'))
    try {
      const spine = createSpine('sepolia', 11155111n)
      const stateManager = new FlatStateManager()
      const writeIndex = new StatyWriteIndex(ethyKeccak256)
      const log = new ReorgUndoLog()
      const addr = new Address(new Uint8Array(20).fill(0x33))

      let prevHash = new Uint8Array(32)
      let block100Hash = new Uint8Array(32)
      for (let n = 100; n <= 132; n++) {
        const hash = new Uint8Array(32)
        hash[31] = n
        if (n === 100) block100Hash = hash
        const bal = balForAddress(addr, BigInt(n * 1000))
        const balRlp = createBlockLevelAccessListFromJSON(bal).serialize()
        const frame = await capturePreBlockUndo(n, hash, prevHash, bal, stateManager, writeIndex)
        await stateManager.consumeBAL(bal)
        writeIndex.ingestVerifiedBal(n, bal)
        log.recordFrame(frame)
        appendBalTailBundle(dir, BigInt(n), new Uint8Array([0xc1, n & 0xff]), balRlp)
        prevHash = hash
      }

      assert.equal(readBalTailManifest(dir)?.latest, 132n)
      assert.equal((await stateManager.getAccount(addr))?.balance, 132_000n)

      // Rewind 32 blocks back to #100
      const tip = await log.rewindTo(100, spine, writeIndex, stateManager)
      assert.isTrue(equalsBytes(tip!, block100Hash))
      assert.equal((await stateManager.getAccount(addr))?.balance, 100_000n)

      const servableSpy = vi.fn()
      truncateAfterRewind(100, {
        truncateBalTailFrom: (fromBlock) => truncateBalTailFrom(dir, fromBlock),
        truncateServableBlocksAbove: servableSpy,
      })
      assert.equal(servableSpy.mock.calls[0]![0], 100n)
      assert.equal(readBalTailManifest(dir)?.latest, 100n)
      assert.isDefined(readBalTailBundle(dir, 100n))
      assert.isUndefined(readBalTailBundle(dir, 101n))
      assert.isUndefined(readBalTailBundle(dir, 132n))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('(d) 70-block deep non-finality reorg (>64 blocks): CL-mismatch Tier-2 pivot replay + catastrophic < pivot notice', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-reorg-70-'))
    try {
      const spine = createSpine('sepolia', 11155111n)
      spine.pivotBlockNumber = 1000n
      spine.headBlockNumber = 1100n
      spine.lastVerifiedBlockNumber = 1100n
      const stateManager = new FlatStateManager()
      const writeIndex = new StatyWriteIndex(ethyKeccak256)
      const log = new ReorgUndoLog()
      const notices = new NoticeBoard()
      const addr = new Address(new Uint8Array(20).fill(0x44))

      // Populate canonical balTailArchive for blocks 1001..1030 + orphaned blocks 1031..1100
      for (let n = 1001; n <= 1100; n++) {
        const bal = balForAddress(addr, BigInt(n * 10))
        appendBalTailBundle(
          dir,
          BigInt(n),
          new Uint8Array([0xc1, n & 0xff]),
          createBlockLevelAccessListFromJSON(bal).serialize(),
        )
      }

      // 70-block deep reorg to commonAncestor #1030 (>= pivot #1000) triggers Tier-2 pivot replay!
      let tier2Target: bigint | undefined
      await handleClExecutionMismatch({
        spine,
        notices,
        commonAncestor: 1030n,
        undoLog: log,
        writeIndex,
        stateManager,
        onNeedTier2Replay: (anc) => {
          tier2Target = anc
        },
      })
      assert.equal(tier2Target, 1030n)

      const res = await performTier2PivotReplay({
        spine,
        stateManager,
        writeIndex,
        undoLog: log,
        pivotRootDir: dir,
        commonAncestor: 1030n,
        rehydrateFromPivot: async () => {
          await stateManager.putAccount(addr, new Account(0n, 1000n))
        },
        truncationHooks: {
          truncateBalTailFrom: (from) => truncateBalTailFrom(dir, from),
        },
        notices,
      })
      assert.equal(res.outcome, 'replayed')
      if (res.outcome === 'replayed') {
        assert.equal(res.replayedTo, 1030n)
        assert.equal(res.replayedBlocks, 30)
      }
      assert.equal((await stateManager.getAccount(addr))?.balance, 10_300n)
      assert.equal(readBalTailManifest(dir)?.latest, 1030n)
      assert.isUndefined(readBalTailBundle(dir, 1031n))

      // Catastrophic rollback below pivot (#950 < #1000) posts NoticeBoard alert
      const cat = await performTier2PivotReplay({
        spine,
        stateManager,
        writeIndex,
        undoLog: log,
        pivotRootDir: dir,
        commonAncestor: 950n,
        notices,
      })
      assert.equal(cat.outcome, 'catastrophic-reset')
      notices.tick(Date.now())
      const liveNotice = notices.live(Date.now())
      assert.isNotNull(liveNotice)
      assert.equal(liveNotice!.level, 'alert')
      assert.include(liveNotice!.text, 'Deep reorg below pivot')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('shouldRecordUndoFrame() and macroPivotExportAllowed() honor finality boundaries', () => {
    assert.isFalse(shouldRecordUndoFrame(100, 200n, 150n, false))
    assert.isTrue(shouldRecordUndoFrame(160, 200n, 150n, false))
    assert.isTrue(shouldRecordUndoFrame(199, 200n, undefined, true))

    const g = 1024n
    assert.isFalse(macroPivotExportAllowed(g, 1100n, 900n, false))
    assert.isTrue(macroPivotExportAllowed(g, 1100n, g, false))
    assert.isTrue(macroPivotExportAllowed(g, g + 64n, undefined, true))
    assert.isFalse(macroPivotExportAllowed(g, g + 32n, undefined, true))
  })
})
