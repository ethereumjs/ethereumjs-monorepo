/**
 * WP-19 scale gate (local, not CI): struct + memory invariants.
 *
 *   npm run perf:scale --prefix packages/ethy
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.join(here, '..')

const vitest = spawnSync(
  'npx',
  ['vitest', 'run', 'test/perfInvariants.spec.ts', '-c', '../../config/vitest.config.mts'],
  { cwd: pkgRoot, stdio: 'inherit', shell: process.platform === 'win32' },
)

process.exit(vitest.status === null ? 1 : vitest.status)