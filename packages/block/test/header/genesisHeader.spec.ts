import {
  Chain,
  ChainGenesis,
  Common,
  Hardfork,
  Holesky,
  Hoodi,
  Mainnet,
  Sepolia,
  parseGethGenesis,
} from '@ethereumjs/common'
import { postMergeGethGenesis } from '@ethereumjs/testdata'
import { KECCAK256_RLP, KECCAK256_RLP_ARRAY, bytesToHex, intToHex } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createGenesisBlockHeader } from '../../src/header/constructors.ts'

const PRESET_GENESIS_HASH: Record<number, string> = {
  [Chain.Mainnet]: '0xd4e56740f876aef8c010b86a40d5f56745a118d0906a34e69aec8c0db1cb8fa3',
  [Chain.Sepolia]: '0x25a5cc106eea7138acab33231d7160d69cb777ee0c2c553fcddf5138993e6dd9',
  [Chain.Holesky]: '0xb5f7f912443c940f21fd611f12828d75b534364ed9e95ca4e307729a4661bde4',
  [Chain.Hoodi]: '0xbbe312868b376a3001692a646dd2d7d1e4406380dfd86b98aa8a34d1557c971b',
}

const PRESET_CHAINS = [
  [Chain.Mainnet, Mainnet] as const,
  [Chain.Sepolia, Sepolia] as const,
  [Chain.Holesky, Holesky] as const,
  [Chain.Hoodi, Hoodi] as const,
]

describe('[Block/Header]: createGenesisBlockHeader', () => {
  for (const [chainId, chain] of PRESET_CHAINS) {
    it(`matches canonical genesis hash for chain id ${chainId}`, () => {
      const stateRoot = ChainGenesis[chainId].stateRoot
      const header = createGenesisBlockHeader(new Common({ chain }), stateRoot)
      assert.strictEqual(bytesToHex(header.hash()), PRESET_GENESIS_HASH[chainId])
    })
  }

  it('does not mutate the caller Common hardfork', () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.London })
    const before = common.hardfork()
    createGenesisBlockHeader(common, ChainGenesis[Chain.Mainnet].stateRoot)
    assert.strictEqual(common.hardfork(), before)
  })

  it('throws when stateRoot is not 32 bytes', () => {
    assert.throws(
      () => createGenesisBlockHeader(new Common({ chain: Mainnet }), new Uint8Array(31)),
      /32 bytes/,
    )
  })

  it('Amsterdam-at-genesis custom chain uses KECCAK256_RLP_ARRAY (empty BAL) blockAccessListHash', () => {
    const genesisTs = 1_700_000_000
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis
    customData.timestamp = intToHex(genesisTs)
    customData.config.pragueTime = genesisTs - 100
    customData.config.amsterdamTime = genesisTs
    const params = parseGethGenesis(customData, 'amsterdam-at-genesis')
    const emptyRoot = KECCAK256_RLP
    const headerA = createGenesisBlockHeader(
      new Common({ chain: params as any, hardfork: Hardfork.Chainstart }),
      emptyRoot,
    )
    const headerB = createGenesisBlockHeader(
      new Common({ chain: params as any, hardfork: Hardfork.Chainstart }),
      emptyRoot,
    )
    assert.isTrue(headerA.blockAccessListHash !== undefined)
    assert.strictEqual(bytesToHex(headerA.blockAccessListHash!), bytesToHex(KECCAK256_RLP_ARRAY))
    assert.strictEqual(headerA.slotNumber, 0n)
    assert.strictEqual(bytesToHex(headerA.hash()), bytesToHex(headerB.hash()))
  })

  it('keeps genesis blockAccessListHash when already set', () => {
    const genesisTs = 1_700_000_000
    const customData = JSON.parse(
      JSON.stringify(postMergeGethGenesis),
    ) as typeof postMergeGethGenesis
    customData.timestamp = intToHex(genesisTs)
    customData.config.pragueTime = genesisTs - 100
    customData.config.amsterdamTime = genesisTs
    customData.blockAccessListHash = `0x${'aa'.repeat(32)}`
    const params = parseGethGenesis(customData, 'custom-bal-hash')
    const header = createGenesisBlockHeader(
      new Common({ chain: params as any, hardfork: Hardfork.Chainstart }),
      KECCAK256_RLP,
    )
    assert.strictEqual(bytesToHex(header.blockAccessListHash!), customData.blockAccessListHash)
  })

  it('fills 97-byte vanity+seal extraData for Clique PoA chain when empty', () => {
    const cliqueGenesis = {
      config: {
        chainId: 12345,
        homesteadBlock: 0,
        eip150Block: 0,
        eip155Block: 0,
        eip158Block: 0,
        byzantiumBlock: 0,
        constantinopleBlock: 0,
        petersburgBlock: 0,
        istanbulBlock: 0,
        clique: { period: 15, epoch: 30000 },
      },
      nonce: '0x0' as const,
      timestamp: '0x0' as const,
      extraData: '0x' as const,
      gasLimit: '0x47b760' as const,
      difficulty: '0x1' as const,
      mixHash: `0x${'00'.repeat(32)}` as const,
      coinbase: `0x${'00'.repeat(20)}` as const,
      alloc: {},
    }
    const params = parseGethGenesis(cliqueGenesis, 'clique-empty-extra')
    const header = createGenesisBlockHeader(
      new Common({ chain: params as any, hardfork: Hardfork.Chainstart }),
      KECCAK256_RLP,
    )
    assert.strictEqual(header.extraData.length, 97)
  })
})
