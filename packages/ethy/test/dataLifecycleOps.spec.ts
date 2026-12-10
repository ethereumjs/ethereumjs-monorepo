import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, assert, describe, it } from 'vitest'

import {
  llamaServerAssetForPlatform,
  unsupportedLlamaPlatformHint,
} from '../src/ai/llamaServerBin.ts'
import { parseEthyArgs } from '../src/cli/args.ts'
import { runGracefulShutdown } from '../src/cli/shutdown.ts'
import { createEthyNode } from '../src/core/createEthyNode.ts'
import { writeFileAtomicDurable } from '../src/persist/atomicFile.ts'
import { quarantineAndResetBucket, verifyBucketDiskIntegrity } from '../src/persist/bucketHealth.ts'
import { DataDirLockedError, acquireDataDirLock } from '../src/persist/dataDirLock.ts'
import { diskWritesPaused, startDiskWatchdog } from '../src/persist/diskWatchdog.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import { healthSnapshot, tryHandleOpsRequest } from '../src/rpc/opsEndpoints.ts'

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
  })

  describe('diskWatchdog', () => {
    it('minDiskGb 0 never pauses', () => {
      const spine = createEthyNode({ network: 'sepolia', chainId: 11155111n, demo: true }).spine
      const { checkNow } = startDiskWatchdog({
        dataDir: tempDir(),
        network: 'sepolia',
        minDiskGb: 0,
        spine,
      })
      const p = checkNow()
      assert.strictEqual(p.state, 'ok')
      assert.strictEqual(p.minBytes, 0)
    })

    it('negative --min-disk-gb parse throws', () => {
      try {
        parseEthyArgs(['node', 'ethy', '--min-disk-gb', '-1'])
        assert.fail('expected throw')
      } catch (e: unknown) {
        assert.match((e as Error).message, /--min-disk-gb/)
      }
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
      const chunks: Buffer[] = []
      const res = {
        writeHead: (code: number) => {
          assert.strictEqual(code, 404)
        },
        end: (body: string) => chunks.push(Buffer.from(body)),
      }
      const handled = tryHandleOpsRequest(
        {
          method: 'GET',
          url: '/metrics',
          headers: { host: '127.0.0.1' },
        } as import('node:http').IncomingMessage,
        res as unknown as import('node:http').ServerResponse,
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
    })
  })

  describe('bucketHealth', () => {
    it('corrupt account journal magic triggers quarantine reset', () => {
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
      const journal = path.join(pivot, 'accounts', 'a.bin')
      fs.mkdirSync(path.dirname(journal), { recursive: true })
      fs.writeFileSync(journal, Buffer.alloc(200, 0xff))
      const health = verifyBucketDiskIntegrity(networkDir, store, 10)
      assert.isFalse(health.ok)
      if (!health.ok) {
        quarantineAndResetBucket(networkDir, store, 10, health.reason)
        assert.isFalse(fs.existsSync(journal))
      }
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
    it('releases lock even when a stop hook hangs past timeout', async () => {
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
    })
  })
})
