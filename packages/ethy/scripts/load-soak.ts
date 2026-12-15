/**
 * WP-19 lightweight soak: replay perf invariants for N iterations (default 20).
 *
 *   npm run perf:soak --prefix packages/ethy
 *   npm run perf:soak --prefix packages/ethy -- --iterations 100
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.join(here, '..')

let iterations = 20
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--iterations' && argv[i + 1] !== undefined) {
    iterations = Math.max(1, Number.parseInt(argv[i + 1]!, 10) || 20)
    break
  }
}

for (let n = 0; n < iterations; n++) {
  process.stdout.write(`[perf:soak] iteration ${n + 1}/${iterations}\n`)
  const vitest = spawnSync(
    'npx',
    ['vitest', 'run', 'test/perfInvariants.spec.ts', '-c', '../../config/vitest.config.mts'],
    { cwd: pkgRoot, stdio: 'inherit', shell: process.platform === 'win32' },
  )
  if (vitest.status !== 0) {
    process.exit(vitest.status === null ? 1 : vitest.status)
  }
}

process.stdout.write('[perf:soak] ok\n')
process.exit(0)