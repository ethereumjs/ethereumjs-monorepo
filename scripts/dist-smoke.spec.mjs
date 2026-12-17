import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// Active v10 packages published by scripts/release-npm.ts (dependency order).
const ACTIVE_PACKAGES = [
  'rlp',
  'util',
  'wallet',
  'common',
  'beacon-light',
  'binarytree',
  'genesis',
  'tx',
  'mpt',
  'block',
  'e2store',
  'statemanager',
  'evm',
  'blockchain',
  'vm',
]

const GENESIS_SUBPATHS = ['holesky', 'hoodi', 'mainnet', 'sepolia']

describe('built dist packages (ESM, CJS, packaging hygiene)', () => {
  for (const dir of ACTIVE_PACKAGES) {
    const pkgDir = join(REPO_ROOT, 'packages', dir)
    const pkgJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
    const pkgName = pkgJson.name

    it(`${pkgName} packaging metadata and built entry points`, () => {
      assert.equal(pkgJson.types, 'dist/cjs/index.d.ts', 'top-level types field')
      assert.equal(pkgJson.repository?.directory, `packages/${dir}`, 'repository.directory')
      assert.ok(existsSync(join(pkgDir, 'LICENSE')), 'LICENSE file exists')

      // Never ship dist/*.tsbuildinfo in npm tarballs
      assert.ok(Array.isArray(pkgJson.files), 'files array exists')
      assert.ok(!pkgJson.files.includes('dist'), 'files must list dist/esm & dist/cjs, not raw dist')
      assert.ok(pkgJson.files.includes('dist/esm'), 'files includes dist/esm')
      assert.ok(pkgJson.files.includes('dist/cjs'), 'files includes dist/cjs')

      // Exports: explicit types, no generic "typescript" condition that collides with consumers
      const dot = pkgJson.exports?.['.']
      assert.ok(dot, 'exports["."] exists')
      assert.equal(dot.import?.typescript, undefined, 'no generic typescript condition in import')
      assert.equal(dot.require?.typescript, undefined, 'no generic typescript condition in require')
      assert.equal(dot.import?.types, './dist/esm/index.d.ts', 'import.types')
      assert.equal(dot.require?.types, './dist/cjs/index.d.ts', 'require.types')

      for (const rel of [
        pkgJson.main,
        pkgJson.module,
        pkgJson.types,
        dot.import.types,
        dot.import.default,
        dot.require.types,
        dot.require.default,
        './dist/esm/package.json',
        './dist/cjs/package.json',
      ]) {
        assert.ok(existsSync(join(pkgDir, rel)), `built file exists: ${rel}`)
      }
    })

    it(`${pkgName} loads cleanly via Node ESM import() and CJS require()`, async () => {
      const esm = await import(pkgName)
      const cjs = require(pkgName)
      assert.ok(Object.keys(esm).length > 0, 'ESM module has exports')
      assert.ok(Object.keys(cjs).length > 0, 'CJS module has exports')
    })
  }

  for (const net of GENESIS_SUBPATHS) {
    it(`@ethereumjs/genesis/${net} subpath loads via ESM and CJS with types`, async () => {
      const pkgDir = join(REPO_ROOT, 'packages', 'genesis')
      const pkgJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
      const sub = pkgJson.exports?.[`./${net}`]
      assert.ok(sub, `exports["./${net}"] exists`)
      assert.equal(sub.import?.typescript, undefined)
      assert.equal(sub.require?.typescript, undefined)
      assert.ok(existsSync(join(pkgDir, sub.import.types)), `ESM types exist for ${net}`)
      assert.ok(existsSync(join(pkgDir, sub.require.types)), `CJS types exist for ${net}`)

      const esm = await import(`@ethereumjs/genesis/${net}`)
      const cjs = require(`@ethereumjs/genesis/${net}`)
      assert.ok(Object.keys(esm).length > 0)
      assert.ok(Object.keys(cjs).length > 0)
    })
  }
})
