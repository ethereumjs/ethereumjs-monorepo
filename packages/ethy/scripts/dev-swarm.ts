import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

function usage(): void {
  process.stdout.write(
    `ethy:dev-swarm — local Sepolia ETHY/0 ring (WP-20)

Usage:
  npm run ethy:dev-swarm -- anchor [--full] [--custody N] [--port 30310]
  npm run ethy:dev-swarm -- joiner --connect <enode> [--verify]
  npm run ethy:dev-swarm -- hop2 --connect <enode>

See packages/ethy/work-packages/P2P-LIVE.md (Ring 1).
`,
  )
}

function runCli(extra: string[]): void {
  const cli = path.join(root, 'src/cli/main.ts')
  const child = spawn('npx', ['tsx', cli, 'sepolia', ...extra], {
    stdio: 'inherit',
    cwd: root,
  })
  child.on('exit', (code) => process.exit(code ?? 0))
}

const argv = process.argv.slice(2)
const sub = argv[0]
if (sub === undefined || sub === '--help' || sub === '-h') {
  usage()
  process.exit(0)
}

if (sub === 'anchor') {
  const full = argv.includes('--full')
  const custodyIdx = argv.indexOf('--custody')
  const portIdx = argv.indexOf('--port')
  const dataIdx = argv.findIndex((a) => a === '--data-dir' || a === '--datadir')
  const extra: string[] = [
    '--headless',
    '--snap-bootstrap',
    ...(full ? ['--full'] : custodyIdx >= 0 ? ['--custody', argv[custodyIdx + 1] ?? '4'] : ['--custody', '4']),
    '--port',
    portIdx >= 0 ? (argv[portIdx + 1] ?? '30310') : '30310',
  ]
  if (dataIdx >= 0 && argv[dataIdx + 1] !== undefined) {
    extra.push('--datadir', argv[dataIdx + 1]!)
  }
  runCli(extra)
} else if (sub === 'joiner') {
  const connectIdx = argv.indexOf('--connect')
  if (connectIdx < 0 || argv[connectIdx + 1] === undefined) {
    usage()
    process.exit(1)
  }
  const extra = [
    '--fresh',
    '--ethy-only',
    '--custody',
    '2',
    '--connect',
    argv[connectIdx + 1]!,
    '--port',
    '30311',
    '--rpc-port',
    '8546',
  ]
  runCli(extra)
} else if (sub === 'hop2') {
  const connectIdx = argv.indexOf('--connect')
  if (connectIdx < 0 || argv[connectIdx + 1] === undefined) {
    usage()
    process.exit(1)
  }
  runCli(['--fresh', '--ethy-only', '--custody', '2', '--connect', argv[connectIdx + 1]!, '--port', '30312'])
} else {
  usage()
  process.exit(1)
}