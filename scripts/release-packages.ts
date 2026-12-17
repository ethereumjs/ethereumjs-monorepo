/**
 * Single source of truth for EthereumJS monorepo release package classification.
 *
 * Consumed by:
 *   - scripts/release-npm.ts
 *   - scripts/release-github.ts
 *   - scripts/release-verify.ts
 *   - scripts/dist-smoke.spec.mjs
 */

// Synchronized v10 library packages in npm publish dependency order
// (dependencies must exist on the registry before their dependents).
export const PUBLISH_ORDER: readonly string[] = [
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

// Alphabetical view of active packages (derived from PUBLISH_ORDER so the two cannot drift).
export const ACTIVE_PACKAGES: readonly string[] = [...PUBLISH_ORDER].sort()

// Deprecated, test-only, or temporarily held packages:
// own version stays unchanged; internal `@ethereumjs/*` refs are updated on bump; not published.
export const DEPS_ONLY_PACKAGES: readonly string[] = [
  // Held from synchronized v10.2.0 publish until @ethereumjs/ethy networking settles (Jan 2027)
  'devp2p',
  'ethash',
  'testdata',
]

// Independent applications (own 0.x versioning & release cadence, AGPL-3.0-only).
// Never version-bumped, dep-rewritten, or published by synchronized v10 library release scripts.
export const INDEPENDENT_PACKAGES: readonly string[] = ['ethy']

function assertManifestInvariants(): void {
  const seen = new Map<string, string>()
  const groups: ReadonlyArray<[string, readonly string[]]> = [
    ['PUBLISH_ORDER', PUBLISH_ORDER],
    ['DEPS_ONLY_PACKAGES', DEPS_ONLY_PACKAGES],
    ['INDEPENDENT_PACKAGES', INDEPENDENT_PACKAGES],
  ]

  for (const [groupName, list] of groups) {
    for (const pkg of list) {
      const prev = seen.get(pkg)
      if (prev) {
        throw new Error(
          `Release manifest conflict: "${pkg}" appears in both ${prev} and ${groupName}`,
        )
      }
      seen.set(pkg, groupName)
    }
  }
}

assertManifestInvariants()
