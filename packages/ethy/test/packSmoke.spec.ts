import { execFileSync } from 'node:child_process'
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
    const out = execFileSync(process.execPath, [path.join(packageRoot, 'bin/ethy.mjs'), '--help'], {
      encoding: 'utf8',
    })
    assert.include(out, 'Usage:')
  })

  it.runIf(packSmoke)('dist worker entries exist', () => {
    const paths = [
      'dist/esm/cli/main.js',
      'dist/esm/sync/snapVerifyWorkerEntry.js',
      'dist/esm/custody/subtreeBuildWorkerEntry.js',
    ]
    for (const rel of paths) {
      assert.isTrue(fs.existsSync(path.join(packageRoot, rel)), rel)
    }
  })

  it.runIf(packSmoke)('CJS build has no bare import.meta outside strings', () => {
    const rels = [
      'dist/cjs/net/workerModuleUrl.js',
      'dist/cjs/sync/snapVerifyWorker.js',
      'dist/cjs/custody/parallelSubtreeBuild.js',
    ]
    for (const rel of rels) {
      const body = fs.readFileSync(path.join(packageRoot, rel), 'utf8')
      const stripped = stripQuotedStrings(body)
      assert.notMatch(stripped, /import\.meta/u, rel)
    }
  })

  it.runIf(packSmoke)('npm pack lists binary and license files', () => {
    const json = execFileSync('npm', ['pack', '--dry-run', '--json'], {
      cwd: packageRoot,
      encoding: 'utf8',
    })
    const files = (JSON.parse(json) as Array<{ files: Array<{ path: string }> }>)[0]!.files.map(
      (f) => f.path,
    )
    for (const need of ['package/bin/ethy.mjs', 'package/LICENSE', 'package/NOTICE']) {
      assert.include(files, need)
    }
  })
})
