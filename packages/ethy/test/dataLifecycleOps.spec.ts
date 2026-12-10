import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, assert, describe, it } from 'vitest'

import { parseEthyArgs } from '../src/cli/args.ts'
import { runGracefulShutdown } from '../src/cli/shutdown.ts'
import { createEthyNode } from '../src/core/createEthyNode.ts'
import { writeFileAtomicDurable } from '../src/persist/atomicFile.ts'
import { DataDirLockedError, acquireDataDirLock } from '../src/persist/dataDirLock.ts'
import { startDiskWatchdog } from '../src/persist/diskWatchdog.ts'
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
