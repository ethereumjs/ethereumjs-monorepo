#!/usr/bin/env node
/**
 * Release script for EthereumJS monorepo packages (runs natively via Node 22.18+ / Node 26, no tsx)
 *
 * Supports both regular releases and in-between releases (nightly, alpha, etc.)
 * Optionally publishes under a different npm scope (e.g. for fork releases).
 *
 * Security model (enforced automatically on publish):
 *   1. Refuses to run build/test scripts (`prepublishOnly`) if an npm session is already active.
 *   2. Runs `npm run prepublishOnly` (`clean`, `build`, `test`) across packages with ZERO npm credentials on disk.
 *   3. Prompts interactive `npm login` only after all checks pass.
 *   4. Publishes with `npm publish --ignore-scripts` so no third-party devDependencies run while authenticated.
 *   5. Revokes the session via `npm logout` in a `finally` block (and on SIGINT/SIGTERM).
 *
 * Usage:
 *   node scripts/release-npm.ts [--bump-version=<version>] [--publish=<tag>] [--scope=<scope>] [--start-with=<package>] [--skip-checks] [--otp=<code>]
 *
 * With no flags, runs checks, logs in, publishes current package versions under `latest`, and logs out.
 *
 * Examples:
 *   # Maintainer default (do NOT run `npm login` beforehand):
 *   node scripts/release-npm.ts --publish=latest
 *
 *   # Bump versions only (no publish)
 *   node scripts/release-npm.ts --bump-version=10.2.0
 *
 *   # Bump versions and publish
 *   node scripts/release-npm.ts --bump-version=10.2.1-nightly.1 --publish=nightly
 *
 *   # Resume an interrupted publish (dependency order in PUBLISH_ORDER)
 *   node scripts/release-npm.ts --publish=latest --start-with=util --skip-checks
 *
 *   # Fork release under a different npm scope
 *   node scripts/release-npm.ts --scope=feelyourprotocol --bump-version=8141.0.0 --publish=latest
 *
 *   # Optional: per-command OTP (CI / granular Publish token — not the usual maintainer flow)
 *   node scripts/release-npm.ts --publish=latest --skip-checks --otp=123456
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DEFAULT_SCOPE = 'ethereumjs'

// Active packages from README.md (version + dependencies updated, published)
const ACTIVE_PACKAGES = [
  'binarytree',
  'block',
  'blockchain',
  'common',
  'beacon-light',
  'e2store',
  'evm',
  'genesis',
  'mpt',
  'rlp',
  'statemanager',
  'tx',
  'util',
  'vm',
  'wallet',
]

// Dependency order for npm publish (deps must exist on the registry first)
const PUBLISH_ORDER = [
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

// Deprecated packages, testdata, and temporarily held packages (only dependencies updated, not published)
// These packages keep their own version but need @ethereumjs/* deps updated
const DEPS_ONLY_PACKAGES = [
  // Held from synchronized v10.2.0 publish until @ethereumjs/ethy networking settles (Jan 2027)
  'devp2p',
  'ethash',
  'testdata',
]

// Independent applications (own 0.x versioning & release cadence, AGPL-3.0-only).
// Never version-bumped, dep-rewritten, or published by the synchronized v10 library release script.
const INDEPENDENT_PACKAGES = ['ethy']

for (const pkg of INDEPENDENT_PACKAGES) {
  if (
    ACTIVE_PACKAGES.includes(pkg) ||
    PUBLISH_ORDER.includes(pkg) ||
    DEPS_ONLY_PACKAGES.includes(pkg)
  ) {
    throw new Error(
      `Independent package "${pkg}" must not be listed in ACTIVE_PACKAGES, PUBLISH_ORDER, or DEPS_ONLY_PACKAGES`,
    )
  }
}

interface PackageJson {
  name: string
  version: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  [key: string]: unknown
}

interface PackageInfo {
  name: string
  path: string
  oldVersion: string
  packageJson: PackageJson
}

interface ParsedArgs {
  version?: string
  tag?: string
  scope: string
  otp?: string
  startWith?: string
  skipChecks: boolean
}

function printUsage(): void {
  console.log(`Usage: node scripts/release-npm.ts [options]

Options:
  --bump-version=<version>   Update package versions and internal @ethereumjs/* refs
  --publish=<tag>            Run token-free prepublishOnly checks, npm login, publish
                             with --ignore-scripts, and automatic npm logout
  --scope=<scope>            Target npm scope (default: ${DEFAULT_SCOPE})
  --start-with=<package>     Resume publish from a package in PUBLISH_ORDER
  --skip-checks              Skip prepublishOnly checks (requires existing dist/ per package)
  --otp=<code>               Forward --otp=<code> to npm publish (CI / granular tokens)
  -h, --help                 Show this help message

Default (no --bump-version and no --publish): publishes current versions under "latest".
Do NOT run \`npm login\` beforehand — this script prompts login only after checks pass.`)
}

function parseArgs(): ParsedArgs {
  const args = process.argv.slice(2)

  if (args.includes('--help') || args.includes('-h')) {
    printUsage()
    process.exit(0)
  }

  // Extract named arguments
  const versionArg = args.find((arg) => arg.startsWith('--bump-version='))
  const publishArg = args.find((arg) => arg.startsWith('--publish='))
  const scopeArg = args.find((arg) => arg.startsWith('--scope='))
  const otpArg = args.find((arg) => arg.startsWith('--otp='))
  const startWithArg = args.find((arg) => arg.startsWith('--start-with='))
  const skipChecks = args.includes('--skip-checks')

  const version = versionArg?.split('=')[1]
  let tag = publishArg?.split('=')[1]
  const scope = scopeArg?.split('=')[1] ?? DEFAULT_SCOPE
  const otp = otpArg?.split('=')[1]
  const startWith = startWithArg?.split('=')[1]

  // No flags: publish current versions under `latest` (after a manual version bump)
  if (!version && !tag) {
    tag = 'latest'
  }

  if (startWith && INDEPENDENT_PACKAGES.includes(startWith)) {
    console.error(
      `Error: "${startWith}" is an independent package with its own release cadence and cannot be published by release-npm.ts`,
    )
    process.exit(1)
  }

  if (startWith && !PUBLISH_ORDER.includes(startWith)) {
    console.error(`Error: Unknown package "${startWith}" for --start-with`)
    console.error(`Valid packages: ${PUBLISH_ORDER.join(', ')}`)
    process.exit(1)
  }

  return { version, tag, scope, otp, startWith, skipChecks }
}

function readPackageJson(packagePath: string): PackageJson {
  const filePath = join(packagePath, 'package.json')
  const content = readFileSync(filePath, 'utf-8')
  return JSON.parse(content) as PackageJson
}

function writePackageJson(packagePath: string, packageJson: PackageJson): void {
  const filePath = join(packagePath, 'package.json')
  writeFileSync(filePath, JSON.stringify(packageJson, null, 2) + '\n', 'utf-8')
}

function updateDependencies(
  deps: Record<string, string> | undefined,
  newVersion: string,
  targetScope: string,
): Record<string, string> | undefined {
  if (!deps) return undefined

  const updated: Record<string, string> = {}
  for (const [depName, depVersion] of Object.entries(deps)) {
    if (depName.startsWith(`@${DEFAULT_SCOPE}/`)) {
      const packageName = depName.replace(`@${DEFAULT_SCOPE}/`, '')
      if (!ACTIVE_PACKAGES.includes(packageName)) {
        updated[depName] = depVersion
        continue
      }

      const prefixMatch = depVersion.match(/^([\^~])?/)
      const prefix = prefixMatch?.[1] || ''
      const newDepName = `@${targetScope}/${packageName}`
      updated[newDepName] = prefix ? `${prefix}${newVersion}` : newVersion
    } else {
      updated[depName] = depVersion
    }
  }
  return updated
}

function updatePackages(
  packages: PackageInfo[],
  newVersion: string,
  targetScope: string,
  updateVersion: boolean = true,
): void {
  const isFork = targetScope !== DEFAULT_SCOPE
  const mode = updateVersion ? 'version + deps' : 'deps only'
  console.log(`\n📦 Updating packages (${mode}) to ${newVersion}...\n`)

  for (const pkg of packages) {
    if (updateVersion) {
      console.log(`  Updating ${pkg.name}...`)
      pkg.packageJson.version = newVersion
    } else {
      console.log(`  Updating deps in ${pkg.name} (version stays at ${pkg.oldVersion})...`)
    }

    if (isFork && updateVersion) {
      pkg.packageJson.name = pkg.packageJson.name.replace(
        `@${DEFAULT_SCOPE}/`,
        `@${targetScope}/`,
      )
    }

    if (pkg.packageJson.dependencies) {
      pkg.packageJson.dependencies =
        updateDependencies(pkg.packageJson.dependencies, newVersion, targetScope) ||
        pkg.packageJson.dependencies
    }

    if (pkg.packageJson.devDependencies) {
      pkg.packageJson.devDependencies =
        updateDependencies(pkg.packageJson.devDependencies, newVersion, targetScope) ||
        pkg.packageJson.devDependencies
    }

    writePackageJson(pkg.path, pkg.packageJson)
  }

  console.log(`\n✅ All packages updated (${mode})\n`)
}

/**
 * Rewrites all `@ethereumjs/` references to `@<targetScope>/` across source,
 * compiled output, and type declarations for each active package.
 */
function rewriteImports(packages: PackageInfo[], targetScope: string): void {
  console.log(`\n🔄 Rewriting imports: @${DEFAULT_SCOPE}/ → @${targetScope}/...\n`)

  const dirs = ['src', 'dist/esm', 'dist/cjs']
  const extensions = ['.ts', '.js', '.d.ts', '.d.ts.map', '.js.map']

  let totalFiles = 0
  for (const pkg of packages) {
    let pkgCount = 0

    for (const dir of dirs) {
      const targetDir = join(pkg.path, dir)
      if (!existsSync(targetDir)) continue

      let files: string[]
      try {
        files = readdirSync(targetDir, { recursive: true, encoding: 'utf-8' }).filter((f) =>
          extensions.some((ext) => f.endsWith(ext)),
        )
      } catch {
        continue
      }

      for (const file of files) {
        const filePath = join(targetDir, file)
        const content = readFileSync(filePath, 'utf-8')
        const rewritten = content.split(`@${DEFAULT_SCOPE}/`).join(`@${targetScope}/`)
        if (rewritten !== content) {
          writeFileSync(filePath, rewritten, 'utf-8')
          pkgCount++
        }
      }
    }

    if (pkgCount > 0) {
      console.log(`  ${pkg.name}: ${pkgCount} file(s) rewritten`)
      totalFiles += pkgCount
    }
  }

  console.log(`\n✅ Imports rewritten (${totalFiles} files total)\n`)
}

/**
 * Builds all packages under the current (original) scope so that TypeScript
 * can resolve all monorepo-internal imports. Must run BEFORE any rewriting.
 *
 * Clears dist/ first to remove stale tsbuildinfo from previous (possibly
 * partially-rewritten) runs that would cause incremental compilation failures.
 */
function buildPackages(packages: PackageInfo[]): void {
  console.log('\n🧹 Cleaning dist/ directories...')
  for (const pkg of packages) {
    const distDir = join(pkg.path, 'dist')
    if (existsSync(distDir)) {
      // No shell: a checkout path with a space would make `rm -rf` delete another directory.
      rmSync(distDir, { recursive: true, force: true })
    }
  }

  console.log('\n🔨 Building all packages (pre-rewrite)...\n')
  for (const pkg of packages) {
    console.log(`  Building ${pkg.name}...`)
    const result = spawnSync('npm', ['run', 'build'], { cwd: pkg.path, encoding: 'utf-8' })
    if (result.status !== 0) {
      console.error(`  ❌ Build failed for ${pkg.name}`)
      if (result.stdout) console.error(result.stdout)
      if (result.stderr) console.error(result.stderr)
      throw new Error(`Build failed for ${pkg.name}`)
    }
  }

  console.log('\n✅ All packages built\n')
}

function packagesInPublishOrder(packages: PackageInfo[], startWith?: string): PackageInfo[] {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]))
  const ordered = PUBLISH_ORDER.map((name) => {
    const pkg = byName.get(name)
    if (!pkg) {
      throw new Error(`Publish order references unknown package: ${name}`)
    }
    return pkg
  })
  if (startWith) {
    return ordered.slice(PUBLISH_ORDER.indexOf(startWith))
  }
  return ordered
}

function getNpmWhoami(): string | null {
  const result = spawnSync('npm', ['whoami'], { encoding: 'utf-8', stdio: 'pipe' })
  if (result.status === 0 && result.stdout) {
    const user = result.stdout.trim()
    return user.length > 0 ? user : null
  }
  return null
}

function ensureNotAuthenticatedBeforeScripts(actionLabel: string): void {
  const activeUser = getNpmWhoami()
  if (activeUser) {
    console.error(`\n❌ Active npm session detected (${activeUser}).`)
    console.error(
      `   Refusing to run ${actionLabel} while an npm publish token is active in ~/.npmrc.`,
    )
    console.error(
      '   Run `npm logout` first, then re-run this script — it will run checks token-free,',
    )
    console.error(
      '   prompt `npm login`, publish with `--ignore-scripts`, and automatically `npm logout`.',
    )
    console.error('   (If checks already passed and you are resuming, pass `--skip-checks`.)\n')
    process.exit(1)
  }
}

function runPrepublishChecks(orderedPackages: PackageInfo[]): void {
  console.log(
    `\n🧪 Running prepublishOnly (clean, build, test) for ${orderedPackages.length} packages (no npm credentials on disk)...\n`,
  )

  for (const pkg of orderedPackages) {
    console.log(`\n${'─'.repeat(50)}`)
    console.log(`🔍 Checking ${pkg.packageJson.name}...`)
    console.log('─'.repeat(50))

    const result = spawnSync('npm', ['run', 'prepublishOnly'], {
      cwd: pkg.path,
      stdio: 'inherit',
    })

    if (result.status !== 0) {
      throw new Error(`prepublishOnly failed for ${pkg.packageJson.name}`)
    }

    console.log(`  ✅ ${pkg.packageJson.name} checks passed`)
  }

  console.log('\n✅ All prepublishOnly checks passed\n')
}

function verifyDistPresent(orderedPackages: PackageInfo[]): void {
  const missing = orderedPackages
    .filter((pkg) => !existsSync(join(pkg.path, 'dist')))
    .map((pkg) => pkg.packageJson.name)

  if (missing.length > 0) {
    console.error('\n❌ --skip-checks was passed, but dist/ is missing for:')
    for (const name of missing) {
      console.error(`   - ${name}`)
    }
    console.error('   Re-run without `--skip-checks` so packages are built before publishing.\n')
    process.exit(1)
  }
}

let loggedInByScript = false
let logoutDone = false

function npmLogoutIfNeeded(): void {
  if (!loggedInByScript || logoutDone) return
  logoutDone = true
  console.log('\n🔒 Revoking npm session (`npm logout`)...')
  const result = spawnSync('npm', ['logout'], { stdio: 'inherit' })
  if (result.status === 0) {
    console.log('  ✅ npm session revoked and removed from ~/.npmrc\n')
  } else {
    console.error(
      '  ⚠️  `npm logout` exited non-zero — run `npm logout` manually to revoke your session token.\n',
    )
  }
}

function installLogoutSignalHandlers(): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      npmLogoutIfNeeded()
      process.exit(signal === 'SIGINT' ? 130 : 143)
    })
  }
}

function authenticateForPublish(): void {
  const existingUser = getNpmWhoami()
  if (existingUser) {
    console.log(`\n🔐 npm authenticated as ${existingUser} (existing session)\n`)
    return
  }

  console.log(
    '\n🔐 Starting interactive `npm login` (complete 2FA in browser; accept "skip follow-up checks" if offered)...\n',
  )
  const loginResult = spawnSync('npm', ['login'], { stdio: 'inherit' })
  const userAfterLogin = getNpmWhoami()

  if (userAfterLogin) {
    loggedInByScript = true
  }

  if (loginResult.status !== 0 || !userAfterLogin) {
    throw new Error('npm login did not establish an authenticated session')
  }

  console.log(`\n🔐 npm authenticated as ${userAfterLogin} (will auto-logout after publish)\n`)
}

function publishPackages(
  orderedPackages: PackageInfo[],
  tag: string,
  otp?: string,
  startWith?: string,
): void {
  if (startWith) {
    console.log(
      `\n📦 Resuming npm publish from "${startWith}" (${orderedPackages.length} packages remaining)...\n`,
    )
  }

  console.log(`\n🚀 Publishing ${orderedPackages.length} packages with tag "${tag}" (--ignore-scripts)...\n`)

  authenticateForPublish()

  try {
    for (const pkg of orderedPackages) {
      const displayName = pkg.packageJson.name
      console.log(`  Publishing ${displayName}...`)

      const publishArgs = ['publish', `--tag=${tag}`, '--access=public', '--ignore-scripts']
      if (otp) {
        publishArgs.push(`--otp=${otp}`)
      }

      const result = spawnSync('npm', publishArgs, {
        cwd: pkg.path,
        stdio: 'inherit',
      })

      if (result.status !== 0) {
        console.error(`  ❌ Failed to publish ${displayName}`)
        const otpSuffix = otp ? ` --otp=${otp}` : ''
        console.error(
          `  To resume, run: node scripts/release-npm.ts --publish=${tag} --start-with=${pkg.name} --skip-checks${otpSuffix}`,
        )
        throw new Error(`npm publish failed for ${displayName}`)
      }

      console.log(`  ✅ ${displayName} published successfully\n`)
    }

    console.log('\n✅ All packages published\n')
  } finally {
    npmLogoutIfNeeded()
  }
}

async function main(): Promise<void> {
  const { version, tag, scope, otp, startWith, skipChecks } = parseArgs()
  const isFork = scope !== DEFAULT_SCOPE

  installLogoutSignalHandlers()

  console.log('\n' + '='.repeat(60))
  console.log('EthereumJS Release Script')
  console.log('='.repeat(60))
  console.log(`Bump version: ${version ?? 'no'}`)
  console.log(`Publish: ${tag ? `yes (tag: ${tag})` : 'no'}`)
  if (startWith) {
    console.log(`Start with: ${startWith}`)
  }
  if (skipChecks) {
    console.log('Prepublish checks: skipped (--skip-checks)')
  }
  if (isFork) {
    console.log(`Scope: @${scope} (fork release)`)
  }
  console.log('='.repeat(60) + '\n')

  const rootPath = process.cwd()
  const packagesPath = join(rootPath, 'packages')

  // Read all package.json files for active packages
  const packages: PackageInfo[] = []
  for (const packageName of ACTIVE_PACKAGES) {
    const packagePath = join(packagesPath, packageName)
    const packageJson = readPackageJson(packagePath)
    packages.push({
      name: packageName,
      path: packagePath,
      oldVersion: packageJson.version,
      packageJson,
    })
  }

  // Read package.json files for deps-only packages (deprecated + testdata)
  // Skipped entirely for fork releases (not published, rewriting would break local dev)
  const depsOnlyPackages: PackageInfo[] = []
  if (!isFork) {
    for (const packageName of DEPS_ONLY_PACKAGES) {
      const packagePath = join(packagesPath, packageName)
      const packageJson = readPackageJson(packagePath)
      depsOnlyPackages.push({
        name: packageName,
        path: packagePath,
        oldVersion: packageJson.version,
        packageJson,
      })
    }
  }

  // Display current versions
  console.log('Active packages:')
  for (const pkg of packages) {
    console.log(`  ${pkg.name}: ${pkg.oldVersion}`)
  }
  if (!isFork) {
    console.log('\nDeps-only packages (deprecated + testdata):')
    for (const pkg of depsOnlyPackages) {
      console.log(`  ${pkg.name}: ${pkg.oldVersion}`)
    }
    console.log('\nIndependent packages (excluded — separate release cadence):')
    for (const name of INDEPENDENT_PACKAGES) {
      console.log(`  ${name} (untouched)`)
    }
  }

  try {
    // Step 0: For fork releases, restore all package files to their committed
    // state. A previous failed run may have left rewritten source files and
    // modified package.json files that would break the build.
    if (isFork) {
      console.log('\n🔄 Restoring packages/ to committed state...')
      const checkoutResult = spawnSync('git', ['checkout', '--', 'packages/'], {
        cwd: rootPath,
        stdio: 'pipe',
      })
      if (checkoutResult.status === 0) {
        for (const pkg of packages) {
          pkg.packageJson = readPackageJson(pkg.path)
          pkg.oldVersion = pkg.packageJson.version
        }
        console.log('  ✅ Restored\n')
      } else {
        console.log('  ⚠️  git checkout failed (not a git repo?), continuing...\n')
      }
    }

    // Step 1: For fork releases, build all packages FIRST under the original
    // scope so TypeScript can resolve monorepo-internal dependencies.
    // After this, dist/ contains compiled output with @ethereumjs/ imports.
    if (isFork && tag) {
      ensureNotAuthenticatedBeforeScripts('fork build scripts')
      buildPackages(packages)
    }

    // Step 2: Bump versions (if --bump-version is set)
    if (version) {
      updatePackages(packages, version, scope, true)
      if (!isFork) {
        updatePackages(depsOnlyPackages, version, scope, false)
      }
    } else {
      console.log('\n📋 Skipping version bump (use --bump-version to update versions)\n')
    }

    // Step 3: Rewrite imports in src/ AND dist/ (fork releases only)
    if (isFork) {
      rewriteImports(packages, scope)
    }

    // Step 4: Run token-free prepublishOnly checks, then login, publish with
    // --ignore-scripts, and automatically log out.
    if (tag) {
      const orderedPackages = packagesInPublishOrder(packages, startWith)
      if (!isFork) {
        if (skipChecks) {
          verifyDistPresent(orderedPackages)
        } else {
          ensureNotAuthenticatedBeforeScripts('prepublishOnly (build/test)')
          runPrepublishChecks(orderedPackages)
        }
      }
      publishPackages(orderedPackages, tag, otp, startWith)
    } else {
      console.log('\n📋 Skipping publish (use --publish=<tag> or run without flags after bumping)\n')
    }

    console.log('\n' + '='.repeat(60))
    console.log('✅ Release completed successfully!')
    console.log('='.repeat(60) + '\n')
  } catch (error) {
    npmLogoutIfNeeded()
    console.error('\n' + '='.repeat(60))
    console.error('❌ Release failed!')
    console.error('='.repeat(60))
    console.error(error)
    process.exit(1)
  }
}

main().catch((error) => {
  npmLogoutIfNeeded()
  console.error('Fatal error:', error)
  process.exit(1)
})
