import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Common, type GenesisState } from '@ethereumjs/common'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import { hexToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { ethyKeccak256, initEthyKeccak } from '../src/crypto/keccak.ts'
import { SubtreeCustodyRegistry } from '../src/custody/subtreeCustodyRegistry.ts'
import { resolveDevNetwork } from '../src/net/networkConfig.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import {
  MAX_GENESIS_ALLOC_ACCOUNTS,
  genesisBalEligible,
  materializeGenesisPivot,
  noteEmptyGenesisBalPeer,
} from '../src/sync/genesisBalBootstrap.ts'

describe('[Ethy/WP-23a]: genesis → BAL bootstrap', () => {
  it('genesisBalEligible for --dev without connect', async () => {
    const resolved = await resolveDevNetwork()
    assert.strictEqual(
      genesisBalEligible({
        resolved,
        syncMode: 'auto',
        connectCount: 0,
        hasDiskPivot: false,
        fresh: true,
      }),
      true,
    )
    assert.strictEqual(
      genesisBalEligible({
        resolved,
        syncMode: 'auto',
        connectCount: 1,
        hasDiskPivot: false,
        fresh: true,
      }),
      false,
    )
  })

  it('materializeGenesisPivot for dev alloc matches state root', async () => {
    await initEthyKeccak()
    const resolved = await resolveDevNetwork()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-genesis-bal-'))
    const store = SnapPivotStore.open({
      dataDir: dir,
      network: 'dev',
      chainId: resolved.chainId,
      genesisHash: resolved.genesisHash,
      enabled: true,
    })
    const common = new Common({
      chain: resolved.chain,
      hardfork: resolved.hardfork,
      customCrypto: { keccak256: ethyKeccak256 },
    })
    const sm = createFlatStateManager({ common, maxResidentAccounts: 10_000 })
    const registry = new SubtreeCustodyRegistry({
      localPeerIdHex: 'aa'.repeat(32),
      buckets: Array.from({ length: 16 }, (_, i) => i),
      snapStore: store,
    })
    const hash = resolved.genesisHash.startsWith('0x')
      ? resolved.genesisHash.slice(2)
      : resolved.genesisHash
    const result = await materializeGenesisPivot({
      alloc: resolved.genesisAlloc,
      expectedStateRoot: resolved.genesisStateRoot,
      genesisHash: hexToBytes(`0x${hash}`),
      stateManager: sm,
      snapStore: store,
      registry,
      custodyBuckets: Array.from({ length: 16 }, (_, i) => i),
      fullCustody: true,
    })
    assert.strictEqual(result.ok, true)
    if (result.ok) {
      assert.strictEqual(result.stateRoot.length, 32)
    }
  })

  it('refuses alloc above cap', async () => {
    const huge: Record<string, string> = {}
    for (let i = 0; i < MAX_GENESIS_ALLOC_ACCOUNTS + 1; i++) {
      huge[`0x${i.toString(16).padStart(40, '0')}`] = '1'
    }
    const result = await materializeGenesisPivot({
      alloc: huge as GenesisState,
      expectedStateRoot: new Uint8Array(32),
      stateManager: {} as never,
      snapStore: {} as never,
      registry: {} as never,
      custodyBuckets: [0],
      fullCustody: true,
    })
    assert.deepEqual(result, { ok: false, reason: 'alloc_too_large' })
  })

  it('empty BAL peer tracker exhausts after two failures each', () => {
    const tracker = { failures: new Map<string, number>(), diagnosticPosted: false }
    const peers = ['a', 'b']
    assert.strictEqual(noteEmptyGenesisBalPeer(tracker, 'a', peers), 'continue')
    assert.strictEqual(noteEmptyGenesisBalPeer(tracker, 'a', peers), 'continue')
    assert.strictEqual(noteEmptyGenesisBalPeer(tracker, 'b', peers), 'continue')
    assert.strictEqual(noteEmptyGenesisBalPeer(tracker, 'b', peers), 'exhausted')
  })
})
