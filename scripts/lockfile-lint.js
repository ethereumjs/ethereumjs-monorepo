import { readFileSync } from 'node:fs'
import {
  ParseLockfile,
  ValidateHost,
  ValidateIntegrity,
  ValidatePackageNames,
  ValidateScheme,
} from 'lockfile-lint-api'

// Every resolved package must come from the npm registry over https, carry a sha512
// integrity hash, resolve to a tarball of the same name it is installed under, and
// carry no install scripts outside the explicit allowlist. Any single violation fails.

const lockfile = new ParseLockfile({ lockfilePath: './package-lock.json' }).parseSync()
const packages = lockfile.object

// npm aliases declared in package.json (`name:actual tarball name`).
const PACKAGE_NAME_ALIASES = [
  '@typescript/native:typescript',
  '@typescript/old:typescript',
  'typescript:@typescript/typescript6',
]

// Packages allowed to declare `hasInstallScript: true` in package-lock.json.
// Both ship prebuilt optional platform binaries and work under `ignore-scripts=true`.
const ALLOWED_INSTALL_SCRIPT_PACKAGES = new Set(['esbuild', 'fsevents'])

function packageNameFromLockPath(lockPath) {
  const marker = 'node_modules/'
  const idx = lockPath.lastIndexOf(marker)
  return idx === -1 ? lockPath : lockPath.slice(idx + marker.length)
}

function validateInstallScripts(lockfilePath) {
  const raw = JSON.parse(readFileSync(lockfilePath, 'utf8'))
  const errors = []
  let allowlistedCount = 0

  for (const [lockPath, meta] of Object.entries(raw.packages ?? {})) {
    if (lockPath === '' || meta.link || !meta.hasInstallScript) continue
    const pkgName = packageNameFromLockPath(lockPath)
    if (ALLOWED_INSTALL_SCRIPT_PACKAGES.has(pkgName)) {
      allowlistedCount++
      continue
    }
    errors.push({
      package: `${lockPath} (${pkgName}@${meta.version ?? 'unknown'})`,
      message: `unexpected hasInstallScript: true (not in allowlist: ${[...ALLOWED_INSTALL_SCRIPT_PACKAGES].join(', ')})`,
    })
  }

  return errors.length === 0
    ? { type: 'success', allowlistedCount }
    : { type: 'error', errors }
}

const checks = {
  host: new ValidateHost({ packages }).validate(['npm'], { emptyHostname: true }),
  scheme: new ValidateScheme({ packages }).validate(['https:']),
  integrity: new ValidateIntegrity({ packages }).validate(),
  'package names': new ValidatePackageNames({ packages }).validate(PACKAGE_NAME_ALIASES),
  'install scripts': validateInstallScripts('./package-lock.json'),
}

let failed = false
for (const [name, result] of Object.entries(checks)) {
  if (result.type === 'success') {
    const suffix =
      typeof result.allowlistedCount === 'number'
        ? ` (${result.allowlistedCount} allowlisted: ${[...ALLOWED_INSTALL_SCRIPT_PACKAGES].join(', ')})`
        : ''
    console.log(`lockfile-lint: ${name} ok${suffix}`)
    continue
  }
  failed = true
  console.error(`lockfile-lint: ${name} failed`)
  for (const error of result.errors) console.error(`  ${error.package}: ${error.message}`)
}

if (failed) process.exit(1)
