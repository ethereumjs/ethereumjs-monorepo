/**
 * Opt-in live Sepolia smoke (never CI). Three bounded child runs with cleanup in `finally`.
 */
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  evaluateLiveSepoliaSmokeCheck,
  summarizeLiveSepoliaSmoke,
} from '../src/tools/liveSepoliaSmoke.ts'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

function usage(): void {
  process.stdout.write(
    `ethy:live-smoke — opt-in Sepolia lifecycle smoke (never CI)

Usage:
  npm run ethy:live-smoke

Runs three bounded checks (~2–3 minutes) against a temp data dir.
`,
  )
}

async function rpcCall(
  rpcUrl: string,
  method: string,
  params: unknown[] = [],
): Promise<{ result?: unknown; error?: unknown } | undefined> {
  try {
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(5_000),
    })
    if (!res.ok) return undefined
    return (await res.json()) as { result?: unknown; error?: unknown }
  } catch {
    return undefined
  }
}

function runHeadless(args: string[]): {
  child: ReturnType<typeof spawn>
  parentHashSpinDetected: () => boolean
} {
  const cli = path.join(root, 'src/cli/main.ts')
  const child = spawn('npx', ['tsx', cli, 'sepolia', '--headless', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: root,
  })
  let mismatchCount = 0
  const inspect = (chunk: Buffer) => {
    const text = chunk.toString('utf8')
    const hits = text.match(/parentHash mismatch/gi)
    if (hits !== null) mismatchCount += hits.length
  }
  child.stdout?.on('data', inspect)
  child.stderr?.on('data', inspect)
  return {
    child,
    parentHashSpinDetected: () => mismatchCount >= 4,
  }
}

async function waitForHead(
  rpcUrl: string,
  deadlineMs: number,
): Promise<{ syncing: unknown; blockHex?: string }> {
  const deadline = Date.now() + deadlineMs
  while (Date.now() < deadline) {
    const syncing = await rpcCall(rpcUrl, 'eth_syncing')
    const block = await rpcCall(rpcUrl, 'eth_blockNumber')
    if (syncing?.result === false && block?.result !== undefined) {
      return { syncing: syncing.result, blockHex: String(block.result) }
    }
    await new Promise((r) => setTimeout(r, 1_500))
  }
  return { syncing: undefined }
}

async function readEthyStatus(
  rpcUrl: string,
): Promise<Record<string, unknown> | undefined> {
  const res = await rpcCall(rpcUrl, 'ethy_status')
  if (res?.result && typeof res.result === 'object' && res.result !== null) {
    return res.result as Record<string, unknown>
  }
  return undefined
}

async function machineSnapPlane(rpcUrl: string): Promise<string> {
  const status = await readEthyStatus(rpcUrl)
  const machine = (status?.machine ?? {}) as { planes?: { snap?: string } }
  return machine.planes?.snap ?? 'unknown'
}

async function machinePhase(rpcUrl: string): Promise<string> {
  const status = await readEthyStatus(rpcUrl)
  return typeof status?.phase === 'string' ? status.phase : 'unknown'
}

function stopChild(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve) => {
    if (child.killed || child.exitCode !== null) {
      resolve()
      return
    }
    child.once('exit', () => resolve())
    child.kill('SIGINT')
    setTimeout(() => {
      if (!child.killed) child.kill('SIGTERM')
    }, 4_000)
  })
}

async function main(): Promise<void> {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    usage()
    return
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-live-smoke-'))
  const checks: Array<{ label: string; verdict: 'PASS' | 'FAIL'; reasons: string[] }> = []

  try {
    const rpcPort = 18_545
    const rpcUrl = `http://127.0.0.1:${rpcPort}`

    const solo = runHeadless([
      '--data-dir',
      dataDir,
      '--rpc-port',
      String(rpcPort),
      '--custody',
      '2',
    ])
    const head1 = await waitForHead(rpcUrl, 90_000)
    const phase1 = await machinePhase(rpcUrl)
    const snap1 = await machineSnapPlane(rpcUrl)
    const status1 = await rpcCall(rpcUrl, 'ethy_status')
    const accountsSynced =
      status1?.result &&
      typeof status1.result === 'object' &&
      status1.result !== null &&
      typeof (status1.result as { totalAccountsSynced?: number }).totalAccountsSynced === 'number'
        ? (status1.result as { totalAccountsSynced: number }).totalAccountsSynced
        : 0
    checks.push({
      label: 'fresh-solo',
      ...evaluateLiveSepoliaSmokeCheck({
        label: 'fresh-solo',
        phase: phase1,
        snapPlane: snap1,
        ethSyncing: head1.syncing,
        blockNumberHex: head1.blockHex,
        accountsSynced,
        snapMounted: snap1 === 'active',
        parentHashSpinDetected: solo.parentHashSpinDetected(),
      }),
    })
    await stopChild(solo.child)

    const restart = runHeadless([
      '--data-dir',
      dataDir,
      '--rpc-port',
      String(rpcPort),
      '--custody',
      '2',
    ])
    const head2 = await waitForHead(rpcUrl, 60_000)
    const phase2 = await machinePhase(rpcUrl)
    const snap2 = await machineSnapPlane(rpcUrl)
    checks.push({
      label: 'restart-resume',
      ...evaluateLiveSepoliaSmokeCheck({
        label: 'restart-resume',
        phase: phase2,
        snapPlane: snap2,
        ethSyncing: head2.syncing,
        blockNumberHex: head2.blockHex,
        accountsSynced: 0,
        snapMounted: snap2 === 'active',
        parentHashSpinDetected: restart.parentHashSpinDetected(),
      }),
    })
    await stopChild(restart.child)

    const ethyOnlyDir = `${dataDir}-ethy-only`
    fs.mkdirSync(ethyOnlyDir, { recursive: true })
    const rpc2 = rpcPort + 1
    const ethyOnly = runHeadless([
      '--data-dir',
      ethyOnlyDir,
      '--rpc-port',
      String(rpc2),
      '--ethy-only',
      '--fresh',
    ])
    const head3 = await waitForHead(`http://127.0.0.1:${rpc2}`, 45_000)
    const phase3 = await machinePhase(`http://127.0.0.1:${rpc2}`)
    const snap3 = await machineSnapPlane(`http://127.0.0.1:${rpc2}`)
    checks.push({
      label: 'ethy-only-fresh',
      ...evaluateLiveSepoliaSmokeCheck({
        label: 'ethy-only-fresh',
        phase: phase3,
        snapPlane: snap3,
        ethSyncing: head3.syncing,
        blockNumberHex: head3.blockHex,
        accountsSynced: 0,
        snapMounted: snap3 === 'active',
        parentHashSpinDetected: ethyOnly.parentHashSpinDetected(),
      }),
    })
    await stopChild(ethyOnly.child)
  } finally {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true })
      fs.rmSync(`${dataDir}-ethy-only`, { recursive: true, force: true })
    } catch {
      // best-effort
    }
  }

  const summary = summarizeLiveSepoliaSmoke(checks)
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  process.exit(summary.verdict === 'PASS' ? 0 : 1)
}

void main()