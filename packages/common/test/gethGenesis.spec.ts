import {
  eip4844GethGenesis,
  goerliGethGenesis,
  invalidSpuriousDragonGethGenesis,
  kilnGethGenesis,
  postMergeGethGenesis,
} from '@ethereumjs/testdata'
import { intToHex } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { parseGethGenesisState } from '../src/gethGenesis.ts'
import {
  Common,
  Hardfork,
  Mainnet,
  createCommonFromGethGenesis,
  parseGethGenesis,
} from '../src/index.ts'

describe('[Common/genesis]', () => {
  it('generates stateRoot from gethGenesis correctly', () => {
    const genesisState = parseGethGenesisState(kilnGethGenesis)
    // just check for deposit contract inclusion
    assert.exists(genesisState['0x4242424242424242424242424242424242424242'][1])
    assert.strictEqual(
      genesisState['0x4242424242424242424242424242424242424242'][1].includes(
        // sample data check
        '0x60806040526004361061003',
      ),
      true,
      'should have deposit contract',
    )
  })
})

describe('[Common/GethGenesis]: parse', () => {
  it('parses geth params file', async () => {
    const params = parseGethGenesis(eip4844GethGenesis)
    assert.strictEqual(
      params.genesis.nonce,
      '0x0000000000000042',
      'nonce should be correctly formatted',
    )
  })

  it('throws with invalid Spurious Dragon blocks', async () => {
    const f = () => {
      parseGethGenesis(invalidSpuriousDragonGethGenesis, 'bad_params')
    }
    assert.throws(f, undefined, undefined, 'should throw')
  })

  it('imports poa network params correctly', async () => {
    let params = parseGethGenesis(goerliGethGenesis, 'poa')
    assert.strictEqual(params.genesis.nonce, '0x0000000000000000', 'nonce is formatted correctly')
    assert.deepEqual(
      params.consensus,
      { type: 'poa', algorithm: 'clique', clique: { period: 15, epoch: 30000 } },
      'consensus config matches',
    )
    const poaCopy = Object.assign({}, goerliGethGenesis)
    poaCopy.nonce = '00'
    params = parseGethGenesis(poaCopy, 'poa')
    assert.strictEqual(
      params.genesis.nonce,
      '0x0000000000000000',
      'non-hex prefixed nonce is formatted correctly',
    )
    assert.strictEqual(
      params.hardfork,
      Hardfork.Istanbul,
      'should correctly infer current hardfork',
    )
  })

  it('generates expected hash with london block zero and base fee per gas defined', async () => {
    const params = parseGethGenesis(postMergeGethGenesis, 'post-merge')
    assert.strictEqual(params.genesis.baseFeePerGas, postMergeGethGenesis.baseFeePerGas)
  })

  it('parses genesis file with no extraData', async () => {
    const params = parseGethGenesis({ ...postMergeGethGenesis, extraData: '' }, 'noExtraData')
    assert.strictEqual(params.genesis.extraData, '0x', 'extraData set to 0x')
    assert.strictEqual(params.genesis.nonce, '0x0000000000000042', 'nonce parsed correctly')
  })

  it('set merge to block 0 when terminalTotalDifficultyPassed is true', () => {
    const mergeAtGenesisData = {} as any
    Object.assign(mergeAtGenesisData, postMergeGethGenesis)
    mergeAtGenesisData.config.terminalTotalDifficultyPassed = true
    const common = createCommonFromGethGenesis(mergeAtGenesisData, {})
    assert.strictEqual(common.hardforks().slice(-1)[0].block, 0)
  })

  it('assigns mainnet deposit contract address when none provided', async () => {
    const common = createCommonFromGethGenesis(postMergeGethGenesis, {
      chain: 'customChain',
    })
    const depositContractAddress =
      common['_chainParams'].depositContractAddress ?? Mainnet.depositContractAddress

    assert.strictEqual(
      depositContractAddress,
      Mainnet.depositContractAddress,
      'should assign mainnet deposit contract',
    )
  })

  it('parse deposit contract address', async () => {
    // clone json out to not have side effects
    const customData = JSON.parse(JSON.stringify(postMergeGethGenesis))
    Object.assign(customData.config, {
      depositContractAddress: '0x4242424242424242424242424242424242424242',
    })

    const common = createCommonFromGethGenesis(customData, {
      chain: 'customChain',
    })
    const depositContractAddress =
      common['_chainParams'].depositContractAddress ?? Mainnet.depositContractAddress

    assert.strictEqual(
      depositContractAddress,
      '0x4242424242424242424242424242424242424242',
      'should parse correct address',
    )
  })
  it('adds MergeNetSplitBlock if not present when Shanghai is present', () => {
    const genesisJSON = postMergeGethGenesis
    genesisJSON.config.shanghaiTime = Date.now()
    const common = createCommonFromGethGenesis(genesisJSON, {})
    assert.strictEqual(
      common.hardforks().findIndex((hf) => hf.name === Hardfork.MergeNetsplitBlock),
      12,
    )
  })
  it('does not add Paris and MergeNetsplitBlock if Shanghai and ttdPassed are not present ', () => {
    const genesisJSON = postMergeGethGenesis
    delete genesisJSON.config.shanghaiTime
    delete genesisJSON.config.terminalTotalDifficultyPassed
    delete genesisJSON.config.mergeForkBlock
    const common = createCommonFromGethGenesis(genesisJSON, {})
    assert.strictEqual(
      common.hardforks().findIndex((hf) => hf.name === Hardfork.MergeNetsplitBlock),
      -1,
    )
    assert.strictEqual(
      common.hardforks().findIndex((hf) => hf.name === Hardfork.Paris),
      -1,
    )
  })

  it('assigns correct blob schedule', () => {
    // clone json out to not have side effects
    const customData = JSON.parse(JSON.stringify(postMergeGethGenesis))
    const customConfigData = {
      chainId: 3151908,
      homesteadBlock: 0,
      eip150Block: 0,
      eip155Block: 0,
      eip158Block: 0,
      byzantiumBlock: 0,
      constantinopleBlock: 0,
      petersburgBlock: 0,
      istanbulBlock: 0,
      berlinBlock: 0,
      londonBlock: 0,
      mergeNetsplitBlock: 0,
      depositContractAddress: '0x4242424242424242424242424242424242424242',
      terminalTotalDifficulty: 0,
      terminalTotalDifficultyPassed: true,
      shanghaiTime: 0,
      cancunTime: 0,
      blobSchedule: {
        prague: {
          target: 61,
          max: 91,
          baseFeeUpdateFraction: 13338477,
        },
        bpo1: {
          target: 71,
          max: 101,
          baseFeeUpdateFraction: 23338477,
        },
        bpo2: {
          target: 81,
          max: 111,
          baseFeeUpdateFraction: 33338477,
        },
      },
      pragueTime: 1736942378,
      bpo1Time: 1736942478,
      bpo2Time: 1736942578,
    }
    Object.assign(customData.config, customConfigData)

    const common = createCommonFromGethGenesis(customData, {
      chain: 'customChain',
    })
    const paramsTx = {
      4844: {
        blobCommitmentVersionKzg: 1, // The number indicated a versioned hash is a KZG commitment
        blobGasPerBlob: 131072, // The base fee for blob gas per blob
        maxBlobGasPerBlock: 786432, // The max blob gas allowable per block
        blobGasPriceUpdateFraction: 3338477,
        targetBlobGasPerBlock: 393216,
      },
      7691: {
        maxBlobGasPerBlock: 1179648, // The max blob gas allowable per block
      },
    }
    common.updateParams(paramsTx)

    const blobGasPerBlob = common.param('blobGasPerBlob')

    const testCases = [
      // should be picked from eip params
      [Hardfork.Cancun, blobGasPerBlob * BigInt(3), blobGasPerBlob * BigInt(6), 3338477n],
      // from the genesis blobschedule
      [
        Hardfork.Prague,
        blobGasPerBlob * BigInt(customConfigData.blobSchedule.prague.target),
        blobGasPerBlob * BigInt(customConfigData.blobSchedule.prague.max),
        customConfigData.blobSchedule.prague.baseFeeUpdateFraction,
      ],
      [
        Hardfork.Bpo1,
        blobGasPerBlob * BigInt(customConfigData.blobSchedule.bpo1.target),
        blobGasPerBlob * BigInt(customConfigData.blobSchedule.bpo1.max),
        customConfigData.blobSchedule.bpo1.baseFeeUpdateFraction,
      ],
      [
        Hardfork.Bpo2,
        blobGasPerBlob * BigInt(customConfigData.blobSchedule.bpo2.target),
        blobGasPerBlob * BigInt(customConfigData.blobSchedule.bpo2.max),
        customConfigData.blobSchedule.bpo2.baseFeeUpdateFraction,
      ],
    ]
    for (const [testHf, testTarget, testMax, testUpdateFraction] of testCases) {
      common.setHardfork(testHf as Hardfork)

      const targetBlobGasPerBlock = common.param('targetBlobGasPerBlock')
      const maxBlobGasPerBlock = common.param('maxBlobGasPerBlock')
      const blobGasPriceUpdateFraction = common.param('blobGasPriceUpdateFraction')

      assert.strictEqual(targetBlobGasPerBlock, testTarget, 'target blob gas should match')
      assert.strictEqual(maxBlobGasPerBlock, testMax, 'max blob gas should match')
      assert.strictEqual(
        Number(blobGasPriceUpdateFraction),
        Number(testUpdateFraction),
        'update fraction should match',
      )
    }
  })

  it('throws on invalid blob schedules', () => {
    const customData = JSON.parse(JSON.stringify(postMergeGethGenesis))
    const customConfigData = {
      chainId: 3151908,
      homesteadBlock: 0,
      eip150Block: 0,
      eip155Block: 0,
      eip158Block: 0,
      byzantiumBlock: 0,
      constantinopleBlock: 0,
      petersburgBlock: 0,
      istanbulBlock: 0,
      berlinBlock: 0,
      londonBlock: 0,
      mergeNetsplitBlock: 0,
      depositContractAddress: '0x4242424242424242424242424242424242424242',
      terminalTotalDifficulty: 0,
      terminalTotalDifficultyPassed: true,
      shanghaiTime: 0,
      cancunTime: 0,
      pragueTime: 1736942378,
      blobSchedule: undefined,
    }
    Object.assign(customData.config, customConfigData)
    const invalidBlobSchedules = [
      {
        prague: {
          max: 91,
          baseFeeUpdateFraction: 13338477,
        },
      },
      {
        prague: {
          target: 61,
          baseFeeUpdateFraction: 13338477,
        },
      },
      {
        prague: {
          target: 61,
          max: 91,
        },
      },
      {
        unknownHardfork: {
          target: 61,
          max: 91,
          baseFeeUpdateFraction: 13338477,
        },
      },
    ]

    for (const schedule of invalidBlobSchedules) {
      customData.config.blobSchedule = schedule
      assert.throws(() => createCommonFromGethGenesis(customData, {}))
    }
  })

  it('normalizes amsterdamTime at genesis timestamp to zero', () => {
    const genesisTs = 1_700_000_000
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis
    customData.timestamp = intToHex(genesisTs)
    customData.config.pragueTime = genesisTs - 100
    customData.config.amsterdamTime = genesisTs
    const params = parseGethGenesis(customData, 'amsterdam-at-genesis')
    const amsterdamRow = params.hardforks.find((hf) => hf.name === Hardfork.Amsterdam)
    assert.exists(amsterdamRow)
    assert.strictEqual(amsterdamRow.timestamp, 0)
    const common = new Common({ chain: params as any, hardfork: Hardfork.Chainstart })
    common.setHardforkBy({ blockNumber: 0n, timestamp: BigInt(genesisTs) })
    assert.strictEqual(common.hardfork(), Hardfork.Amsterdam)
  })

  it('keeps hegota after amsterdam when hegotaTime is later', () => {
    const genesisTs = 1_700_000_000
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis
    customData.timestamp = intToHex(genesisTs)
    customData.config.pragueTime = genesisTs - 100
    customData.config.amsterdamTime = genesisTs
    customData.config.hegotaTime = genesisTs + 3600
    const params = parseGethGenesis(customData, 'amsterdam-hegota')
    const names = params.hardforks
      .filter((hf) => hf.name === Hardfork.Amsterdam || hf.name === Hardfork.Hegota)
      .map((hf) => hf.name)
    assert.deepEqual(names, [Hardfork.Amsterdam, Hardfork.Hegota])
  })

  it('reads bogotaTime (Hegota devnet EL fork name) as hegotaTime', () => {
    const genesisTs = 1_700_000_000
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis & { config: { bogotaTime?: number } }
    customData.timestamp = intToHex(genesisTs)
    customData.config.pragueTime = genesisTs - 100
    customData.config.amsterdamTime = genesisTs
    customData.config.bogotaTime = genesisTs + 3600
    const common = createCommonFromGethGenesis(customData, { chain: 'bogota-alias' })
    assert.strictEqual(common.hardforkTimestamp(Hardfork.Hegota), BigInt(genesisTs + 3600))
    common.setHardforkBy({ blockNumber: 10n, timestamp: genesisTs + 3600 })
    assert.strictEqual(common.hardfork(), Hardfork.Hegota)
    assert.isTrue(common.isActivatedEIP(8141), 'EIP-8141 ships with Hegota')
  })

  it('does not select amsterdam at genesis when amsterdamTime is in the future', () => {
    const genesisTs = 1_700_000_000
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis
    customData.timestamp = intToHex(genesisTs)
    customData.config.pragueTime = genesisTs - 100
    customData.config.amsterdamTime = genesisTs + 99_999
    const params = parseGethGenesis(customData, 'future-amsterdam')
    const common = new Common({ chain: params as any, hardfork: Hardfork.Chainstart })
    common.setHardforkBy({ blockNumber: 0n, timestamp: BigInt(genesisTs) })
    assert.notStrictEqual(common.hardfork(), Hardfork.Amsterdam)
  })

  it('copies Amsterdam-era optional genesis header fields onto params.genesis', () => {
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis
    customData.blockAccessListHash = `0x${'11'.repeat(32)}` as const satisfies `0x${string}`
    customData.slotNumber = '0x2a'
    customData.parentBeaconBlockRoot = `0x${'22'.repeat(32)}` as const satisfies `0x${string}`
    customData.blobGasUsed = '0x0'
    const params = parseGethGenesis(customData, 'amsterdam-fields')
    assert.strictEqual(params.genesis.blockAccessListHash, customData.blockAccessListHash)
    assert.strictEqual(params.genesis.slotNumber, customData.slotNumber)
    assert.strictEqual(params.genesis.parentBeaconBlockRoot, customData.parentBeaconBlockRoot)
    assert.strictEqual(params.genesis.blobGasUsed, customData.blobGasUsed)
  })
})
