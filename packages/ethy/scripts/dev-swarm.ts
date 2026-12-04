import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildDevSwarmVerifyInput, evaluateDevSwarmVerify } from '../src/tools/devSwarmVerify.ts'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
/** Well-known funded Sepolia WETH / beacon contract for cold-miss balance checks. */
const DEFAULT_SEPOLIA_PROBE_ADDRESS = '0x7b79995e5f793A07Bc00c21412e50Ecae098E7f9'

function usage(): void {
  process.stdout.write(
    `ethy:dev-swarm — local Sepolia ETHY/0 ring (WP-20)

Usage:
  npm run ethy:dev-swarm -- anchor [--full | --custody N] [--port 30310] [--rpc-port 8545] [--data-dir PATH]
  npm run ethy:dev-swarm -- joiner --connect <enode> [--custody 2] [--port 30311] [--rpc-port 8546] [--verify] [--timeout-sec 300]
  npm run ethy:dev-swarm -- hop2 --connect <enode> [--custody 2] [--port 30312] [--rpc-port 8547]

See packages/ethy/work-packages/P2P-LIVE.md (Ring 1).
`,
  )
}

function flagValue(args: string[], ...names: string[]): string | undefined {
  for (const name of names) {
    const idx = args.indexOf(name)
    if (idx >= 0 && args[idx + 1] !== undefined) return args[idx + 1]
  }
  return undefined
}

function runCli(extra: string[]): void {
  const cli = path.join(root, 'src/cli/main.ts')
  const child = spawn('npx', ['tsx', cli, 'sepolia', ...extra], {
    stdio: 'inherit',
    cwd: root,
  })
  child.on('exit', (code) => process.exit(code ?? 0))
}

async function rpcCall(
  rpcUrl: string,
  method: string,
  params: unknown[] = [],
): Promise<{ result?: unknown; error?: { code?: number; message?: string } } | undefined> {
  try {
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(4_000),
    })
    if (!res.ok) return undefined
    return (await res.json()) as { result?: unknown; error?: { code?: number; message?: string } }
  } catch {
    return undefined
  }
}

async function runJoinerWithVerify(
  extra: string[],
  rpcPort: number,
  timeoutSec: number,
  probeAddress: string,
): Promise<void> {
  const cli = path.join(root, 'src/cli/main.ts')
  const child = spawn('npx', ['tsx', cli, 'sepolia', '--headless', ...extra], {
    stdio: 'inherit',
    cwd: root,
  })
  const rpcUrl = `http://127.0.0.1:${rpcPort}`
  const startedAt = Date.now()
  const deadline = startedAt + timeoutSec * 1_000
  let lastReport: Record<string, unknown> = { verdict: 'FAIL', reason: 'timeout' }

  const cleanup = () => {
    if (!child.killed) child.kill('SIGTERM')
  }
  process.on('SIGINT', () => {
    cleanup()
    process.exit(130)
  })

  while (Date.now() < deadline) {
    if (child.exitCode !== null) break
    const statusReply = await rpcCall(rpcUrl, 'ethy_status')
    const statusResult =
      statusReply?.result !== undefined && typeof statusReply.result === 'object'
        ? (statusReply.result as Record<string, unknown>)
        : undefined
    const blockReply = await rpcCall(rpcUrl, 'eth_blockNumber')
    const balanceReply = await rpcCall(rpcUrl, 'eth_getBalance', [probeAddress, 'latest'])
    const input = buildDevSwarmVerifyInput(statusResult, balanceReply, {
      expectNonZeroBalance: true,
    })
    const verdict = evaluateDevSwarmVerify(input)
    lastReport = {
      verdict,
      elapsedSec: Math.round((Date.now() - startedAt) / 1_000),
      rpcUrl,
      blockNumber: blockReply?.result,
      phase: input.phase,
      snapPlane: input.snapPlane,
      closedBucketsMask: `0x${(input.closedBucketsMask ?? 0).toString(16)}`,
      trieBucketsBitmask: `0x${(input.trieBucketsBitmask ?? 0).toString(16)}`,
      balanceRpcOk: input.balanceRpcOk,
      balanceResult: balanceReply?.result ?? balanceReply?.error,
    }
    if (verdict === 'PASS') {
      cleanup()
      process.stdout.write(`${JSON.stringify(lastReport, null, 2)}\n`)
      process.exit(0)
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000))
  }

  cleanup()
  process.stdout.write(`${JSON.stringify(lastReport, null, 2)}\n`)
  process.exit(1)
}

const argv = process.argv.slice(2)
const sub = argv[0]
if (sub === undefined || sub === '--help' || sub === '-h') {
  usage()
  process.exit(0)
}

if (sub === 'anchor') {
  const full = argv.includes('--full')
  const custody = flagValue(argv, '--custody') ?? '4'
  const port = flagValue(argv, '--port') ?? '30310'
  const rpcPort = flagValue(argv, '--rpc-port') ?? '8545'
  const dataDir = flagValue(argv, '--data-dir', '--datadir')
  const extra: string[] = [
    '--headless',
    '--snap-bootstrap',
    ...(full ? ['--full'] : ['--custody', custody]),
    '--port',
    port,
    '--rpc-port',
    rpcPort,
  ]
  if (dataDir !== undefined) extra.push('--datadir', dataDir)
  runCli(extra)
} else if (sub === 'joiner') {
  const connect = flagValue(argv, '--connect')
  if (connect === undefined) {
    usage()
    process.exit(1)
  }
  const custody = flagValue(argv, '--custody') ?? '2'
  const port = flagValue(argv, '--port') ?? '30311'
  const rpcPort = flagValue(argv, '--rpc-port') ?? '8546'
  const dataDir = flagValue(argv, '--data-dir', '--datadir')
  const verify = argv.includes('--verify')
  const timeoutSec = Number.parseInt(flagValue(argv, '--timeout-sec') ?? '300', 10) || 300
  const probeAddress = flagValue(argv, '--probe-address') ?? DEFAULT_SEPOLIA_PROBE_ADDRESS
  const extra = [
    '--fresh',
    '--ethy-only',
    '--custody',
    custody,
    '--connect',
    connect,
    '--port',
    port,
    '--rpc-port',
    rpcPort,
  ]
  if (dataDir !== undefined) extra.push('--datadir', dataDir)
  if (verify) {
    void runJoinerWithVerify(extra, Number.parseInt(rpcPort, 10) || 8546, timeoutSec, probeAddress)
  } else {
    runCli(extra)
  }
} else if (sub === 'hop2') {
  const connect = flagValue(argv, '--connect')
  if (connect === undefined) {
    usage()
    process.exit(1)
  }
  const custody = flagValue(argv, '--custody') ?? '2'
  const port = flagValue(argv, '--port') ?? '30312'
  const rpcPort = flagValue(argv, '--rpc-port') ?? '8547'
  const dataDir = flagValue(argv, '--data-dir', '--datadir')
  const extra = [
    '--fresh',
    '--ethy-only',
    '--custody',
    custody,
    '--connect',
    connect,
    '--port',
    port,
    '--rpc-port',
    rpcPort,
  ]
  if (dataDir !== undefined) extra.push('--datadir', dataDir)
  runCli(extra)
} else {
  usage()
  process.exit(1)
}
