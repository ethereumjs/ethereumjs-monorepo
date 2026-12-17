import path from 'node:path'
import { fileURLToPath } from 'node:url'

import codspeedPlugin from '@codspeed/vitest-plugin'
import { configDefaults, defineConfig } from 'vitest/config'

const configDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.join(configDir, '..')

const benchPackages = [
  'binarytree',
  'block',
  'evm',
  'mpt',
  'rlp',
  'statemanager',
  'tx',
  'util',
  'vm',
] as const

const sharedExclude = [
  ...configDefaults.exclude,
  'packages/**/test/**',
  '**/test/bench/**',
  'packages/util/test/bench/**',
]

export default defineConfig({
  root: repoRoot,
  plugins: [codspeedPlugin()],
  test: {
    environment: 'node',
    include: benchPackages.flatMap((pkg) => [
      `packages/${pkg}/benchmarks/**/*.bench.ts`,
      `packages/${pkg}/benchmarks/**/*.local.bench.ts`,
    ]),
    exclude: sharedExclude,
    benchmark: {
      enabled: true,
      include: benchPackages.flatMap((pkg) => [
        `packages/${pkg}/benchmarks/**/*.bench.ts`,
        `packages/${pkg}/benchmarks/**/*.local.bench.ts`,
      ]),
      exclude: ['**/test/**'],
    },
  },
  environments: {
    ssr: {
      resolve: {
        conditions: ['@ethereumjs/source'],
      },
    },
  },
})