import { configDefaults, defineConfig, mergeConfig } from 'vitest/config'

import baseConfig from '../../config/vitest.config.browser.mts'

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      exclude: [
        ...configDefaults.exclude,
        // default export for minimist
        // wrong ethereum-tests path reference (../ is stripped)
        'test/transactionRunner.spec.ts',
        'test/eip-4844.spec.ts',
        'test/eip-7594.spec.ts',
        'test/t9n.spec.ts',
        'test/wasmCrypto.spec.ts',
      ],
    },
  }),
)
