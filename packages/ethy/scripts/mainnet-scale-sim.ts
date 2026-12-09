/**
 * WP-19 scale gate (local, not CI): struct + memory invariants under a 1 GiB heap cap.
 *
 *   npm run perf:scale --prefix packages/ethy
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.join(here, '..')
const repoRoot = path.join(pkgRoot, '../..')
const nodeOpts = '--max-old-space-size=1024'

function runVitest(spec: string, cwd: string): number {
  const vitest = spawnSync(
    'npx',
    ['vitest', 'run', spec, '-c', path.join(repoRoot, 'config/vitest.config.mts')],
    {
      cwd,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: { ...process.env, NODE_OPTIONS: nodeOpts },
    },
  )
  return vitest.status === null ? 1 : vitest.status
}

let code = runVitest('test/perfInvariants.spec.ts', pkgRoot)
if (code !== 0) process.exit(code)

code = runVitest('test/serve/ethyServer.spec.ts', path.join(repoRoot, 'packages/devp2p'))
process.exit(code)