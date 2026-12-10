#!/usr/bin/env node
/**
 * ESLint runner for the monorepo.
 *
 * Runs one ESLint process per package, from the repo root, a few at a time.
 * Each process builds only that package's type program, so memory stays low.
 * A single process for the whole repo runs out of heap. Running from the root
 * keeps paths in `eslint-suppressions.json` stable.
 *
 * Usage (from the repo root or any package directory):
 *   node config/cli/eslint.mjs              lint the current package, or all packages from the root
 *   node config/cli/eslint.mjs <paths...>   lint files or directories (relative to cwd)
 *   node config/cli/eslint.mjs --changed    lint files changed against the merge-base with master
 *
 * Flags:
 *   --changed   Committed, staged, unstaged and untracked changes since the merge-base
 *   --fix       Apply autofixes
 *   --prune     Drop suppressions for violations that no longer occur
 *   --suppress  Add the current violations to eslint-suppressions.json (avoid; fix instead)
 *
 * Env: ESLINT_JOBS caps the parallel processes (default: min(cpus, 4)).
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const ESLINT_BIN = join(ROOT, 'node_modules/eslint/bin/eslint.js')
const LINTABLE = /\.(ts|mts|cts|js|mjs|cjs)$/

const args = process.argv.slice(2)
const flags = new Set(args.filter((a) => a.startsWith('--')))
const paths = args.filter((a) => !a.startsWith('--'))
for (const flag of flags) {
  if (!['--changed', '--fix', '--prune', '--suppress'].includes(flag)) {
    console.error(`Unknown flag: ${flag}`)
    process.exit(2)
  }
}

const lintPackages = readdirSync(join(ROOT, 'packages')).filter((dir) =>
  existsSync(join(ROOT, 'packages', dir, 'tsconfig.lint.json')),
)

/** `packages/<name>/...` → `<name>`, if it is a lintable package. */
function packageOf(rootRelative) {
  const [top, name] = rootRelative.split(/[\\/]/)
  return top === 'packages' && lintPackages.includes(name) ? name : null
}

function git(...gitArgs) {
  return execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }).trim()
}

function changedFiles() {
  let base = ''
  for (const ref of ['origin/HEAD', 'origin/master', 'master']) {
    try {
      base = git('merge-base', 'HEAD', ref)
      break
    } catch {
      // try the next candidate
    }
  }
  const files = new Set(git('ls-files', '--others', '--exclude-standard').split('\n'))
  for (const line of git('diff', '--name-only', '--diff-filter=d', base || 'HEAD').split('\n')) {
    files.add(line)
  }
  return [...files].filter((f) => f !== '' && LINTABLE.test(f) && existsSync(join(ROOT, f)))
}

/** Map of package → root-relative targets for that package. */
function targetsByPackage() {
  const groups = new Map()
  const add = (name, target) => {
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(target)
  }

  let targets
  if (flags.has('--changed')) {
    targets = changedFiles()
  } else if (paths.length > 0) {
    targets = paths.map((p) => relative(ROOT, resolve(process.cwd(), p)))
  } else {
    const cwdPackage = packageOf(relative(ROOT, process.cwd()))
    targets = [cwdPackage === null ? 'packages' : `packages/${cwdPackage}`]
  }

  for (const target of targets) {
    const normalized = target.split(sep).join('/') || '.'
    const name = packageOf(normalized)
    if (name !== null) {
      add(name, normalized)
    } else if (normalized === '.' || normalized === 'packages') {
      for (const pkg of lintPackages) add(pkg, `packages/${pkg}`)
    } else if (existsSync(join(ROOT, normalized)) && statSync(join(ROOT, normalized)).isFile()) {
      // Outside any lintable package (root scripts, config): not covered by ESLint.
    } else if (!existsSync(join(ROOT, normalized))) {
      console.error(`No such path: ${target}`)
      process.exit(2)
    }
  }
  return groups
}

function runEslint(name, targets, eslintFlags) {
  return new Promise((resolvePromise) => {
    const child = spawn(
      process.execPath,
      [ESLINT_BIN, '--no-warn-ignored', '--color', ...eslintFlags, ...targets],
      { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let output = ''
    child.stdout.on('data', (d) => (output += d))
    child.stderr.on('data', (d) => (output += d))
    child.on('close', (code) => resolvePromise({ name, code: code ?? 1, output }))
  })
}

const groups = targetsByPackage()
if (groups.size === 0) {
  console.log('[eslint] nothing to lint')
  process.exit(0)
}

const eslintFlags = []
if (flags.has('--fix')) eslintFlags.push('--fix')
if (flags.has('--prune')) eslintFlags.push('--prune-suppressions')
if (flags.has('--suppress')) eslintFlags.push('--suppress-all')
// Suppression rewrites share one file: run those one package at a time.
const writesSuppressions = flags.has('--prune') || flags.has('--suppress')
const jobs = writesSuppressions
  ? 1
  : Number(process.env.ESLINT_JOBS) || Math.min(availableParallelism(), 4)

const queue = [...groups.entries()]
const failed = []
const started = Date.now()
console.log(`[eslint] ${queue.length} package(s), ${jobs} at a time`)

async function worker() {
  while (queue.length > 0) {
    const [name, targets] = queue.shift()
    const t0 = Date.now()
    const result = await runEslint(name, targets, eslintFlags)
    const secs = ((Date.now() - t0) / 1000).toFixed(1)
    const status = result.code === 0 ? 'ok' : `exit ${result.code}`
    console.log(`[eslint] ${name}: ${status} (${secs}s)`)
    if (result.output.trim() !== '') console.log(result.output.trimEnd())
    if (result.code !== 0) failed.push(name)
  }
}

await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, worker))

const total = ((Date.now() - started) / 1000).toFixed(1)
if (failed.length > 0) {
  console.error(`[eslint] failed: ${failed.join(', ')} (${total}s)`)
  console.error(
    '[eslint] Fix the errors above. If a suppression is reported unused, run `npm run lint:prune`.',
  )
  process.exit(1)
}
console.log(`[eslint] clean (${total}s)`)
