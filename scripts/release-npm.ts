#!/usr/bin/env tsx
/**
 * Release script for EthereumJS monorepo packages
 *
 * Supports both regular releases and in-between releases (nightly, alpha, etc.)
 * Optionally publishes under a different npm scope (e.g. for fork releases).
 *
 * Usage:
 *   tsx scripts/release-npm.ts [--bump-version=<version>] [--publish=<tag>] [--scope=<scope>] [--start-with=<package>]
 *
 * With no flags, publishes current package versions to npm under the `latest` tag.
 *
 * Examples:
 *   # Publish current versions (default tag: latest)
 *   tsx scripts/release-npm.ts
 *
 *   # Bump versions only (no publish)
 *   tsx scripts/release-npm.ts --bump-version=10.1.0
 *
 *   # Bump versions and publish
 *   tsx scripts/release-npm.ts --bump-version=10.1.1-nightly.1 --publish=nightly
 *
 *   # Publish current versions explicitly
 *   tsx scripts/release-npm.ts --publish=latest
 *
 *   # Resume an interrupted publish (dependency order in PUBLISH_ORDER)
 *   tsx scripts/release-npm.ts --publish=latest --start-with=util
 *
 * Maintainer default: `npm login` (2FA in browser; skip follow-up checks if offered),
 * then `--publish=latest` with no --otp. See release-round skill Phase 4.
 *
 *   # Fork release under a different npm scope
 *   tsx scripts/release-npm.ts --scope=feelyourprotocol --bump-version=8141.0.0 --publish=latest
 *
 *   # Optional: per-command OTP (CI / Publish-token 2FA — not the usual maintainer flow)
 *   tsx scripts/release-npm.ts --publish=latest --otp=123456
 */

import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { execSync } from 'child_process'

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
const INDEPENDENT_PACKAGES = [
  'ethy',
]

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
}

function parseArgs(): ParsedArgs {
  const args = process.argv.slice(2)

  // Extract named arguments
  const versionArg = args.find((arg) => arg.startsWith('--bump-version='))
  const publishArg = args.find((arg) => arg.startsWith('--publish='))
  const scopeArg = args.find((arg) => arg.startsWith('--scope='))
  const otpArg = args.find((arg) => arg.startsWith('--otp='))
  const startWithArg = args.find((arg) => arg.startsWith('--start-with='))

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

  return { version, tag, scope, otp, startWith }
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
  targetScope: string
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
  updateVersion: boolean = true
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
        `@${targetScope}/`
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
        files = readdirSync(targetDir, { recursive: true, encoding: 'utf-8' })
          .filter((f) => extensions.some((ext) => f.endsWith(ext)))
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
    try {
      execSync('npm run build', { cwd: pkg.path, stdio: 'pipe' })
    } catch (error: any) {
      console.error(`  ❌ Build failed for ${pkg.name}`)
      if (error.stdout) console.error(error.stdout.toString())
      throw error
    }
  }

  console.log('\n✅ All packages built\n')
}

function packagesInPublishOrder(packages: PackageInfo[]): PackageInfo[] {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]))
  return PUBLISH_ORDER.map((name) => {
    const pkg = byName.get(name)
    if (!pkg) {
      throw new Error(`Publish order references unknown package: ${name}`)
    }
    return pkg
  })
}

function verifyNpmAuth(): void {
  try {
    const user = execSync('npm whoami', { encoding: 'utf-8' }).trim()
    console.log(`\n🔐 npm authenticated as ${user}\n`)
  } catch {
    console.error('\n❌ Not authenticated with npm.')
    console.error('   Run `npm login` or configure a token in ~/.npmrc before publishing.')
    console.error('   See DEVELOPER.md (Releases) for auth options.\n')
    process.exit(1)
  }
}

function publishPackages(
  packages: PackageInfo[],
  tag: string,
  isFork: boolean,
  otp?: string,
  startWith?: string,
): void {
  const ignoreScripts = isFork ? ' --ignore-scripts' : ''
  const otpFlag = otp ? ` --otp=${otp}` : ''
  let orderedPackages = packagesInPublishOrder(packages)

  if (startWith) {
    const startIndex = PUBLISH_ORDER.indexOf(startWith)
    orderedPackages = orderedPackages.slice(startIndex)
    console.log(
      `\n📦 Resuming npm publish from "${startWith}" (${orderedPackages.length} packages remaining)...\n`,
    )
  }

  console.log(`\n🚀 Publishing packages with tag "${tag}"${isFork ? ' (--ignore-scripts)' : ''}...\n`)

  verifyNpmAuth()

  for (const pkg of orderedPackages) {
    const displayName = pkg.packageJson.name
    console.log(`  Publishing ${displayName}...`)

    try {
      execSync(`npm publish --tag=${tag} --access=public${ignoreScripts}${otpFlag}`, {
        cwd: pkg.path,
        stdio: 'inherit',
      })

      console.log(`  ✅ ${displayName} published successfully\n`)
    } catch (error) {
      console.error(`  ❌ Failed to publish ${displayName}`)
      const nextIndex = orderedPackages.indexOf(pkg) + 1
      if (nextIndex < orderedPackages.length) {
        const otpSuffix = otp ? ` --otp=${otp}` : ''
        console.error(
          `  To resume, run: tsx scripts/release-npm.ts --publish=${tag} --start-with=${orderedPackages[nextIndex].name}${otpSuffix}`,
        )
      }
      throw error
    }
  }

  console.log('\n✅ All packages published\n')
}

async function main(): Promise<void> {
  const { version, tag, scope, otp, startWith } = parseArgs()
  const isFork = scope !== DEFAULT_SCOPE

  console.log('\n' + '='.repeat(60))
  console.log('EthereumJS Release Script')
  console.log('='.repeat(60))
  console.log(`Bump version: ${version ?? 'no'}`)
  console.log(`Publish: ${tag ? `yes (tag: ${tag})` : 'no'}`)
  if (startWith) {
    console.log(`Start with: ${startWith}`)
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
      try {
        execSync('git checkout -- packages/', { cwd: rootPath, stdio: 'pipe' })
        for (const pkg of packages) {
          pkg.packageJson = readPackageJson(pkg.path)
          pkg.oldVersion = pkg.packageJson.version
        }
        console.log('  ✅ Restored\n')
      } catch {
        console.log('  ⚠️  git checkout failed (not a git repo?), continuing...\n')
      }
    }

    // Step 1: For fork releases, build all packages FIRST under the original
    // scope so TypeScript can resolve monorepo-internal dependencies.
    // After this, dist/ contains compiled output with @ethereumjs/ imports.
    if (isFork && tag) {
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

    // Step 4: Publish packages (if --publish is set)
    // Fork releases use --ignore-scripts to skip prepublishOnly (which would
    // clean + rebuild and fail since TS can't resolve the rewritten scope).
    if (tag) {
      publishPackages(packages, tag, isFork, otp, startWith)
    } else {
      console.log('\n📋 Skipping publish (use --publish=<tag> or run without flags after bumping)\n')
    }

    console.log('\n' + '='.repeat(60))
    console.log('✅ Release completed successfully!')
    console.log('='.repeat(60) + '\n')
  } catch (error) {
    console.error('\n' + '='.repeat(60))
    console.error('❌ Release failed!')
    console.error('='.repeat(60))
    console.error(error)
    process.exit(1)
  }
}

main().catch((error) => {
  console.error('Fatal error:', error)
  process.exit(1)
})

