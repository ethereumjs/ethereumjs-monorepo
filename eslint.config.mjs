// Single ESLint config for the whole monorepo. Packages have no config of their
// own: `eslint <path>` from any package directory finds this file, and package
// specific rules live below as `files: ['packages/<name>/…']` blocks.
//
// Type-aware rules read one `tsconfig.lint.json` per package, so linting one
// file only builds that package's program (see `packageParserConfigs`).

import pluginJs from '@eslint/js'
import importPlugin from 'eslint-plugin-import'
import { existsSync, readdirSync } from 'fs'
import { dirname, join } from 'path'
import tseslint from 'typescript-eslint'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))

// One explicit tsconfig per package. A single `project` glob would make
// typescript-eslint try every package's tsconfig in turn for each file.
const packageParserConfigs = readdirSync(join(__dirname, 'packages'))
  .filter((dir) => existsSync(join(__dirname, 'packages', dir, 'tsconfig.lint.json')))
  .map((dir) => ({
    files: [`packages/${dir}/**`],
    languageOptions: {
      parserOptions: { project: `./packages/${dir}/tsconfig.lint.json` },
    },
  }))

/** @type {import('eslint').Linter.Config[]} */
export default [
  {
    ignores: [
      '**/benchmarks',
      '**/coverage',
      '**/dist/*',
      '**/docs/**',
      '**/node_modules',
      '**/recipes/**',
      '**/rlp.cjs',
      '**/scripts/**',
      '**/typedoc.*',
      '**/vitest.config.*',
      '**/vite.*.ts',
      '**/*bundle*.js',
      '**/ethereum-tests/**',
      '**/execution-spec-tests/**',
      'archive/**',
      '.claude/**',
      '.cursor/**',
      'config/**',
      '**/devnets/**',
      '**/eslint/**',
      '*.mjs',
    ],
  },
  { files: ['**/*.{js,mjs,cjs,ts,cts,mts}'] },
  {
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        sourceType: 'module',
        tsconfigRootDir: __dirname,
      },
    },
  },
  ...packageParserConfigs,
  pluginJs.configs.recommended,
  ...tseslint.configs.recommended,
  importPlugin.flatConfigs.recommended,
  {
    rules: {
      'no-restricted-imports': ['error'],
      'no-restricted-syntax': [
        'error',
        {
          selector: "ThrowStatement > NewExpression[callee.name='Error']",
          message:
            'Throwing default JS Errors is not allowed. Only throw `EthereumJSError` (see the util package)',
        },
      ],
      'no-restricted-globals': [
        'error',
        {
          name: 'Buffer',
          message: 'The use of Buffer is not allowed.',
        },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'interface',
          format: ['PascalCase', 'camelCase'],
          custom: {
            regex: '^I[A-Z]',
            match: false,
          },
        },
      ],
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/prefer-nullish-coalescing': 'off',
      '@typescript-eslint/restrict-plus-operands': 'off',
      '@typescript-eslint/return-await': 'error',
      '@typescript-eslint/strict-boolean-expressions': ['error'],
      '@typescript-eslint/no-use-before-define': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
      '@typescript-eslint/no-unused-expressions': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/ban-ts-comment': 'warn',
      '@typescript-eslint/no-empty-object-type': [
        'error',
        {
          allowInterfaces: 'with-single-extends',
          allowObjectTypes: 'always',
        },
      ],
      // Checked by the Biome linter instead (biome.json): eqeqeq → noDoubleEquals,
      // no-debugger → noDebugger, no-var → noVar, import/no-cycle → noImportCycles,
      // import/no-default-export → noDefaultExport. Keep them off here; the
      // recommended presets above would otherwise turn some back on.
      'no-console': 'warn',
      'no-debugger': 'off',
      'no-dupe-class-members': 'off',
      'no-extra-semi': 'off',
      'no-unused-vars': 'off',
      'no-var': 'off',
      'object-shorthand': 'error',
      'prefer-const': 'error',
      'import/default': 'off',
      'import/export': 'error',
      'import/exports-last': 'off',
      'import/first': 'error',
      'import/group-exports': 'off',
      'import/named': 'off',
      'import/namespace': 'off',
      'import/no-absolute-path': 'error',
      'import/no-anonymous-default-export': 'error',
      'import/no-cycle': 'off',
      'import/no-deprecated': 'off',
      'import/no-duplicates': 'error',
      'import/no-dynamic-require': 'off',
      'import/no-mutable-exports': 'error',
      'import/no-self-import': 'error',
      'import/no-unused-modules': 'error',
      'import/no-unresolved': 'off',
      'import/no-useless-path-segments': 'error',
      'import/no-webpack-loader-syntax': 'error',
      'import/order': 'off',
    },
  },
  {
    files: ['**/*.ts'],
    ignores: ['**/examples/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../**/*.js', './**/*.js'],
              message: 'use .ts extensions in relative imports',
            },
          ],
        },
      ],
    },
  },
  {
    plugins: {
      i: importPlugin,
    },
    files: ['**/src/**/*.ts', '**/bin/**/*.ts'],
    rules: {
      'i/no-extraneous-dependencies': 'error',
    },
  },
  {
    files: ['**/*.js', '**/*.cjs', '**/*.cts'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      'no-undef': 'off',
    },
  },
  {
    files: ['**/examples/**', '**/benchmarks/*.ts'],
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      'no-restricted-syntax': 'off',
    },
  },
  {
    files: ['**/test/**/*.ts'],
    rules: {
      'no-restricted-syntax': 'off',
      'no-restricted-properties': [
        'error',
        {
          object: 'assert',
          property: 'ok',
          message: 'Usage of assert.ok is forbidden because it relies on truthiness.',
        },
        {
          object: 'assert',
          property: 'notOk',
          message: 'Usage of assert.notOk is forbidden because it relies on falseness.',
        },
      ],
    },
  },

  // Package-specific overrides (formerly packages/*/eslint.config.mjs).
  {
    // Plain `Error` throws are tolerated in these execution-layer packages.
    files: ['packages/{evm,statemanager,vm}/**'],
    rules: {
      'no-restricted-syntax': 'off',
    },
  },
  {
    files: [
      'packages/blockchain/test/sim/**',
      'packages/{evm,vm}/test/util.ts',
      'packages/{evm,vm}/test/tester/**',
    ],
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['packages/evm/test/util.ts', 'packages/evm/test/tester/**'],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
  {
    files: ['packages/wallet/**'],
    rules: {
      'no-prototype-builtins': 'warn',
    },
  },
  {
    files: ['packages/wallet/test/index.spec.ts'],
    rules: {
      'no-console': 'off',
    },
  },
]
