import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { assert, describe, it } from 'vitest'

import { createEthyNode } from '../src/core/createEthyNode.ts'
import { EthyFlightRecorder } from '../src/persist/flightRecorder.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { recordDiagnostic } from '../src/spine/diagnostics.ts'

describe('[Ethy/Persist]: Flight Recorder logs', () => {
  it('writes ethy.log, errors.log, and structured events.jsonl with size-capped rotation', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-logs-'))
    const node = createEthyNode({
      network: 'sepolia',
      chainId: 11155111n,
      dataDir,
      enableFlightRecorder: true,
    })

    recordDiagnostic(node.spine, {
      subsystem: 'snap',
      severity: 'info',
      message: 'Bucket 0x0 accepted 1500 accounts',
      bucketIndex: 0,
    })
    recordDiagnostic(node.spine, {
      subsystem: 'devp2p',
      severity: 'warn',
      peerId: 'abcd1234567890ef',
      message: 'TOO_MANY_PEERS (remote dropped us)',
    })
    node.flightRecorder?.recordPulse()
    node.flightRecorder?.stop()

    const paths = node.flightRecorder!.paths
    assert.isTrue(fs.existsSync(paths.generalLogPath))
    assert.isTrue(fs.existsSync(paths.errorsLogPath))
    assert.isTrue(fs.existsSync(paths.jsonlLogPath))

    const general = fs.readFileSync(paths.generalLogPath, 'utf8')
    const errors = fs.readFileSync(paths.errorsLogPath, 'utf8')
    const jsonlLines = fs
      .readFileSync(paths.jsonlLogPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)

    assert.include(general, 'Bucket 0x0 accepted 1500 accounts')
    assert.include(general, 'TOO_MANY_PEERS')
    assert.notInclude(errors, 'Bucket 0x0 accepted 1500 accounts')
    assert.include(errors, 'TOO_MANY_PEERS')
    assert.isTrue(jsonlLines.some((r) => r.kind === 'pulse'))
    assert.isTrue(jsonlLines.some((r) => r.kind === 'diag' && r.sev === 'warn'))

    // Verify rotation when maxFileBytes is exceeded
    const tinyRecorder = new EthyFlightRecorder({
      dataDir,
      network: 'sepolia',
      spine: createSpine('sepolia', 11155111n),
      enabled: true,
      maxFileBytes: 120,
    })
    tinyRecorder.start()
    for (let i = 0; i < 6; i++) {
      tinyRecorder.recordDiagnostic({
        timestamp: Date.now(),
        subsystem: 'snap',
        severity: 'warn',
        message: `rotation-test-${i}`,
      })
      tinyRecorder.flushSync()
    }
    tinyRecorder.stop()
    assert.isTrue(fs.existsSync(paths.generalLogPath.replace(/\.log$/, '.1.log')))
  })

  it('logs actual BAL_CATCHUP progress and RLPx/DNS counters on zero-peer pulses', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-logs-bal-'))
    const spine = createSpine('sepolia', 11155111n)
    spine.phase = 'BAL_CATCHUP'
    spine.syncTransport = 'ethy'
    spine.balCatchUp = { fromBlock: 12_260_006n, applied: 777, total: 4_095, blocksPerSec: 0 }
    spine.discovery = {
      boundAddress: '0.0.0.0',
      boundUdpPort: 30310,
      boundTcpPort: 30310,
      tablePeers: 32,
      discoveryMode: 'active',
      activeCapabilities: ['eth71', 'ethy0'],
      maxPeers: 12,
      minEthyPeers: 2,
      ethyDiscoveryTag: true,
      bootstrap: { attempts: 2, ok: 2, fail: 0 },
      dns: { attempts: 18, peersAdded: 280, forkRejected: 12, resolver: 'system' },
      rlpx: {
        dials: 317,
        connected: 59,
        statusOk: 5,
        disconnects: {},
        handshakeRejects: { slots: 55 },
      },
      dpt: { banSkips: 0, bansIssued: 0 },
    }
    const recorder = new EthyFlightRecorder({
      dataDir,
      network: 'sepolia',
      spine,
      enabled: true,
    })
    recorder.start()
    recorder.recordPulse()
    recorder.stop()

    const general = fs.readFileSync(recorder.paths.generalLogPath, 'utf8')
    assert.include(general, 'phase=BAL_CATCHUP transport=ethy pct=19% ')
    assert.include(general, 'bal=777/4095')
    assert.include(general, 'rlpx=317d/59c/5ok/55full dns=280/12rej')

    const pulseRow = fs
      .readFileSync(recorder.paths.jsonlLogPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((r) => r.kind === 'pulse')
    assert.equal(pulseRow?.pct, 19)
    assert.equal(pulseRow?.balTarget, 4095)
    assert.deepEqual(pulseRow?.dns, { attempts: 18, peersAdded: 280, forkRejected: 12 })
  })

  it('prints single applied BAL count in HEAD_FOLLOWING and flags event-loop lag', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-logs-head-'))
    const spine = createSpine('sepolia', 11155111n)
    spine.phase = 'HEAD_FOLLOWING'
    spine.syncTransport = 'ethy'
    spine.streamedBalCount = 0
    spine.appliedBalCount = 4129
    spine.runtimeHealth = {
      sampledAtMs: Date.now(),
      rssMb: 1650.4,
      heapUsedMb: 710.2,
      externalMb: 110,
      arrayBuffersMb: 100,
      eventLoopP50Ms: 21,
      eventLoopP99Ms: 1234.6,
    }
    const recorder = new EthyFlightRecorder({
      dataDir,
      network: 'sepolia',
      spine,
      enabled: true,
    })
    recorder.start()
    recorder.recordPulse()
    recorder.stop()

    const general = fs.readFileSync(recorder.paths.generalLogPath, 'utf8')
    assert.include(general, 'bal=4129 ')
    assert.notInclude(general, 'bal=0/4129')
    assert.include(general, 'elP99=1235ms rss=1650MB')
  })

  it('logs real custody percentage in [PULSE] during HEAD_FOLLOWING custody SNAP gap-fill', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-logs-custody-'))
    const spine = createSpine('sepolia', 11155111n)
    spine.phase = 'HEAD_FOLLOWING'
    spine.syncTransport = 'snap'
    spine.custodySnapGapFillActive = true
    spine.custodyBuckets = [0x3, 0xb]
    spine.closedBucketsMask = 0
    spine.custodyBucketSyncPct = { 0x3: 10, 0xb: 2 }
    spine.totalAccountsSynced = 2_480_000
    const recorder = new EthyFlightRecorder({
      dataDir,
      network: 'sepolia',
      spine,
      enabled: true,
    })
    recorder.start()
    recorder.recordPulse()
    recorder.stop()

    const general = fs.readFileSync(recorder.paths.generalLogPath, 'utf8')
    assert.include(general, 'pct=6%')
    assert.include(general, 'custody=0/2(6%)')
    assert.notInclude(general, 'pct=100%')
  })
})
