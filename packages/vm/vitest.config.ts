import { defineConfig, mergeConfig } from 'vitest/config'

import baseConfig from '../../config/vitest.config.mts'

export default mergeConfig(
  baseConfig,
  defineConfig({
    optimizeDeps: {
      exclude: ['kzg-wasm'],
    },
  }),
)
