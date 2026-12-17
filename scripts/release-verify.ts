#!/usr/bin/env node
/**
 * Pre- and post-publish verification script for synchronized EthereumJS v10 releases.
 * Runs natively on Node 22.18+ / Node 26 (no tsx).
 *
 * Usage:
 *   node scripts/release-verify.ts --pre=<version> [--fast]
 *   node scripts/release-verify.ts --post=<version> [--skip-smoke]
 *
 * Modes:
 *   --pre=<version>    Verify package versions, internal deps, package-lock.json,
 *                      CHANGELOG headers & cleared `## Unreleased` sections, and
 *                      repo build/type/dist/API/example/VM gates.
 *                      Pass `--fast` to run only metadata + CHANGELOG checks.
 *
 *   --post=<version>   Verify all active packages on npm (`npm view`), GitHub
 *                      releases (`gh release view`), and a fresh temp-dir
 *                      `npm install @ethereumjs/vm@<version> --prefer-online`
 *                      ESM + CJS smoke test.
 *                      Pass `--skip-smoke` to skip the temp-dir install test.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { extractReleaseNotes } from './release-github.ts'
import { ACTIVE_PACKAGES, DEPS_ONLY_PACKAGES, INDEPENDENT_PACKAGES } from './release-packages.ts'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_SLUG = 'ethereumjs/ethereumjs-monorepo'

interface PackageJson {
  name: string
  version: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

interface PackageLock {
  packages?: Record<
    string,
    {
      version?: string
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
  >
}

interface ParsedArgs {
  mode: 'pre' | 'post'
  version: string
  fast: boolean
  skipSmoke: boolean
}

function printUsage(): void {
  console.log(`Usage:
  node scripts/release-verify.ts --pre=<version> [--fast]
  node scripts/release-verify.ts --post=<version> [--skip-smoke]

Options:
  --pre=<version>    Pre-publish metadata, CHANGELOG, and build/test verification
  --post=<version>   Post-publish npm, GitHub release, and fresh-dir install smoke
  --fast             With --pre: only run fast metadata + CHANGELOG checks
  --skip-smoke       With --post: skip the temp-dir npm install smoke test
  -h, --help         Show this help message`)
}

function parseArgs(): ParsedArgs {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    printUsage()
    process.exit(0)
  }

  const preArg = args.find((a) => a.startsWith('--pre='))
  const postArg = args.find((a) => a.startsWith('--post='))

  if ((preArg && postArg) || (!preArg && !postArg)) {
    console.error('Error: specify exactly one of --pre=<version> or --post=<version>.\n')
    printUsage()
    process.exit(1)
  }

  const mode = preArg ? 'pre' : 'post'
  const version = (preArg ?? postArg)!.split('=')[1]
  if (!version) {
    console.error(`Error: missing version value for --${mode}=<version>.`)
    process.exit(1)
  }

  return {
    mode,
    version,
    fast: args.includes('--fast'),
    skipSmoke: args.includes('--skip-smoke'),
  }
}

function readJson<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, 'utf-8')) as T
}

function checkUnreleasedEmpty(changelogPath: string): string | null {
  const content = readFileSync(changelogPath, 'utf-8')
  const lines = content.split('\n')

  let inUnreleased = false
  const leftover: string[] = []

  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (inUnreleased) break
      if (/^##\s+Unreleased\b/i.test(line)) {
        inUnreleased = true
        continue
      }
    } else if (inUnreleased && line.trim().length > 0) {
      leftover.push(line.trim())
    }
  }

  if (leftover.length > 0) {
    return `non-empty "## Unreleased" section still present (first line: "${leftover[0].slice(0, 60)}")`
  }
  return null
}

function runCommand(label: string, cmd: string, args: string[], cwd = REPO_ROOT): boolean {
  console.log(`\n▶ ${label}: ${cmd} ${args.join(' ')}`)
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit' })
  if (res.status !== 0) {
    console.error(`  ❌ ${label} failed (exit ${res.status ?? 'unknown'})`)
    return false
  }
  console.log(`  ✅ ${label} passed`)
  return true
}

function runPre(version: string, fast: boolean): void {
  console.log(`\n=== Pre-publish verification for v${version} ===\n`)
  const errors: string[] = []
  const activeSet = new Set(ACTIVE_PACKAGES)

  // 1. Manifest completeness
  const known = new Set([...ACTIVE_PACKAGES, ...DEPS_ONLY_PACKAGES, ...INDEPENDENT_PACKAGES])
  const onDisk = readdirSync(join(REPO_ROOT, 'packages'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(REPO_ROOT, 'packages', d.name, 'package.json')))
    .map((d) => d.name)
    .sort()

  for (const dir of onDisk) {
    if (!known.has(dir)) {
      errors.push(`manifest: packages/${dir} is not listed in scripts/release-packages.ts`)
    }
  }
  for (const name of known) {
    if (!onDisk.includes(name)) {
      errors.push(`manifest: "${name}" in scripts/release-packages.ts does not exist on disk`)
    }
  }

  // 2. Package versions & internal @ethereumjs/* refs
  const checkDeps = (pkgLabel: string, deps: Record<string, string> | undefined, field: string) => {
    if (!deps) return
    for (const [depName, depRange] of Object.entries(deps)) {
      if (!depName.startsWith('@ethereumjs/')) continue
      const short = depName.slice('@ethereumjs/'.length)
      if (!activeSet.has(short)) continue
      const normalized = depRange.replace(/^[\^~]/, '')
      if (normalized !== version) {
        errors.push(`${pkgLabel} ${field}.${depName}: expected ${version}, found ${depRange}`)
      }
    }
  }

  for (const pkg of ACTIVE_PACKAGES) {
    const pkgJson = readJson<PackageJson>(join(REPO_ROOT, 'packages', pkg, 'package.json'))
    if (pkgJson.version !== version) {
      errors.push(`packages/${pkg}/package.json: version is ${pkgJson.version}, expected ${version}`)
    }
    checkDeps(`packages/${pkg}`, pkgJson.dependencies, 'dependencies')
    checkDeps(`packages/${pkg}`, pkgJson.devDependencies, 'devDependencies')
  }

  for (const pkg of DEPS_ONLY_PACKAGES) {
    const pkgJson = readJson<PackageJson>(join(REPO_ROOT, 'packages', pkg, 'package.json'))
    checkDeps(`packages/${pkg} (deps-only)`, pkgJson.dependencies, 'dependencies')
    checkDeps(`packages/${pkg} (deps-only)`, pkgJson.devDependencies, 'devDependencies')
  }

  // 3. package-lock.json workspace sync
  const lockPath = join(REPO_ROOT, 'package-lock.json')
  if (existsSync(lockPath)) {
    const lock = readJson<PackageLock>(lockPath)
    for (const pkg of ACTIVE_PACKAGES) {
      const entry = lock.packages?.[`packages/${pkg}`]
      if (!entry) {
        errors.push(`package-lock.json: missing workspace entry "packages/${pkg}"`)
      } else if (entry.version !== version) {
        errors.push(
          `package-lock.json: packages/${pkg} is ${entry.version}, expected ${version} (run \`npm install --package-lock-only\`)`,
        )
      }
    }
  } else {
    errors.push('package-lock.json: file not found')
  }

  // 4. Root round-hub CHANGELOG + per-package CHANGELOGs (and cleared ## Unreleased)
  const rootChangelogPath = join(REPO_ROOT, 'CHANGELOG.md')
  if (!existsSync(rootChangelogPath)) {
    errors.push('CHANGELOG.md (root round hub): file missing')
  } else {
    try {
      extractReleaseNotes(rootChangelogPath, version)
    } catch (error) {
      errors.push(`CHANGELOG.md (root round hub): ${(error as Error).message}`)
    }
    const unreleasedErr = checkUnreleasedEmpty(rootChangelogPath)
    if (unreleasedErr) {
      errors.push(`CHANGELOG.md (root round hub): ${unreleasedErr}`)
    }
  }

  for (const pkg of ACTIVE_PACKAGES) {
    const changelogPath = join(REPO_ROOT, 'packages', pkg, 'CHANGELOG.md')
    if (!existsSync(changelogPath)) {
      errors.push(`packages/${pkg}/CHANGELOG.md: file missing`)
      continue
    }
    try {
      extractReleaseNotes(changelogPath, version)
    } catch (error) {
      errors.push(`packages/${pkg}/CHANGELOG.md: ${(error as Error).message}`)
    }
    const unreleasedErr = checkUnreleasedEmpty(changelogPath)
    if (unreleasedErr) {
      errors.push(`packages/${pkg}/CHANGELOG.md: ${unreleasedErr}`)
    }
  }

  if (errors.length > 0) {
    console.error(`❌ Metadata / CHANGELOG checks failed (${errors.length} issue(s)):\n`)
    for (const err of errors) {
      console.error(`  - ${err}`)
    }
    console.error('')
    process.exit(1)
  }

  console.log(
    `✅ Metadata, internal deps, package-lock.json, and CHANGELOGs verified for all ${ACTIVE_PACKAGES.length} active packages.`,
  )

  if (fast) {
    console.log('\n(--fast set: skipping build/type/dist/API/example/VM gates)\n')
    return
  }

  const gates: ReadonlyArray<[string, string, string[], string?]> = [
    ['Typecheck workspaces', 'npm', ['run', 'tsc', '--workspaces']],
    ['Build workspaces', 'npm', ['run', 'build', '--workspaces']],
    ['Dist packaging smoke', 'node', ['--test', 'scripts/dist-smoke.spec.mjs']],
    [
      'Public API snapshots',
      'node',
      ['--import', 'tsx/esm', '--test', 'scripts/public-api-snapshot.spec.mjs'],
    ],
    ['Embedded README examples', 'npm', ['run', 'examples:check']],
    ['VM API tests (classic)', 'npm', ['run', 'test:API'], join(REPO_ROOT, 'packages', 'vm')],
    ['VM API tests (binary)', 'npm', ['run', 'test:API:binary'], join(REPO_ROOT, 'packages', 'vm')],
  ]

  let allGreen = true
  for (const [label, cmd, args, cwd] of gates) {
    if (!runCommand(label, cmd, args, cwd)) {
      allGreen = false
      break
    }
  }

  console.log('')
  if (!allGreen) {
    console.error('❌ Pre-publish verification failed.\n')
    process.exit(1)
  }
  console.log(`✅ All pre-publish checks passed for v${version}!\n`)
}

function runPost(version: string, skipSmoke: boolean): void {
  console.log(`\n=== Post-publish verification for v${version} ===\n`)
  const errors: string[] = []

  // 1. npm registry check
  console.log(`🔍 Checking npm registry for ${ACTIVE_PACKAGES.length} active packages...`)
  for (const pkg of ACTIVE_PACKAGES) {
    const fullName = `@ethereumjs/${pkg}`
    const res = spawnSync('npm', ['view', fullName, 'version'], { encoding: 'utf-8', stdio: 'pipe' })
    const live = res.stdout?.trim() ?? ''
    if (res.status !== 0 || live !== version) {
      console.error(`  ❌ ${fullName}: expected ${version}, got "${live || 'error'}"`)
      errors.push(`npm: ${fullName} version is "${live || 'error'}" (expected ${version})`)
    } else {
      console.log(`  ✅ ${fullName}@${live}`)
    }
  }

  // 2. GitHub releases check (per-package + round hub v<version> as Latest)
  console.log(`\n🔍 Checking GitHub releases for ${ACTIVE_PACKAGES.length} active packages + round hub...`)
  for (const pkg of ACTIVE_PACKAGES) {
    const tag = `@ethereumjs/${pkg}@${version}`
    const res = spawnSync(
      'gh',
      ['release', 'view', tag, '--repo', REPO_SLUG, '--json', 'tagName,body'],
      { encoding: 'utf-8', stdio: 'pipe' },
    )
    if (res.status !== 0) {
      console.error(`  ❌ ${tag}: missing GitHub release`)
      errors.push(`github: missing release ${tag}`)
      continue
    }
    try {
      const parsed = JSON.parse(res.stdout) as { tagName?: string; body?: string }
      const body = (parsed.body ?? '').trim()
      if (body.length === 0 || body === `Release ${version}`) {
        console.error(`  ❌ ${tag}: release body is empty or placeholder`)
        errors.push(`github: ${tag} has empty/placeholder release notes`)
      } else {
        console.log(`  ✅ ${tag} (${body.split('\n').length} lines)`)
      }
    } catch {
      errors.push(`github: failed to parse release metadata for ${tag}`)
    }
  }

  const roundTag = `v${version}`
  const roundRes = spawnSync(
    'gh',
    ['release', 'view', roundTag, '--repo', REPO_SLUG, '--json', 'tagName,body,isLatest'],
    { encoding: 'utf-8', stdio: 'pipe' },
  )
  if (roundRes.status !== 0) {
    console.error(`  ❌ ${roundTag}: missing round-level GitHub release`)
    errors.push(`github: missing round hub release ${roundTag}`)
  } else {
    try {
      const parsed = JSON.parse(roundRes.stdout) as {
        tagName?: string
        body?: string
        isLatest?: boolean
      }
      const body = (parsed.body ?? '').trim()
      if (body.length === 0 || body === `Release ${version}`) {
        console.error(`  ❌ ${roundTag}: round hub release body is empty or placeholder`)
        errors.push(`github: ${roundTag} has empty/placeholder release notes`)
      } else if (!parsed.isLatest) {
        console.error(`  ❌ ${roundTag}: exists but is not marked Latest`)
        errors.push(`github: ${roundTag} is not marked Latest`)
      } else {
        console.log(`  ✅ ${roundTag} [LATEST] (${body.split('\n').length} lines)`)
      }
    } catch {
      errors.push(`github: failed to parse round hub metadata for ${roundTag}`)
    }
  }

  // 3. Fresh temp-dir install smoke
  if (!skipSmoke) {
    console.log(`\n🧪 Running fresh temp-dir install smoke for @ethereumjs/vm@${version}...`)
    const smokeDir = mkdtempSync(join(tmpdir(), 'ethereumjs-post-verify-'))
    try {
      const init = spawnSync('npm', ['init', '-y'], { cwd: smokeDir, stdio: 'pipe' })
      if (init.status !== 0) {
        errors.push('smoke: `npm init -y` failed in temp dir')
      } else {
        const install = spawnSync(
          'npm',
          ['install', `@ethereumjs/vm@${version}`, '--prefer-online', '--ignore-scripts'],
          { cwd: smokeDir, stdio: 'inherit' },
        )
        if (install.status !== 0) {
          errors.push(`smoke: \`npm install @ethereumjs/vm@${version} --prefer-online\` failed`)
        } else {
          const esmScript = join(smokeDir, 'smoke.mjs')
          writeFileSync(
            esmScript,
            `import { createVM } from '@ethereumjs/vm'\nconst vm = await createVM()\nif (!vm) throw new Error('createVM failed')\nconsole.log('ESM ok')\n`,
            'utf-8',
          )
          const cjsScript = join(smokeDir, 'smoke.cjs')
          writeFileSync(
            cjsScript,
            `const { createVM } = require('@ethereumjs/vm')\ncreateVM().then((vm) => { if (!vm) throw new Error('createVM failed'); console.log('CJS ok') })\n`,
            'utf-8',
          )
          const esmRes = spawnSync('node', [esmScript], { cwd: smokeDir, stdio: 'inherit' })
          if (esmRes.status !== 0) errors.push('smoke: ESM import + createVM() failed')
          const cjsRes = spawnSync('node', [cjsScript], { cwd: smokeDir, stdio: 'inherit' })
          if (cjsRes.status !== 0) errors.push('smoke: CJS require + createVM() failed')
        }
      }
    } finally {
      rmSync(smokeDir, { recursive: true, force: true })
    }
  }

  console.log('')
  if (errors.length > 0) {
    console.error(`❌ Post-publish verification found ${errors.length} issue(s):\n`)
    for (const err of errors) {
      console.error(`  - ${err}`)
    }
    console.error('')
    process.exit(1)
  }

  console.log(`✅ Post-publish verification passed for v${version}!\n`)
}

const { mode, version, fast, skipSmoke } = parseArgs()
if (mode === 'pre') {
  runPre(version, fast)
} else {
  runPost(version, skipSmoke)
}
