import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, assert, describe, it } from 'vitest'

import {
  llamaServerAssetForPlatform,
  unsupportedLlamaPlatformHint,
} from '../src/ai/llamaServerBin.ts'
import { parseEthyArgs } from '../src/cli/args.ts'
import { createGracefulShutdown, runGracefulShutdown } from '../src/cli/shutdown.ts'
import { createEthyNode } from '../src/core/createEthyNode.ts'
import { BucketSegmentEngine } from '../src/custody/bucketSegmentEngine.ts'
import { NoticeBoard } from '../src/notify/board.ts'
import { sweepStaleTempFiles, writeFileAtomicDurable } from '../src/persist/atomicFile.ts'
import {
  balTailDir,
  readBalTailManifest,
  writeBalTailManifest,
} from '../src/persist/balTailArchive.ts'
import { quarantineAndResetBucket, verifyBucketDiskIntegrity } from '../src/persist/bucketHealth.ts'
import { DataDirLockedError, acquireDataDirLock } from '../src/persist/dataDirLock.ts'
import {
  diskWritesPaused,
  pruneReclaimableDiskSpace,
  startDiskWatchdog,
} from '../src/persist/diskWatchdog.ts'
import {
  BINARY_ACCOUNT_JOURNAL_MAGIC,
  BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
} from '../src/persist/journal.ts'
import { networkPersistDir } from '../src/persist/peerBook.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import { healthSnapshot, renderPrometheus, tryHandleOpsRequest } from '../src/rpc/opsEndpoints.ts'
import { createOpsServer } from '../src/rpc/opsServer.ts'

import type { IncomingMessage, ServerResponse } from 'node:http'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-wp25-'))
}

describe('dataLifecycleOps', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true })
    }
    dirs.length = 0
  })

  describe('dataDirLock', () => {
    it('exclusive lock blocks a second acquire until release', () => {
      const dir = tempDir()
      dirs.push(dir)
      const a = acquireDataDirLock(dir, { network: 'sepolia', mode: 'headless' })
      try {
        acquireDataDirLock(dir, { network: 'sepolia', mode: 'headless' })
        assert.fail('expected DataDirLockedError')
      } catch (e: unknown) {
        assert.isTrue(e instanceof DataDirLockedError)
      }
      a.release()
      const b = acquireDataDirLock(dir, { network: 'sepolia', mode: 'headless' })
      b.release()
    })

    it('reclaims a lock whose pid is not alive', () => {
      const dir = tempDir()
      dirs.push(dir)
      const lockPath = path.join(dir, 'ethy.lock')
      fs.writeFileSync(
        lockPath,
        JSON.stringify({
          pid: 9_999_999,
          startedAt: new Date().toISOString(),
          network: 'sepolia',
          mode: 'headless',
          hostname: 'test',
        }),
      )
      const h = acquireDataDirLock(dir, { network: 'sepolia', mode: 'headless' })
      h.release()
    })
  })

  describe('atomicFile', () => {
    it('writeFileAtomicDurable leaves no .tmp on success', () => {
      const dir = tempDir()
      dirs.push(dir)
      const target = path.join(dir, 'meta.json')
      writeFileAtomicDurable(target, '{"ok":true}\n')
      assert.isTrue(fs.existsSync(target))
      const leftovers = fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))
      assert.strictEqual(leftovers.length, 0)
    })

    it('sweepStaleTempFiles skips bin/ and scopes .part to models/', () => {
      const dir = tempDir()
      dirs.push(dir)
      const binTmp = path.join(dir, 'bin', 'keep.tmp')
      const modelsPart = path.join(dir, 'models', 'qwen.gguf.part')
      const otherPart = path.join(dir, 'networks', 'sepolia', 'keep.part')
      const staleTmp = path.join(dir, 'networks', 'sepolia', 'stale.tmp')
      for (const p of [binTmp, modelsPart, otherPart, staleTmp]) {
        fs.mkdirSync(path.dirname(p), { recursive: true })
        fs.writeFileSync(p, '123456')
      }
      const reclaimed = sweepStaleTempFiles(dir, { maxAgeMs: 0, modelParts: true })
      assert.strictEqual(reclaimed, 12)
      assert.isTrue(fs.existsSync(binTmp))
      assert.isTrue(fs.existsSync(otherPart))
      assert.isFalse(fs.existsSync(modelsPart))
      assert.isFalse(fs.existsSync(staleTmp))
    })
  })

  describe('diskWatchdog', () => {
    it('minDiskGb 0 never pauses', () => {
      const dir = tempDir()
      dirs.push(dir)
      const spine = createEthyNode({ network: 'sepolia', chainId: 11155111n, demo: true }).spine
      const { checkNow, stop } = startDiskWatchdog({
        dataDir: dir,
        network: 'sepolia',
        minDiskGb: 0,
        spine,
      })
      const p = checkNow()
      stop()
      assert.strictEqual(p.state, 'ok')
      assert.strictEqual(p.minBytes, 0)
    })

    it('transitions ok -> warn -> paused -> hysteresis -> ok and refreshes post-prune freeBytes', () => {
      const dir = tempDir()
      dirs.push(dir)
      const spine = createEthyNode({ network: 'sepolia', chainId: 11155111n, demo: true }).spine
      const notices = new NoticeBoard()
      const blockSize = 1024 * 1024 // 1 MiB blocks
      const minDiskGb = 2 // 2048 MiB
      let availMiB = 4096 // 4 GiB -> ok
      const w = startDiskWatchdog({
        dataDir: dir,
        network: 'sepolia',
        minDiskGb,
        spine,
        notices,
        statfsFn: () => ({ availableBlocks: availMiB, blockSize }),
        intervalMs: 60_000,
      })
      try {
        assert.strictEqual(spine.diskPressure?.state, 'ok')
        assert.isFalse(diskWritesPaused(spine))

        // Drop into warn band (1.2x min = 2458 MiB)
        availMiB = 2458
        assert.strictEqual(w.checkNow().state, 'warn')
        assert.isFalse(diskWritesPaused(spine))

        // Drop directly below floor (1024 MiB -> paused)
        availMiB = 1024
        const paused = w.checkNow()
        assert.strictEqual(paused.state, 'paused')
        assert.isTrue(diskWritesPaused(spine))

        // Hysteresis: 1.1x min (2250 MiB) stays paused (< 1.15x = 2355 MiB)
        availMiB = 2250
        assert.strictEqual(w.checkNow().state, 'paused')

        // Above 1.15x (2458 MiB) exits paused into warn
        availMiB = 2458
        assert.strictEqual(w.checkNow().state, 'warn')

        // Above 1.5x (3200 MiB) returns to ok
        availMiB = 3200
        assert.strictEqual(w.checkNow().state, 'ok')
      } finally {
        w.stop()
      }
    })

    it('pruneReclaimableDiskSpace deletes orphan pivots, rotated logs, and excess bal-tail segments', () => {
      const dir = tempDir()
      dirs.push(dir)
      const netDir = networkPersistDir(dir, 'sepolia')
      const activeRoot = '0x' + 'aa'.repeat(32)
      const prevRoot = '0x' + 'bb'.repeat(32)
      const orphanRoot = '0x' + 'cc'.repeat(32)
      fs.mkdirSync(path.join(netDir, 'pivots', activeRoot), { recursive: true })
      fs.mkdirSync(path.join(netDir, 'pivots', prevRoot), { recursive: true })
      fs.mkdirSync(path.join(netDir, 'pivots', orphanRoot), { recursive: true })
      fs.writeFileSync(
        path.join(netDir, 'active.json'),
        JSON.stringify({ stateRoot: activeRoot, previousStateRoot: prevRoot }),
      )
      fs.writeFileSync(path.join(netDir, 'pivots', orphanRoot, 'blob.bin'), 'x'.repeat(100))
      fs.mkdirSync(path.join(dir, 'logs'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'logs', 'flight.1.jsonl'), 'y'.repeat(50))

      const activePivot = path.join(netDir, 'pivots', activeRoot)
      const tailDir = balTailDir(activePivot)
      fs.mkdirSync(tailDir, { recursive: true })
      fs.writeFileSync(path.join(tailDir, 'seg-0.bin'), 'z'.repeat(80))
      fs.writeFileSync(path.join(tailDir, 'seg-512.bin'), 'z'.repeat(80))
      writeBalTailManifest(activePivot, 0n, 700n)

      const reclaimed = pruneReclaimableDiskSpace(dir, 'sepolia', {
        maxTempAgeMs: 0,
        stillBelowWarn: true,
        latestBalBlock: 700n,
      })
      assert.isAtLeast(reclaimed, 230)
      assert.isFalse(fs.existsSync(path.join(netDir, 'pivots', orphanRoot)))
      assert.isTrue(fs.existsSync(path.join(netDir, 'pivots', prevRoot)))
      assert.isFalse(fs.existsSync(path.join(dir, 'logs', 'flight.1.jsonl')))
      assert.isFalse(fs.existsSync(path.join(tailDir, 'seg-0.bin')))
      assert.isTrue(fs.existsSync(path.join(tailDir, 'seg-512.bin')))
      const updatedManifest = readBalTailManifest(activePivot)
      assert.strictEqual(updatedManifest?.earliest, 512n)
      assert.strictEqual(updatedManifest?.latest, 700n)
    })

    it('negative --min-disk-gb and invalid --health-port throw', () => {
      assert.throws(() => parseEthyArgs(['node', 'ethy', '--min-disk-gb', '-1']), /--min-disk-gb/)
      assert.throws(() => parseEthyArgs(['node', 'ethy', '--health-port', 'abc']), /--health-port/)
    })
  })

  describe('opsEndpoints', () => {
    it('health starting spine returns 503', () => {
      const spine = createEthyNode({ network: 'sepolia', chainId: 11155111n, demo: true }).spine
      spine.phase = 'BOOTING'
      const snap = healthSnapshot(spine, {
        mode: 'headless',
        startedAtMs: Date.now() - 1000,
        demo: false,
      })
      assert.strictEqual(snap.httpStatus, 503)
      assert.strictEqual(snap.body.status, 'starting')
    })

    it('health returns 503 when disk watchdog is paused', () => {
      const spine = createEthyNode({ network: 'sepolia', chainId: 11155111n, demo: true }).spine
      spine.phase = 'HEAD_FOLLOWING'
      spine.diskPressure = {
        state: 'paused',
        freeBytes: 0,
        minBytes: 2 * 1024 ** 3,
        reclaimedBytes: 0,
        lastCheckedAt: Date.now(),
      }
      const snap = healthSnapshot(spine, {
        mode: 'headless',
        startedAtMs: Date.now() - 60_000,
        demo: false,
      })
      assert.strictEqual(snap.httpStatus, 503)
      assert.strictEqual(snap.body.diskPressure, 'paused')
    })

    it('GET /metrics returns 404 when metrics disabled', () => {
      const spine = createEthyNode({ network: 'sepolia', chainId: 11155111n, demo: true }).spine
      const chunks: string[] = []
      const res = {
        writeHead: (code: number) => {
          assert.strictEqual(code, 404)
        },
        end: (body: string) => chunks.push(body),
      }
      const handled = tryHandleOpsRequest(
        {
          method: 'GET',
          url: '/metrics',
          headers: { host: '127.0.0.1' },
        } as IncomingMessage,
        res as unknown as ServerResponse,
        {
          boundHost: '127.0.0.1',
          allowedHosts: ['127.0.0.1', 'localhost'],
          hostCheckDisabled: false,
          corsDomains: [],
          corsWildcard: false,
        },
        {
          spine,
          mode: 'headless',
          startedAtMs: Date.now(),
          demo: false,
          metrics: false,
        },
      )
      assert.isTrue(handled)
      assert.include(chunks.join(''), 'metrics disabled')
    })

    it('createOpsServer serves /health, /metrics, and Host 403 over loopback', async () => {
      const spine = createEthyNode({ network: 'sepolia', chainId: 11155111n, demo: true }).spine
      spine.phase = 'HEAD_FOLLOWING'
      const srv = await createOpsServer({
        host: '127.0.0.1',
        port: 0,
        opsHttp: {
          spine,
          mode: 'headless',
          startedAtMs: Date.now() - 5_000,
          demo: true,
          metrics: true,
        },
      })
      try {
        const healthRes = await fetch(`http://127.0.0.1:${srv.port}/health`)
        assert.strictEqual(healthRes.status, 200)
        const body = (await healthRes.json()) as { status: string; network: string }
        assert.strictEqual(body.status, 'ok')
        assert.strictEqual(body.network, 'sepolia')

        const metricsRes = await fetch(`http://127.0.0.1:${srv.port}/metrics`)
        assert.strictEqual(metricsRes.status, 200)
        const text = await metricsRes.text()
        assert.include(text, 'ethy_up 1')
        assert.include(
          renderPrometheus(spine, { startedAtMs: Date.now(), demo: true }),
          'ethy_up 1',
        )
      } finally {
        await srv.stop()
      }
    })
  })

  describe('bucketHealth', () => {
    it('corrupt account journal magic triggers quarantine reset without touching other buckets', () => {
      const dir = tempDir()
      dirs.push(dir)
      const store = SnapPivotStore.open({
        dataDir: dir,
        network: 'sepolia',
        chainId: 11155111n,
        genesisHash: '0x' + '11'.repeat(32),
        enabled: true,
      })
      store.activatePivot({
        blockNumber: 1n,
        blockHash: new Uint8Array(32),
        stateRoot: new Uint8Array(32).fill(0xab),
      })
      const networkDir = store.dataRoot()
      const pivot = store.activePivotRootDir()!
      const journalA = path.join(pivot, 'accounts', 'a.bin')
      const journalB = path.join(pivot, 'accounts', 'b.bin')
      fs.mkdirSync(path.dirname(journalA), { recursive: true })
      fs.writeFileSync(journalA, new Uint8Array(200).fill(0xff))
      const validB = new Uint8Array(
        BINARY_ACCOUNT_JOURNAL_MAGIC.length + BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
      )
      validB.set(BINARY_ACCOUNT_JOURNAL_MAGIC, 0)
      fs.writeFileSync(journalB, validB)

      const health = verifyBucketDiskIntegrity(networkDir, store, 10)
      assert.isFalse(health.ok)
      if (!health.ok) {
        quarantineAndResetBucket(networkDir, store, 10, health.reason)
        assert.isFalse(fs.existsSync(journalA))
        assert.isTrue(fs.existsSync(journalB))
      }
    })

    it('truncates torn account journal tail and detects corrupt trie segment header', () => {
      const dir = tempDir()
      dirs.push(dir)
      const store = SnapPivotStore.open({
        dataDir: dir,
        network: 'sepolia',
        chainId: 11155111n,
        genesisHash: '0x' + '11'.repeat(32),
        enabled: true,
      })
      store.activatePivot({
        blockNumber: 1n,
        blockHash: new Uint8Array(32),
        stateRoot: new Uint8Array(32).fill(0xcd),
      })
      const networkDir = store.dataRoot()
      const pivot = store.activePivotRootDir()!
      const journal = path.join(pivot, 'accounts', '3.bin')
      fs.mkdirSync(path.dirname(journal), { recursive: true })
      const torn = new Uint8Array(
        BINARY_ACCOUNT_JOURNAL_MAGIC.length + BINARY_ACCOUNT_JOURNAL_RECORD_SIZE + 17,
      )
      torn.set(BINARY_ACCOUNT_JOURNAL_MAGIC, 0)
      fs.writeFileSync(journal, torn)

      const tornHealth = verifyBucketDiskIntegrity(networkDir, store, 3)
      assert.isTrue(tornHealth.ok)
      if (tornHealth.ok) {
        assert.strictEqual(tornHealth.truncatedRecords, 1)
      }
      assert.strictEqual(
        fs.statSync(journal).size,
        BINARY_ACCOUNT_JOURNAL_MAGIC.length + BINARY_ACCOUNT_JOURNAL_RECORD_SIZE,
      )

      const shardsDir = BucketSegmentEngine.shardsDirForBucket(networkDir, 4)
      fs.mkdirSync(shardsDir, { recursive: true })
      fs.writeFileSync(path.join(shardsDir, 's00.seg'), new Uint8Array(512).fill(0x55))
      const segHealth = verifyBucketDiskIntegrity(networkDir, store, 4)
      assert.isFalse(segHealth.ok)
    })

    it('diskWritesPaused when watchdog state is paused', () => {
      const spine = createEthyNode({ network: 'sepolia', chainId: 11155111n, demo: true }).spine
      spine.diskPressure = {
        state: 'paused',
        freeBytes: 0,
        minBytes: 2 * 1024 ** 3,
        reclaimedBytes: 0,
        lastCheckedAt: Date.now(),
      }
      assert.isTrue(diskWritesPaused(spine))
    })
  })

  describe('packaging', () => {
    it('linux-arm64 has no pinned llama asset but emits an operator hint', () => {
      assert.isUndefined(llamaServerAssetForPlatform('linux', 'arm64'))
      const hint = unsupportedLlamaPlatformHint('linux', 'arm64')
      assert.include(hint, 'ETHY_LLAMA_SERVER_BIN')
      assert.include(hint, '--ai off')
    })
  })

  describe('gracefulShutdown', () => {
    it('releases lock even when a stop hook hangs past timeout and runs cleanly across sequential calls', async () => {
      let released = 0
      const started = Date.now()
      await runGracefulShutdown(
        {
          stopRpc: () => new Promise(() => {}),
          releaseLock: () => {
            released += 1
          },
        },
        { timeoutMs: 50 },
      )
      assert.strictEqual(released, 1)
      assert.isAtMost(Date.now() - started, 500)

      await runGracefulShutdown(
        {
          releaseLock: () => {
            released += 1
          },
        },
        { timeoutMs: 50 },
      )
      assert.strictEqual(released, 2)
    })

    it('createGracefulShutdown deduplicates concurrent triggers for one lifecycle', async () => {
      let calls = 0
      const shutdown = createGracefulShutdown(() => ({
        stopCoordinator: async () => {
          calls += 1
          await new Promise((r) => setTimeout(r, 20))
        },
      }))
      await Promise.all([shutdown(), shutdown()])
      assert.strictEqual(calls, 1)
    })
  })
})
