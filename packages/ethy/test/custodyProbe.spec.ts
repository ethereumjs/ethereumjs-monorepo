import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { RLP } from '@ethereumjs/rlp'
import { bigIntToUnpaddedBytes, intToUnpaddedBytes, randomBytes } from '@ethereumjs/util'
import { assert, describe, it, vi } from 'vitest'

import { BucketSubtreeTrie } from '../src/custody/bucketSubtreeTrie.ts'
import { CustodyClaimVerifier } from '../src/custody/custodyProbe.ts'
import {
  macroExportJitterMs,
  shouldExportMacroGenerationForNode,
  shouldRetainPreviousMacroGeneration,
} from '../src/custody/subtreeProofServer.ts'
import { BAL_RETENTION_WINDOW_BLOCKS } from '../src/sync/blockCalendar.ts'
import { decideSnapResume } from '../src/sync/resumePolicy.ts'

describe('[Ethy/WP-17]: Custody probe, macro export stride, resume & storage LRU', () => {
  it('Item D: CustodyClaimVerifier verifies honest custodian and demotes mask-liars on empty/invalid/timeout', () => {
    const sent: Array<{ peer: string; payload: Uint8Array }> = []
    const demoted: Array<{ peer: string; reason: string }> = []
    const disconnected: Array<{ peer: string; reason: string }> = []
    const verifier = new CustodyClaimVerifier(
      {
        sendGetSubtreeRoots: (peer, payload) => sent.push({ peer, payload }),
        onDemote: (peer, reason) => demoted.push({ peer, reason }),
        onDisconnectInvalid: (peer, reason) => disconnected.push({ peer, reason }),
      },
      5_000,
    )

    // 1. Honest custodian claiming bucket 3 returns valid 32-byte h_3
    assert.isTrue(verifier.maybeProbeOnWitnessRequest('honest-peer', 1 << 3, 64n, 1_000))
    assert.equal(verifier.stateOf('honest-peer'), 'probing')
    const reqDecoded = RLP.decode(sent[0]!.payload) as Uint8Array[]
    const honestReply = RLP.encode([
      reqDecoded[0]!,
      bigIntToUnpaddedBytes(64n),
      [[intToUnpaddedBytes(3), randomBytes(32)]],
    ] as never)
    assert.isTrue(verifier.handleSubtreeRootsResponse('honest-peer', honestReply))
    assert.equal(verifier.stateOf('honest-peer'), 'verified')
    assert.isFalse(verifier.isDemoted('honest-peer'))

    // 2. Mask-lying peer claiming bucket 1 returns empty list -> demoted to mask-0 QoS
    assert.isTrue(verifier.maybeProbeOnWitnessRequest('liar-empty', 1 << 1, 64n, 1_000))
    const liarReq = RLP.decode(sent[1]!.payload) as Uint8Array[]
    const emptyReply = RLP.encode([liarReq[0]!, bigIntToUnpaddedBytes(64n), []] as never)
    assert.isTrue(verifier.handleSubtreeRootsResponse('liar-empty', emptyReply))
    assert.isTrue(verifier.isDemoted('liar-empty'))
    assert.equal(demoted.length, 1)
    assert.equal(demoted[0]!.peer, 'liar-empty')

    // 3. Unresponsive peer times out -> demoted
    assert.isTrue(verifier.maybeProbeOnWitnessRequest('liar-timeout', 1 << 0, 64n, 1_000))
    const expired = verifier.sweepTimeouts(6_500)
    assert.deepEqual(expired, ['liar-timeout'])
    assert.isTrue(verifier.isDemoted('liar-timeout'))
    assert.equal(disconnected.length, 0)
  })

  it('Item K: 2G/4G macro export stride, deterministic stagger & dual-generation grace window', () => {
    const nodeA = new Uint8Array(32).fill(0x01)
    const nodeB = new Uint8Array(32).fill(0x02)

    // With 2G stride, a given node exports on exactly half of 1024-block macro boundaries
    let exportedCountA = 0
    for (let k = 1n; k <= 8n; k += 1n) {
      if (
        shouldExportMacroGenerationForNode({
          anchorBlock: k * 1024n,
          nodeId: nodeA,
          strideMultiple: 2,
        })
      ) {
        exportedCountA++
      }
    }
    assert.equal(exportedCountA, 4)

    // Jitter is deterministic per (nodeId, G) and bounded inside [0, 15 min)
    const j1 = macroExportJitterMs(nodeA, 2048n)
    const j2 = macroExportJitterMs(nodeA, 2048n)
    const jOther = macroExportJitterMs(nodeB, 2048n)
    assert.equal(j1, j2)
    assert.isAtLeast(j1, 0)
    assert.isBelow(j1, 15 * 60_000)
    assert.notEqual(j1, jOther)

    // Dual-generation grace keeps G - 1024 during overlap window
    assert.isTrue(shouldRetainPreviousMacroGeneration(2100n, 2048n, 192n))
    assert.isFalse(shouldRetainPreviousMacroGeneration(2240n, 2048n, 192n))
  })

  it('Item E: partial bucket progress resumes within the 8192-block BAL retention window', () => {
    const saved = {
      pivotBlockNumber: 10_000n,
      baseSyncComplete: false,
      bucketsDoneCount: 1,
    }
    // Within 8192-block BAL horizon -> bridge-pivot (does NOT discard partial bucket progress!)
    const within = decideSnapResume({
      fresh: false,
      saved,
      head: 10_000n + BAL_RETENTION_WINDOW_BLOCKS,
      ethyBalTail: true,
    })
    assert.equal(within, 'bridge-pivot')

    // Way beyond bridgeable horizon -> reset-stale
    const expired = decideSnapResume({
      fresh: false,
      saved,
      head: 10_000n + 100_000n,
      ethyBalTail: true,
    })
    assert.equal(expired, 'reset-stale')
  })

  it('Item I: disk-backed BucketSubtreeTrie evicts clean storage tries under live anchors while pinning dirty ones', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-lru-anchor-'))
    try {
      const trie = await BucketSubtreeTrie.reopen({
        bucket: 0,
        dataDir: dir,
      })
      // Capture an active live anchor so _activeAnchors.length > 0
      trie.captureAnchor(32n)

      // Write 1 dirty contract after anchor (creates non-empty reverse-diff!)
      const dirtyAcc = new Uint8Array(32)
      dirtyAcc[0] = 0x00
      dirtyAcc[31] = 0x01
      const slot = new Uint8Array(32)
      slot[31] = 0x01
      await trie.applyStorageBatch(dirtyAcc, [{ key: slot, value: new Uint8Array([0x42]) }])

      // Open 300 untouched contracts (exceeding MAX_HOT_STORAGE_TRIES = 256)
      for (let i = 2; i <= 300; i++) {
        const acc = new Uint8Array(32)
        acc[0] = 0x00
        acc[30] = (i >> 8) & 0xff
        acc[31] = i & 0xff
        await trie.applyStorageBatch(acc, [])
      }

      const hotSize = (trie as unknown as { _storage: Map<string, unknown> })._storage.size
      assert.isAtMost(hotSize, 256)
      // Dirty contract with active reverse-diff stayed pinned in RAM!
      const dirtyHex = Buffer.from(dirtyAcc).toString('hex')
      assert.isTrue((trie as unknown as { _storage: Map<string, unknown> })._storage.has(dirtyHex))
      // Sanity: vi import used if needed
      assert.isFunction(vi.fn)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
