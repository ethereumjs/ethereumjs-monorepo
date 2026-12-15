import { execFileSync, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, describe, it } from 'vitest'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packSmoke = process.env.ETHY_PACK_SMOKE === '1'

function stripQuotedStrings(source: string): string {
  return source.replace(/'(?:\\.|[^'\\])*'/gu, '').replace(/"(?:\\.|[^"\\])*"/gu, '')
}

describe('packSmoke', () => {
  it('skips unless ETHY_PACK_SMOKE=1', () => {
    if (packSmoke) return
    assert.isFalse(packSmoke)
  })

  it.runIf(packSmoke)('bin/ethy.mjs --help exits 0', () => {
    const res = spawnSync(process.execPath, [path.join(packageRoot, 'bin/ethy.mjs'), '--help'], {
      encoding: 'utf8',
    })
    assert.strictEqual(res.status, 0, res.stderr)
    assert.include(`${res.stdout}${res.stderr}`, 'Usage:')
  })

  it.runIf(packSmoke)('dist worker entries exist', () => {
    const paths = [
      'dist/esm/cli/main.js',
      'dist/esm/sync/snapVerifyWorkerEntry.js',
      'dist/esm/custody/subtreeBuildWorkerEntry.js',
      'dist/cjs/index.js',
    ]
    for (const rel of paths) {
      assert.isTrue(fs.existsSync(path.join(packageRoot, rel)), rel)
    }
  })

  it.runIf(packSmoke)('CJS build has no bare import.meta and loads via require()', () => {
    const files = [
      'dist/cjs/net/workerModuleUrl.js',
      'dist/cjs/sync/snapVerifyWorker.js',
      'dist/cjs/custody/parallelSubtreeBuild.js',
    ]
    for (const file of files) {
      const body = fs.readFileSync(path.join(packageRoot, file), 'utf8')
      const stripped = stripQuotedStrings(body)
      assert.notMatch(stripped, /import\.meta/u, file)
    }
    const out = execFileSync(
      process.execPath,
      [
        '-e',
        `const mod = require(${JSON.stringify(path.join(packageRoot, 'dist/cjs/index.js'))}); console.log(typeof mod.createEthyNode)`,
      ],
      { encoding: 'utf8' },
    )
    assert.strictEqual(out.trim(), 'function')
  })

  it.runIf(packSmoke)('npm pack lists binary and license files', () => {
    const json = execFileSync('npm', ['pack', '--dry-run', '--json'], {
      cwd: packageRoot,
      encoding: 'utf8',
    })
    const files = (JSON.parse(json) as Array<{ files: Array<{ path: string }> }>)[0]!.files.map(
      (f) => f.path,
    )
    for (const need of ['bin/ethy.mjs', 'LICENSE', 'NOTICE', 'dist/esm/cli/main.js']) {
      assert.include(files, need)
    }
  })
})
