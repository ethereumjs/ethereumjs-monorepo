import { type PrefixedHexString, addHexPrefix, bigIntToHex, isHexString } from '@ethereumjs/util'

/** Geth `config` section: chain ID, fork block/timestamp fields, and consensus knobs. */
export interface GethGenesisConfig {
  chainId: number
  depositContractAddress?: string
  homesteadBlock?: number
  daoForkBlock?: number
  daoForkSupport?: boolean
  eip150Block?: number
  eip150Hash?: string
  eip155Block?: number
  eip158Block?: number
  byzantiumBlock?: number
  constantinopleBlock?: number
  petersburgBlock?: number
  istanbulBlock?: number
  muirGlacierBlock?: number
  berlinBlock?: number
  londonBlock?: number
  mergeForkBlock?: number
  cancunBlock?: number
  arrowGlacierBlock?: number
  grayGlacierBlock?: number
  mergeNetsplitBlock?: number
  shanghaiTime?: number
  cancunTime?: number
  pragueTime?: number
  osakaTime?: number
  bpo1Time?: number
  bpo2Time?: number
  bpo3Time?: number
  bpo4Time?: number
  bpo5Time?: number
  amsterdamTime?: number
  hegotaTime?: number
  /** Alias of `hegotaTime` used by Hegota devnet genesis files (EL fork name "Bogota"). */
  bogotaTime?: number
  terminalTotalDifficulty?: number
  terminalTotalDifficultyPassed?: boolean
  ethash?: {}
  clique?: {
    period?: number
    epoch?: number
    blockperiodseconds?: number
    epochlength?: number
  }
  trustedCheckpoint?: {
    sectionIndex: number
    sectionHead: string
    chtRoot: string
    bloomRoot: string
  }
  trustedCheckpointOracle?: {
    address: string
    signers: string[]
    threshold: number
  }
  blobSchedule?: GethGenesisBlobSchedule
  proofInBlocks?: boolean
}

/** Geth genesis `alloc`: balance plus optional code, storage map, and nonce per address. */
export interface GethGenesisAlloc {
  [address: string]: {
    balance: string
    code?: string
    storage?: { [key: string]: string }
    nonce?: string
  }
}

/** Per-fork blob target, max, and base-fee update fraction from Geth `blobSchedule` (EIP-7840). */
export interface GethGenesisBlobSchedule {
  [fork: string]: {
    target?: number
    max?: number
    baseFeeUpdateFraction?: number
  }
}

/** Top-level Geth genesis JSON (`config`, header fields, and `alloc`). */
export interface GethGenesis {
  config: GethGenesisConfig
  name?: string
  excessBlobGas?: string
  requestsHash?: string
  nonce: string
  timestamp: string
  extraData?: string
  gasLimit: PrefixedHexString
  difficulty?: PrefixedHexString
  mixHash?: PrefixedHexString
  coinbase?: PrefixedHexString
  alloc: GethGenesisAlloc
  number?: PrefixedHexString
  gasUsed?: PrefixedHexString
  parentHash?: PrefixedHexString
  baseFeePerGas?: PrefixedHexString | number | null
  blobGasUsed?: PrefixedHexString
  parentBeaconBlockRoot?: PrefixedHexString
  blockAccessListHash?: PrefixedHexString
  slotNumber?: PrefixedHexString
}

/** Superseded by {@link GethConfigOpts}; kept for older import sites. */
export interface CreateCommonFromGethGenesisOpts {
  chain?: string
  genesisHash?: string
  mergeForkIdPostMerge?: boolean
}

/** Genesis storage slot as a hex key/value pair. */
export type StoragePair = [key: PrefixedHexString, value: PrefixedHexString]

/** Genesis account state tuple used by geth genesis parsing. */
export type AccountState = [
  balance: PrefixedHexString,
  code?: PrefixedHexString,
  storage?: Array<StoragePair>,
  nonce?: PrefixedHexString,
]

/**
 * Initial world state for custom chains: hex balance per address, or an {@link AccountState} tuple
 * with nonce, bytecode, and storage pairs for contracts.
 *
 * ```javascript
 * {
 *   '0x0…01': '0x100',
 *   '0x0…02': ['0x1', '0xRUNTIME_BYTECODE', [['0xkey', '0xval']]],
 * }
 * ```
 */
export interface GenesisState {
  [key: PrefixedHexString]: PrefixedHexString | AccountState
}

/**
 * Convert Geth genesis `alloc` into EthereumJS {@link GenesisState} tuples (lowercased addresses).
 */
export function parseGethGenesisState(gethGenesis: GethGenesis): GenesisState {
  const state: GenesisState = {}

  for (const address of Object.keys(gethGenesis.alloc)) {
    const {
      balance: rawBalance,
      code: rawCode,
      nonce: rawNonce,
      storage: rawStorage,
    } = gethGenesis.alloc[address]
    // create a map with lowercase for easy lookups
    const prefixedAddress = addHexPrefix(address.toLowerCase())
    const balance = isHexString(rawBalance) ? rawBalance : bigIntToHex(BigInt(rawBalance))
    const code = rawCode !== undefined ? addHexPrefix(rawCode) : undefined
    const storage =
      rawStorage !== undefined
        ? (Object.entries(rawStorage).map((storagePair) =>
            storagePair.map(addHexPrefix),
          ) as StoragePair[])
        : undefined
    const nonce = rawNonce !== undefined ? addHexPrefix(rawNonce) : undefined
    state[prefixedAddress] = [balance, code, storage, nonce]
  }
  return state
}
