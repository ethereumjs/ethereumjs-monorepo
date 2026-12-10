import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { postMergeGethGenesis } from '@ethereumjs/testdata'
import { intToHex } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { type ChainConfig, parseGethGenesis } from '@ethereumjs/common'
import { parseEthyArgs } from '../src/cli/args.ts'
import {
  isAmsterdamActiveAtGenesis,
  resolveGenesisFile,
  slugFromGenesis,
} from '../src/net/networkConfig.ts'
import { loadUserConfig, resolveEffectiveCustodyCount } from '../src/persist/userConfig.ts'

describe('[Ethy/WP-23a]: custom network CLI & custody', () => {
  it('parseEthyArgs accepts hoodi preset positional', () => {
    const cli = parseEthyArgs(['node', 'ethy', 'hoodi'])
    assert.strictEqual(cli.network, 'hoodi')
  })

  it('parseEthyArgs rejects unknown positional network', () => {
    assert.throws(() => parseEthyArgs(['node', 'ethy', 'nope']))
  })

  it('parseEthyArgs rejects --genesis with preset positional', () => {
    assert.throws(() => parseEthyArgs(['node', 'ethy', 'sepolia', '--genesis', './g.json']))
  })

  it('parseEthyArgs rejects --dev --custody 2', () => {
    assert.throws(() => parseEthyArgs(['node', 'ethy', '--dev', '--custody', '2']))
  })

  it('parseEthyArgs rejects --dev with --sync-mode snap', () => {
    assert.throws(() => parseEthyArgs(['node', 'ethy', '--dev', '--sync-mode', 'snap']))
  })

  it('resolveEffectiveCustodyCount genesis-default uses 16 without persisting', () => {
    const cli = parseEthyArgs(['node', 'ethy', '--genesis', './g.json'])
    const r = resolveEffectiveCustodyCount(
      { schemaVersion: 1, updatedAt: '', custodyCount: 2 },
      cli,
    )
    assert.deepEqual(r, { count: 16, persistOnBoot: false, reason: 'genesis_default' })
  })

  it('resolveEffectiveCustodyCount ignores saved custody for --dev', () => {
    const cli = parseEthyArgs(['node', 'ethy', '--dev'])
    const r = resolveEffectiveCustodyCount(
      { schemaVersion: 1, updatedAt: '', custodyCount: 2 },
      cli,
    )
    assert.deepEqual(r, { count: 16, persistOnBoot: false, reason: 'dev_default' })
  })

  it('slugFromGenesis sanitizes network names', () => {
    assert.strictEqual(slugFromGenesis('My Lab Net', 42, '0x' + 'ab'.repeat(32)), 'my-lab-net')
  })

  it('resolveGenesisFile refuses oversized files', async () => {
    const huge = new Uint8Array(33 * 1024 * 1024)
    try {
      await resolveGenesisFile({
        filePath: 'genesis.json',
        bootnodes: [],
        readFile: () => huge,
      })
      assert.fail('expected 32 MiB limit')
    } catch (e: unknown) {
      assert.match((e as Error).message, /32 MiB/)
    }
  })

  it('loadUserConfig reports missing without config.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-cfg-missing-'))
    try {
      assert.strictEqual(loadUserConfig(dir).status, 'missing')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('future amsterdamTime is not active at genesis', () => {
    const genesisTs = 1_700_000_000
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis
    customData.timestamp = intToHex(genesisTs)
    customData.config.pragueTime = genesisTs - 100
    customData.config.amsterdamTime = genesisTs + 99_999
    const chain = parseGethGenesis(customData, 'future-amsterdam') as ChainConfig
    assert.strictEqual(isAmsterdamActiveAtGenesis(chain), false)
  })
})
