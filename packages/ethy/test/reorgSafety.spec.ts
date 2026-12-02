import { equalsBytes, randomBytes } from '@ethereumjs/util'
import { assert, describe, it, vi } from 'vitest'

import { ethyKeccak256 } from '../src/crypto/keccak.ts'
import { macroPivotExportAllowed } from '../src/custody/subtreeProofServer.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { StatyWriteIndex } from '../src/staty/writeIndex.ts'
import {
  ReorgUndoLog,
  shouldRecordUndoFrame,
  truncateAfterRewind,
} from '../src/sync/reorgCoordinator.ts'

describe('[Ethy/ReorgSafety]', () => {
  it('ReorgUndoLog.rewindTo() restores index maps and tip hash', async () => {
    const spine = createSpine('sepolia', 11155111n)
    const writeIndex = new StatyWriteIndex(ethyKeccak256)
    const stateManager = {
      revert: vi.fn(async () => {}),
      checkpoint: vi.fn(async () => {}),
    }
    const log = new ReorgUndoLog()
    const h1 = randomBytes(32)
    const h2 = randomBytes(32)
    const h3 = randomBytes(32)
    const snap1 = writeIndex.snapshotMaps()
    log.recordFrame(10, h1, new Uint8Array(32), snap1, true)
    const snap2 = writeIndex.snapshotMaps()
    log.recordFrame(11, h2, h1, snap2, true)
    const snap3 = writeIndex.snapshotMaps()
    log.recordFrame(12, h3, h2, snap3, true)
    spine.headBlockNumber = 12n
    spine.lastVerifiedBlockNumber = 12n
    spine.balWindow = [
      { blockNumber: 12n, accountCount: 0, stateRoot: randomBytes(32) },
      { blockNumber: 11n, accountCount: 0, stateRoot: randomBytes(32) },
    ]
    const tip = await log.rewindTo(10, spine, writeIndex, stateManager as never)
    assert.isTrue(equalsBytes(tip!, h1))
    assert.equal(spine.headBlockNumber, 10n)
    assert.equal(spine.balWindow.length, 0)
    assert.equal(stateManager.revert.mock.calls.length, 2)
  })

  it('shouldRecordUndoFrame() drops frames at or below finalized height', () => {
    assert.isFalse(shouldRecordUndoFrame(100, 200n, 150n, false))
    assert.isTrue(shouldRecordUndoFrame(160, 200n, 150n, false))
    assert.isTrue(shouldRecordUndoFrame(199, 200n, undefined, true))
  })

  it('truncateAfterRewind() invokes bal-tail and servable hooks', () => {
    const bal = vi.fn()
    const servable = vi.fn()
    truncateAfterRewind(64, {
      truncateBalTailFrom: bal,
      truncateServableBlocksAbove: servable,
    })
    assert.equal(bal.mock.calls[0]![0], 65n)
    assert.equal(servable.mock.calls[0]![0], 64n)
  })

  it('macroPivotExportAllowed() waits for CL finality or head depth', () => {
    const g = 1024n
    assert.isFalse(macroPivotExportAllowed(g, 1100n, 900n, false))
    assert.isTrue(macroPivotExportAllowed(g, 1100n, g, false))
    assert.isTrue(macroPivotExportAllowed(g, g + 64n, undefined, true))
    assert.isFalse(macroPivotExportAllowed(g, g + 32n, undefined, true))
  })
})
