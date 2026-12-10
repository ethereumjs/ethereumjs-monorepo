import { configDefaults, defineConfig, mergeConfig } from 'vitest/config'

import baseConfig from '../../config/vitest.config.browser.mts'

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      exclude: [
        ...configDefaults.exclude,
        // File-backed store: Node.js only (node:fs, temp dirs)
        'test/store.spec.ts',
      ],
    },
  }),
)
