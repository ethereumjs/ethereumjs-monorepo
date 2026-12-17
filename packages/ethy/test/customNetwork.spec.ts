import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createBlockHeader } from '@ethereumjs/block'
import {
  type ChainConfig,
  Common,
  Hardfork,
  Holesky,
  Hoodi,
  parseGethGenesis,
} from '@ethereumjs/common'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import { postMergeGethGenesis } from '@ethereumjs/testdata'
import { bytesToBigInt, bytesToHex, createAddressFromString, intToHex } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { parseEthyArgs } from '../src/cli/args.ts'
import { initEthyKeccak } from '../src/crypto/keccak.ts'
import { SubtreeCustodyRegistry } from '../src/custody/subtreeCustodyRegistry.ts'
import { createDevSealingStateManager } from '../src/dev/devVmState.ts'
import { HardforkTracker, hardforkForHeaderRlp } from '../src/net/chainHardfork.ts'
import {
  amsterdamActivateAtForChain,
  isAmsterdamActiveAtGenesis,
  resolveDevNetwork,
  resolveGenesisFile,
  resolvePresetNetwork,
  slugFromGenesis,
} from '../src/net/networkConfig.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import {
  loadUserConfig,
  mergeUserConfig,
  resolveEffectiveCustodyCount,
} from '../src/persist/userConfig.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import {
  eip7928ActiveAtHardfork,
  formatAmsterdamWaitNotice,
  materializeGenesisPivot,
} from '../src/sync/genesisBalBootstrap.ts'
import { diagnosticsTableWidget, peersTableWidget } from '../src/tools/diagnose.ts'

describe('[Ethy/WP-23a]: custom network CLI, custody, wait & persistence', () => {
  it('parseEthyArgs accepts --genesis, --bootnodes, and --network-name', () => {
    const enode =
      'enode://a979fbfdcc24940a1c89aeff579243c3a0e444e3dca35c7e3657766a8c4d94f1d38e99c900d338d8968bf73ae4ed05552a193107a39d3f2c2203744eae3a9a57@127.0.0.1:30303'
    const cli = parseEthyArgs([
      'node',
      'ethy',
      '--genesis',
      './g.json',
      '--bootnodes',
      enode,
      '--network-name',
      'lab',
    ])
    assert.strictEqual(cli.genesisPath, './g.json')
    assert.deepEqual(cli.bootnodeUrls, [enode])
    assert.deepEqual(cli.connectEnodeUrls, [])
    assert.strictEqual(cli.networkName, 'lab')
  })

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

  it('resolveEffectiveCustodyCount follows the full lock-table precedence', () => {
    const saved = { schemaVersion: 1 as const, updatedAt: '', custodyCount: 2 }

    assert.deepEqual(
      resolveEffectiveCustodyCount(saved, parseEthyArgs(['node', 'ethy', '--full'])),
      { count: 16, persistOnBoot: true, reason: 'explicit_full' },
    )
    assert.deepEqual(
      resolveEffectiveCustodyCount(saved, parseEthyArgs(['node', 'ethy', '--full', '--no-save'])),
      { count: 16, persistOnBoot: false, reason: 'explicit_full' },
    )
    assert.deepEqual(
      resolveEffectiveCustodyCount(
        saved,
        parseEthyArgs(['node', 'ethy', '--genesis', './g.json', '--custody', '4']),
      ),
      { count: 4, persistOnBoot: true, reason: 'explicit_custody' },
    )
    assert.deepEqual(
      resolveEffectiveCustodyCount(saved, parseEthyArgs(['node', 'ethy', 'hoodi'])),
      {
        count: 2,
        persistOnBoot: false,
        reason: 'saved_config',
      },
    )
    assert.deepEqual(
      resolveEffectiveCustodyCount(saved, parseEthyArgs(['node', 'ethy', '--genesis', './g.json'])),
      { count: 16, persistOnBoot: false, reason: 'genesis_default' },
    )
    assert.deepEqual(
      resolveEffectiveCustodyCount(saved, parseEthyArgs(['node', 'ethy', '--dev'])),
      {
        count: 16,
        persistOnBoot: false,
        reason: 'dev_default',
      },
    )
    assert.deepEqual(
      resolveEffectiveCustodyCount(undefined, parseEthyArgs(['node', 'ethy', 'sepolia'])),
      { count: 2, persistOnBoot: false, reason: 'default' },
    )
  })

  it('slugFromGenesis sanitizes network names and falls back to custom-<id>-<8 hex>', () => {
    assert.strictEqual(slugFromGenesis('My Lab Net', 42, `0x${'ab'.repeat(32)}`), 'my-lab-net')
    assert.strictEqual(
      slugFromGenesis(undefined, 999, `0xdeadbeef${'00'.repeat(28)}`),
      'custom-999-deadbeef',
    )
  })

  it('resolveGenesisFile refuses oversized files and names the path', async () => {
    const huge = new Uint8Array(33 * 1024 * 1024)
    try {
      await resolveGenesisFile({
        filePath: '/tmp/huge-genesis.json',
        bootnodes: [],
        readFile: () => huge,
      })
      assert.fail('expected 32 MiB limit')
    } catch (e: unknown) {
      assert.match((e as Error).message, /32 MiB/)
      assert.match((e as Error).message, /huge-genesis\.json/)
    }
  })

  it('SnapPivotStore rejects a chain.json genesisHash mismatch on second open', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-chain-guard-'))
    try {
      SnapPivotStore.open({
        dataDir: dir,
        network: 'lab',
        chainId: 313370n,
        genesisHash: `0x${'aa'.repeat(32)}`,
        enabled: true,
      })
      assert.throws(() =>
        SnapPivotStore.open({
          dataDir: dir,
          network: 'lab',
          chainId: 313370n,
          genesisHash: `0x${'bb'.repeat(32)}`,
          enabled: true,
        }),
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('materializeGenesisPivot returns state_root_mismatch when expectedStateRoot is wrong', async () => {
    await initEthyKeccak()
    const resolved = await resolveDevNetwork()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-root-mismatch-'))
    try {
      const store = SnapPivotStore.open({
        dataDir: dir,
        network: 'dev',
        chainId: resolved.chainId,
        genesisHash: resolved.genesisHash,
        enabled: true,
      })
      const common = new Common({ chain: resolved.chain, hardfork: resolved.hardfork })
      const sm = createFlatStateManager({ common, maxResidentAccounts: 1000 })
      const registry = new SubtreeCustodyRegistry({
        localPeerIdHex: 'aa'.repeat(32),
        buckets: [0],
        snapStore: store,
      })
      const wrongRoot = new Uint8Array(32).fill(0x55)
      const res = await materializeGenesisPivot({
        alloc: resolved.genesisAlloc,
        expectedStateRoot: wrongRoot,
        stateManager: sm,
        snapStore: store,
        registry,
        custodyBuckets: [0],
        fullCustody: false,
      })
      assert.deepEqual(res, { ok: false, reason: 'state_root_mismatch' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('pre-Amsterdam future amsterdamTime and unscheduled wait format, diagnose, and wake on rollover', async () => {
    const genesisTs = 1_700_000_000
    const amsterdamTs = genesisTs + 99_999
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis
    customData.timestamp = intToHex(genesisTs)
    customData.config.pragueTime = genesisTs - 100
    customData.config.osakaTime = genesisTs
    customData.config.amsterdamTime = amsterdamTs
    const resolved = await resolveGenesisFile({
      filePath: 'future-amsterdam.json',
      networkName: 'future-amsterdam',
      readFile: () => new TextEncoder().encode(JSON.stringify(customData)),
    })
    const chain = resolved.chain

    assert.strictEqual(isAmsterdamActiveAtGenesis(chain), false)
    assert.strictEqual(amsterdamActivateAtForChain(chain), BigInt(amsterdamTs))

    const tracker = new HardforkTracker({ chain, nowSec: BigInt(genesisTs), trustWallClock: true })
    assert.strictEqual(eip7928ActiveAtHardfork(chain, tracker.currentHardfork()), false)

    const waitNotice = formatAmsterdamWaitNotice({
      hardfork: tracker.currentHardfork(),
      activateAt: BigInt(amsterdamTs),
    })
    assert.include(waitNotice, String(amsterdamTs))

    // Hoodi preset carries its scheduled Amsterdam timestamp; Holesky stays unscheduled
    const hoodi = resolvePresetNetwork('hoodi')
    assert.strictEqual(hoodi.amsterdamAtGenesis, false)
    assert.strictEqual(amsterdamActivateAtForChain(Hoodi), 1_797_361_944n)
    assert.strictEqual(hoodi.amsterdamActivateAt, 1_797_361_944n)

    const holesky = resolvePresetNetwork('holesky')
    assert.strictEqual(holesky.amsterdamAtGenesis, false)
    assert.strictEqual(amsterdamActivateAtForChain(Holesky), undefined)
    const unscheduledWait = formatAmsterdamWaitNotice({
      hardfork: holesky.hardfork,
      activateAt: holesky.amsterdamActivateAt,
    })
    assert.include(unscheduledWait, 'unscheduled')

    // /diagnose and /p2p widgets surface amsterdamWait and custodyReason
    const spine = createSpine('future-amsterdam', BigInt(chain.chainId))
    spine.custodyDialCount = 16
    spine.custodyReason = 'genesis_default'
    spine.amsterdamWait = { hardfork: tracker.currentHardfork(), activateAt: BigInt(amsterdamTs) }
    const diagWidget = diagnosticsTableWidget(spine)
    const p2pWidget = peersTableWidget(spine)
    assert.include(JSON.stringify(diagWidget), String(amsterdamTs))
    assert.include(JSON.stringify(diagWidget), 'genesis_default')
    assert.include(JSON.stringify(p2pWidget), String(amsterdamTs))

    // Evaluating past amsterdamTime rolls over to Amsterdam (EIP-7928 active)
    const rolled = tracker.evaluate({ nowSec: BigInt(amsterdamTs + 1) })
    assert.strictEqual(rolled, true)
    assert.strictEqual(eip7928ActiveAtHardfork(chain, tracker.currentHardfork()), true)
  })

  it('hardforkForHeaderRlp resolves per-header hardfork on each side of a fork timestamp', () => {
    const genesisTs = 1_700_000_000
    const amsterdamTs = genesisTs + 1_000
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis
    customData.timestamp = intToHex(genesisTs)
    customData.config.pragueTime = genesisTs - 100
    customData.config.osakaTime = genesisTs
    customData.config.amsterdamTime = amsterdamTs
    const chain = parseGethGenesis(customData, 'split-fork') as ChainConfig

    const preHeader = createBlockHeader(
      { number: 1n, timestamp: BigInt(amsterdamTs - 10) },
      {
        common: new Common({ chain, hardfork: Hardfork.Osaka }),
        skipConsensusFormatValidation: true,
      },
    )
    const postHeader = createBlockHeader(
      { number: 2n, timestamp: BigInt(amsterdamTs + 10) },
      {
        common: new Common({ chain, hardfork: Hardfork.Amsterdam }),
        skipConsensusFormatValidation: true,
      },
    )
    assert.strictEqual(
      hardforkForHeaderRlp(preHeader.serialize(), chain, Hardfork.Amsterdam),
      Hardfork.Osaka,
    )
    assert.strictEqual(
      hardforkForHeaderRlp(postHeader.serialize(), chain, Hardfork.Osaka),
      Hardfork.Amsterdam,
    )
  })

  it('loadUserConfig and mergeUserConfig handle missing, legacy (.bak once), and incompatible (read-only)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-cfg-lifecycle-'))
    try {
      assert.strictEqual(loadUserConfig(dir).status, 'missing')

      // Legacy file without schemaVersion
      const cfgPath = path.join(dir, 'config.json')
      fs.writeFileSync(cfgPath, JSON.stringify({ custodyCount: 4 }), 'utf8')
      const legacy = loadUserConfig(dir)
      assert.strictEqual(legacy.status, 'legacy')
      assert.strictEqual(legacy.config?.custodyCount, 4)

      const firstMerge = mergeUserConfig(dir, { custodyCount: 8 })
      assert.strictEqual(firstMerge.written, true)
      const bakPath = `${cfgPath}.bak`
      assert.strictEqual(fs.existsSync(bakPath), true)
      const bakBytes = fs.readFileSync(bakPath, 'utf8')
      assert.include(bakBytes, '"custodyCount":4')
      assert.strictEqual(loadUserConfig(dir).status, 'current')

      // Incompatible future schemaVersion: 2 -> read-only, bytes untouched
      const futureRaw = JSON.stringify({ schemaVersion: 2, custodyCount: 12 })
      fs.writeFileSync(cfgPath, futureRaw, 'utf8')
      const incompatible = loadUserConfig(dir)
      assert.strictEqual(incompatible.status, 'incompatible')
      assert.strictEqual(incompatible.config, undefined)
      const blocked = mergeUserConfig(dir, { custodyCount: 16 })
      assert.strictEqual(blocked.written, false)
      assert.strictEqual(fs.readFileSync(cfgPath, 'utf8'), futureRaw)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('createDevSealingStateManager preserves pre-allocated contract code and storage slots', async () => {
    const resolved = await resolveDevNetwork()
    const common = new Common({ chain: resolved.chain, hardfork: resolved.hardfork })
    const contractHex = '0x1111111111111111111111111111111111111111'
    const sm = await createDevSealingStateManager(common, {
      [contractHex]: ['0x0', '0x6001600055', [['0x00', '0x99']], '0x1'],
    })
    const addr = createAddressFromString(contractHex)
    const acct = await sm.getAccount(addr)
    assert.strictEqual(acct?.nonce, 1n)
    assert.strictEqual(bytesToHex(await sm.getCode(addr)), '0x6001600055')
    assert.strictEqual(bytesToBigInt(await sm.getStorage(addr, new Uint8Array(32))), 0x99n)
  })
})
