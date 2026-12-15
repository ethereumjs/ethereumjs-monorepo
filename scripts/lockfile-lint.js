import {
  ParseLockfile,
  ValidateHost,
  ValidateIntegrity,
  ValidatePackageNames,
  ValidateScheme,
} from 'lockfile-lint-api'

// Every resolved package must come from the npm registry over https, carry a sha512
// integrity hash, and resolve to a tarball of the same name it is installed under.
// Any single violation fails the check.

const lockfile = new ParseLockfile({ lockfilePath: './package-lock.json' }).parseSync()
const packages = lockfile.object

// npm aliases declared in package.json (`name:actual tarball name`).
const PACKAGE_NAME_ALIASES = [
  '@typescript/native:typescript',
  '@typescript/old:typescript',
  'typescript:@typescript/typescript6',
]

const checks = {
  host: new ValidateHost({ packages }).validate(['npm'], { emptyHostname: true }),
  scheme: new ValidateScheme({ packages }).validate(['https:']),
  integrity: new ValidateIntegrity({ packages }).validate(),
  'package names': new ValidatePackageNames({ packages }).validate(PACKAGE_NAME_ALIASES),
}

let failed = false
for (const [name, result] of Object.entries(checks)) {
  if (result.type === 'success') {
    console.log(`lockfile-lint: ${name} ok`)
    continue
  }
  failed = true
  console.error(`lockfile-lint: ${name} failed`)
  for (const error of result.errors) console.error(`  ${error.package}: ${error.message}`)
}

if (failed) process.exit(1)
