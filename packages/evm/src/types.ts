import type {
  BinaryTreeAccessWitnessInterface,
  Common,
  ParamsDict,
  StateManagerInterface,
} from '@ethereumjs/common'
import type { Account, Address, BlockLevelAccessList, PrefixedHexString } from '@ethereumjs/util'
import type { EventEmitter } from 'eventemitter3'
import type { BinaryTreeAccessWitness } from './binaryTreeAccessWitness.ts'
import type { EVMError } from './errors.ts'
import type { InterpreterStep, RunState } from './interpreter.ts'
import type { Message } from './message.ts'
import type { AsyncDynamicGasHandler, SyncDynamicGasHandler } from './opcodes/gas.ts'
import type { OpHandler } from './opcodes/index.ts'
import type { CustomPrecompile } from './precompiles/index.ts'
import type { PrecompileFunc } from './precompiles/types.ts'

export type DeleteOpcode = {
  /** Opcode number to remove from the instruction set */
  opcode: number
}

export type AddOpcode = {
  /** Opcode number that invokes the custom handler */
  opcode: number
  /** Opcode name (shown in `step` events) */
  opcodeName: string
  /** Base gas fee charged before dynamic gas */
  baseFee: number
  gasFunction?: AsyncDynamicGasHandler | SyncDynamicGasHandler
  logicFunction: OpHandler
}

/** Map of selfdestructed addresses to their beneficiary (hex strings). */
export type SelfdestructMap = Map<PrefixedHexString, PrefixedHexString>

export type CustomOpcode = AddOpcode | DeleteOpcode

/** Type guard for {@link AddOpcode} entries in a custom opcode list. */
export function isAddOpcode(customOpcode: CustomOpcode): customOpcode is AddOpcode {
  return (
    'opcode' in customOpcode &&
    'opcodeName' in customOpcode &&
    'baseFee' in customOpcode &&
    'logicFunction' in customOpcode
  )
}

/**
 * Shared fields for {@link EVM.runCall} and {@link EVM.runCode}.
 *
 * `runCall` wraps execution in journal checkpoints and is the right entry for persisted state;
 * `runCode` is a lower-level bytecode runner (see {@link EVM.runCode}).
 */
interface EVMRunOpts {
  /**
   * The `block` the `tx` belongs to. If omitted a default blank block will be used.
   */
  block?: Block
  /**
   * The gas price for the call. Defaults to `0`
   */
  gasPrice?: bigint
  /**
   * The address where the call originated from. Defaults to the zero address.
   */
  origin?: Address
  /**
   * The address that ran this code (`msg.sender`). Defaults to the zero address.
   */
  caller?: Address
  /**
   * The EVM code to run.
   */
  code?: Uint8Array
  /**
   * The input data.
   */
  data?: Uint8Array
  /**
   * The gas limit for the call. Defaults to `16777215` (`0xffffff`)
   */
  gasLimit?: bigint
  /**
   * The value in ether that is being sent to `opts.address`. Defaults to `0`
   */
  value?: bigint
  /**
   * The call depth. Defaults to `0`
   */
  depth?: number
  /**
   * If the call should be executed statically. Defaults to false.
   */
  isStatic?: boolean
  /**
   * Selfdestructed addresses mapped to their beneficiary. Defaults to the empty map.
   */
  selfdestruct?: SelfdestructMap
  /**
   * The address of the account that is executing this code (`address(this)`). Defaults to the zero address.
   */
  to?: Address
  /**
   * Versioned hashes for each blob in a blob transaction
   */
  blobVersionedHashes?: PrefixedHexString[]
}

/**
 * Options for {@link EVM.runCode}.
 */
export interface EVMRunCodeOpts extends EVMRunOpts {
  /**
   * Initial program counter. Defaults to `0`.
   */
  pc?: number
}

/**
 * Options for running a call (or create) operation with `EVM.runCall()`
 */
export interface EVMRunCallOpts extends EVMRunOpts {
  /**
   * If the code location is a precompile.
   */
  isCompiled?: boolean
  /**
   * An optional salt to pass to CREATE2.
   */
  salt?: Uint8Array
  /**
   * Created addresses in current context. Used in EIP 6780
   */
  createdAddresses?: Set<PrefixedHexString>
  /**
   * Skip balance checks if true. If caller balance is less than message value,
   * sets balance to message value to ensure execution doesn't fail.
   */
  skipBalance?: boolean
  /**
   * If true, do not increment the caller nonce at depth 0. `runTx` increments
   * the sender nonce before the nested prep checkpoint so a top-frame access
   * OOG (EIP-2780 / EIP-8037) does not roll it back. Standalone `runCall`
   * callers should leave this unset.
   *
   * Distinct from `RunTxOpts.skipNonce`, which skips the nonce *check*.
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  skipNonceIncrement?: boolean
  /**
   * If the call is a DELEGATECALL. Defaults to false.
   */
  delegatecall?: boolean
  /**
   * Refund counter. Defaults to `0`
   */
  gasRefund?: bigint
  /**
   * Optionally pass in an already-built message.
   */
  message?: Message

  accessWitness?: BinaryTreeAccessWitnessInterface
}

interface NewContractEvent {
  address: Address
  // The deployment code
  code: Uint8Array
}

/**
 * Origin of a log emission for the `log` tracing event.
 *
 * `selfdestructBurn` and `finalizationBurn` occur only when EIP-7708 is active and EIP-8246
 * is not. Amsterdam activates both, so a self-selfdestruct there keeps the balance and emits
 * neither burn.
 *
 * @remarks Experimental (Amsterdam): may change on patch releases.
 */
export type LogOrigin =
  | 'opcode'
  | 'callTransfer'
  | 'createTransfer'
  | 'selfdestructTransfer'
  | 'selfdestructBurn'
  | 'finalizationBurn'

/**
 * Payload for the EVM `log` tracing event.
 *
 * The `log` tuple uses the on-chain emitter address (for EIP-7708 synthetic logs this is the
 * system address). `address` is the executing call-frame address for attribution.
 *
 * @remarks Experimental (Amsterdam): may change on patch releases.
 */
export interface LogEvent {
  log: Log
  origin: LogOrigin
  /** Call-frame depth (`-1` for post-tx finalization burns). */
  depth: number
  /** Executing frame address (contract context), not necessarily `log[0]`. */
  address: Address
}

/** Lifecycle events emitted during EVM message and opcode execution. */
export type EVMEvent = {
  /** CREATE stored runtime code; optional `resolve` callback can pause before continuing. */
  newContract: (data: NewContractEvent, resolve?: (result?: any) => void) => void
  /** Before a message runs (after depth-0 nonce bump when applicable). */
  beforeMessage: (data: Message, resolve?: (result?: any) => void) => void
  /** After checkpoint commit or revert; carries {@link EVMResult}. */
  afterMessage: (data: EVMResult, resolve?: (result?: any) => void) => void
  /** After each opcode when listeners are registered (forces classic interpreter when `binary` is on). */
  step: (data: InterpreterStep, resolve?: (result?: any) => void) => void
  /** Synthetic or opcode-emitted logs (including EIP-7708 transfer logs when active). */
  log: (data: LogEvent, resolve?: (result?: any) => void) => void
}

/** Public EVM surface used by {@link @ethereumjs/vm!VM} and stand-alone callers. */
export interface EVMInterface {
  common: Common
  journal: {
    commit(): Promise<void>
    revert(): Promise<void>
    checkpoint(): Promise<void>
    cleanJournal(): void
    cleanup(): Promise<void>
    putAccount(address: Address, account: Account): Promise<void>
    deleteAccount(address: Address): Promise<void>
    accessList?: Map<string, Set<string>>
    preimages?: Map<PrefixedHexString, Uint8Array>
    addAlwaysWarmAddress(address: string, addToAccessList?: boolean): void
    addAlwaysWarmSlot(address: string, slot: string, addToAccessList?: boolean): void
    startReportingAccessList(): void
    startReportingPreimages?(): void
  }
  stateManager: StateManagerInterface
  precompiles: Map<string, PrecompileFunc>
  getPrecompile?(address: Address | PrefixedHexString): PrecompileFunc | undefined
  runCall(opts: EVMRunCallOpts): Promise<EVMResult>
  runCode(opts: EVMRunCodeOpts): Promise<ExecResult>
  emitLog(event: LogEvent): Promise<void>
  events?: EventEmitter<EVMEvent>
  binaryTreeAccessWitness?: BinaryTreeAccessWitness
  systemBinaryTreeAccessWitness?: BinaryTreeAccessWitness
  /**
   * Accumulated block access list when EIP-7928 is active.
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  blockLevelAccessList?: BlockLevelAccessList
  /**
   * EIP-8037 per-tx state-gas reservoir (set by `runTx`, read/written by opcodes).
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  stateGasReservoir: bigint
  /**
   * EIP-8037 per-tx cumulative state-gas used.
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  executionStateGasUsed: bigint
  /**
   * EIP-7928: set during CALL post-target OOG so `runTx` can drain the state-gas reservoir
   * on exceptional halt. Optional for custom {@link EVMInterface} implementations.
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  eip7928CallPostTargetOog?: boolean
  /**
   * EIP-2780 / EIP-8037: set when a top-frame access charge OOGs before opcodes.
   * runTx reverts prepare-region 7702 delegations when this is true.
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  eip2780PrepOog?: boolean
  /**
   * EIP-8037: whether the target account of a top-level creation transaction
   * was already alive (EIP-161 non-empty) before creation; `runTx` refunds
   * the intrinsic new-account state gas when true or the creation failed.
   * Optional for custom {@link EVMInterface} implementations.
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  createTxTargetAlive?: boolean
}

export type EVMProfilerOpts = {
  /** When true, collect opcode and precompile timing data */
  enabled: boolean
}

/**
 * Options for instantiating a {@link EVM}.
 */
export interface EVMOpts {
  /**
   * Use a {@link @ethereumjs/common!Common} instance for EVM instantiation.
   *
   * ### Supported EIPs
   *
   * Sorted by EIP number:
   *
   * - [EIP-1153](https://eips.ethereum.org/EIPS/eip-1153) - Transient storage opcodes (Cancun)
   * - [EIP-1559](https://eips.ethereum.org/EIPS/eip-1559) - Fee market change for ETH 1.0 chain
   * - [EIP-2537](https://eips.ethereum.org/EIPS/eip-2537) - Precompile for BLS12-381 curve operations (Prague)
   * - [EIP-2565](https://eips.ethereum.org/EIPS/eip-2565) - ModExp gas cost
   * - [EIP-2718](https://eips.ethereum.org/EIPS/eip-2718) - Transaction Types
   * - [EIP-2780](https://eips.ethereum.org/EIPS/eip-2780) - Reduce intrinsic transaction gas (Amsterdam, experimental)
   * - [EIP-2929](https://eips.ethereum.org/EIPS/eip-2929) - Gas cost increases for state access opcodes
   * - [EIP-2930](https://eips.ethereum.org/EIPS/eip-2930) - Optional access list tx type
   * - [EIP-2935](https://eips.ethereum.org/EIPS/eip-2935) - Serve historical block hashes in state (Prague)
   * - [EIP-3198](https://eips.ethereum.org/EIPS/eip-3198) - Base fee opcode
   * - [EIP-3529](https://eips.ethereum.org/EIPS/eip-3529) - Reduction in refunds
   * - [EIP-3541](https://eips.ethereum.org/EIPS/eip-3541) - Reject new contracts starting with the 0xEF byte
   * - [EIP-3554](https://eips.ethereum.org/EIPS/eip-3554) - Difficulty Bomb Delay to December 2021 (only PoW networks)
   * - [EIP-3607](https://eips.ethereum.org/EIPS/eip-3607) - Reject transactions from senders with deployed code
   * - [EIP-3651](https://eips.ethereum.org/EIPS/eip-3651) - Warm COINBASE (Shanghai)
   * - [EIP-3675](https://eips.ethereum.org/EIPS/eip-3675) - Upgrade consensus to Proof-of-Stake
   * - [EIP-3855](https://eips.ethereum.org/EIPS/eip-3855) - PUSH0 opcode (Shanghai)
   * - [EIP-3860](https://eips.ethereum.org/EIPS/eip-3860) - Limit and meter initcode (Shanghai)
   * - [EIP-4345](https://eips.ethereum.org/EIPS/eip-4345) - Difficulty Bomb Delay to June 2022
   * - [EIP-4399](https://eips.ethereum.org/EIPS/eip-4399) - Supplant DIFFICULTY opcode with PREVRANDAO (Merge)
   * - [EIP-4788](https://eips.ethereum.org/EIPS/eip-4788) - Beacon block root in the EVM (Cancun)
   * - [EIP-4844](https://eips.ethereum.org/EIPS/eip-4844) - Shard Blob Transactions (Cancun)
   * - [EIP-4895](https://eips.ethereum.org/EIPS/eip-4895) - Beacon chain push withdrawals as operations (Shanghai)
   * - [EIP-5133](https://eips.ethereum.org/EIPS/eip-5133) - Delaying Difficulty Bomb to mid-September 2022 (Gray Glacier)
   * - [EIP-5656](https://eips.ethereum.org/EIPS/eip-5656) - MCOPY - Memory copying instruction (Cancun)
   * - [EIP-6110](https://eips.ethereum.org/EIPS/eip-6110) - Supply validator deposits on chain (Prague)
   * - [EIP-6780](https://eips.ethereum.org/EIPS/eip-6780) - SELFDESTRUCT only in same transaction (Cancun)
   * - [EIP-7002](https://eips.ethereum.org/EIPS/eip-7002) - Execution layer triggerable exits (Prague)
   * - [EIP-7251](https://eips.ethereum.org/EIPS/eip-7251) - Increase the MAX_EFFECTIVE_BALANCE (Prague)
   * - [EIP-7516](https://eips.ethereum.org/EIPS/eip-7516) - BLOBBASEFEE opcode (Cancun)
   * - [EIP-7594](https://eips.ethereum.org/EIPS/eip-7594) - PeerDAS blob transactions (Osaka)
   * - [EIP-7623](https://eips.ethereum.org/EIPS/eip-7623) - Increase calldata cost (Prague)
   * - [EIP-7685](https://eips.ethereum.org/EIPS/eip-7685) - General purpose execution layer requests (Prague)
   * - [EIP-7691](https://eips.ethereum.org/EIPS/eip-7691) - Blob throughput increase (Prague)
   * - [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702) - Set EOA account code (Prague)
   * - [EIP-7708](https://eips.ethereum.org/EIPS/eip-7708) - ETH transfers emit a log (Amsterdam)
   * - [EIP-7709](https://eips.ethereum.org/EIPS/eip-7709) - Read BLOCKHASH from storage and update cost (Verkle, experimental)
   * - [EIP-7778](https://eips.ethereum.org/EIPS/eip-7778) - Block-level gas accounting without refunds (Amsterdam)
   * - [EIP-7823](https://eips.ethereum.org/EIPS/eip-7823) - Set upper bounds for MODEXP (Osaka)
   * - [EIP-7825](https://eips.ethereum.org/EIPS/eip-7825) - Transaction gas limit cap (Osaka)
   * - [EIP-7843](https://eips.ethereum.org/EIPS/eip-7843) - SLOTNUM opcode (Amsterdam)
   * - [EIP-7864](https://eips.ethereum.org/EIPS/eip-7864) - Ethereum state using a unified binary tree (experimental)
   * - [EIP-7883](https://eips.ethereum.org/EIPS/eip-7883) - ModExp gas cost increase (Osaka)
   * - [EIP-7918](https://eips.ethereum.org/EIPS/eip-7918) - Blob base fee bounded by execution cost (Osaka)
   * - [EIP-7928](https://eips.ethereum.org/EIPS/eip-7928) - Block Level Access Lists (Amsterdam)
   * - [EIP-7934](https://eips.ethereum.org/EIPS/eip-7934) - RLP Execution Block Size Limit (Osaka)
   * - [EIP-7939](https://eips.ethereum.org/EIPS/eip-7939) - Count leading zeros (CLZ) opcode (Osaka)
   * - [EIP-7951](https://eips.ethereum.org/EIPS/eip-7951) - Precompile for secp256r1 curve support (Osaka)
   * - [EIP-7954](https://eips.ethereum.org/EIPS/eip-7954) - Increase max contract and initcode size (Amsterdam)
   * - [EIP-7976](https://eips.ethereum.org/EIPS/eip-7976) - Increase calldata floor cost (Amsterdam)
   * - [EIP-7981](https://eips.ethereum.org/EIPS/eip-7981) - Access list data pricing (Amsterdam)
   * - [EIP-8024](https://eips.ethereum.org/EIPS/eip-8024) - DUPN, SWAPN and EXCHANGE instructions (Amsterdam)
   * - [EIP-8037](https://eips.ethereum.org/EIPS/eip-8037) - State creation gas cost increase (Amsterdam)
   *
   * *Annotations:*
   *
   * - Hardfork labels (e.g. `(Prague)`) indicate default activation on that fork
   * - `(experimental)` marks unstable specs; behaviour can change on patch releases
   * - Release ↔ spec tracking: canonical Amsterdam overview in `@ethereumjs/vm` README (`#amsterdam-hardfork`)
   */
  common?: Common

  /**
   * Allows unlimited contract sizes while debugging. By setting this to `true`, the check for
   * contract size limit of 24KB (see [EIP-170](https://git.io/vxZkK)) is bypassed.
   *
   * Default: `false` [ONLY set to `true` during debugging]
   */
  allowUnlimitedContractSize?: boolean

  /**
   * Allows unlimited contract code-size init while debugging. This (partially) disables EIP-3860.
   * Gas cost for initcode size analysis will still be charged. Use with caution.
   */
  allowUnlimitedInitCodeSize?: boolean

  /**
   * EVM parameters sorted by EIP can be found in the exported `paramsEVM` dictionary,
   * which is internally passed to the associated `@ethereumjs/common` instance which
   * manages parameter selection based on the hardfork and EIP settings.
   *
   * This option allows providing a custom set of parameters. Note that parameters
   * get fully overwritten, so you need to extend the default parameter dict
   * to provide the full parameter set.
   *
   * It is recommended to deep-clone the params object for this to avoid side effects:
   *
   * ```ts
   * const params = JSON.parse(JSON.stringify(paramsEVM))
   * params['1679']['bn254AddGas'] = 100 // 150
   * ```
   */
  params?: ParamsDict

  /**
   * Override or add custom opcodes to the EVM instruction set
   * These custom opcodes are EIP-agnostic and are always statically added
   * To delete an opcode, add an entry of format `{opcode: number}`. This will delete that opcode from the EVM.
   * If this opcode is then used in the EVM, the `INVALID` opcode would instead be used.
   * To add an opcode, add an entry of the following format:
   * {
   *    // The opcode number which will invoke the custom opcode logic
   *    opcode: number
   *    // The name of the opcode (as seen in the `step` event)
   *    opcodeName: string
   *    // The base fee of the opcode
   *    baseFee: number
   *    // If the opcode charges dynamic gas, add this here. To charge the gas, use the `i` methods of the BN, to update the charged gas
   *    gasFunction?: function(runState: RunState, gas: BN, common: Common)
   *    // The logic of the opcode which holds the logic of changing the current state
   *    logicFunction: function(runState: RunState)
   * }
   * Note: gasFunction and logicFunction can both be async or synchronous functions
   */
  customOpcodes?: CustomOpcode[]

  /*
   * Adds custom precompiles. This is hardfork-agnostic: these precompiles are always activated
   * If only an address is given, the precompile is deleted
   * If an address and a `PrecompileFunc` is given, this precompile is inserted or overridden
   * Please ensure `PrecompileFunc` has exactly one parameter `input: PrecompileInput`
   */
  customPrecompiles?: CustomPrecompile[]

  /**
   * For the EIP-2537 BLS Precompiles, the native JS `ethereum-cryptography` (`@noble/curves`)
   * https://github.com/ethereum/js-ethereum-cryptography BLS12-381 curve implementation
   * is used (see `noble.ts` file in the `precompiles/bls12_381/` folder).
   *
   * To use an alternative implementation this option can be used by passing
   * in a wrapper implementation integrating the desired library and adhering
   * to the `EVMBLSInterface` specification.
   *
   * An interface for the MCL WASM implementation https://github.com/herumi/mcl-wasm
   * is shipped with this library which can be used as follows (with `mcl-wasm` being
   * explicitly added to the set of dependencies):
   *
   * ```ts
   * import * as mcl from 'mcl-wasm'
   *
   * await mcl.init(mcl.BLS12_381)
   * const evm = await createEVM({ bls: new MCLBLS(mcl) })
   * ```
   */
  bls?: EVMBLSInterface

  /**
   * For the EIP-196/EIP-197 BN254 (alt_BN128) EC precompiles, the native JS `ethereum-cryptography`
   * (`@noble/curves`) https://github.com/ethereum/js-ethereum-cryptography BN254 curve implementation
   * is used (see `noble.ts` file in the `precompiles/bn254/` folder).
   *
   * To use an alternative implementation this option can be used by passing
   * in a wrapper implementation integrating the desired library and adhering
   * to the `EVMBN254Interface` specification.
   *
   * An interface for a WASM wrapper https://github.com/ethereumjs/rustbn.js around the
   * Parity fork of the Zcash bn pairing cryptography library is shipped with this library
   * which can be used as follows (with `rustbn.js` being explicitly added to the set of
   * dependencies):
   *
   * ```ts
   * import { initRustBN } from 'rustbn-wasm'
   *
   * const bn254 = await initRustBN()
   * const evm = await createEVM({ bn254: new RustBN254(bn254) })
   * ```
   */
  bn254?: EVMBN254Interface

  /*
   * The EVM comes with a basic dependency-minimized `SimpleStateManager` implementation
   * which serves most code execution use cases and which is included in the
   * `@ethereumjs/statemanager` package.
   *
   * The `@ethereumjs/statemanager` package also provides a variety of state manager
   * implementations for different needs (MPT-tree backed, RPC, experimental binary tree)
   * which can be used by this option as a replacement.
   */
  stateManager?: StateManagerInterface

  /**
   * The EVM comes with a basic mock blockchain interface and implementation for
   * non-block containing use cases.
   *
   * For block-containing setups use the full blockchain implementation from the
   * `@ethereumjs/blockchain package.
   */
  blockchain?: EVMMockBlockchainInterface

  /**
   * Optional performance profiler settings for opcode and precompile timing.
   */
  profiler?: EVMProfilerOpts

  /**
   * Opt-in synchronous interpreter (`BinaryInterpreter`).
   *
   * Default `false` keeps the classic interpreter. `true` runs Frontier through
   * Hegota bytecode on the binary loop. Frames that need step tracing, debug,
   * the profiler, custom opcodes, a gas limit above `Number.MAX_SAFE_INTEGER`,
   * or Verkle / binary-tree code charging use the classic interpreter automatically.
   *
   * @remarks Experimental: API and functionality are not yet stable and may change across releases.
   * Production usage should be evaluated with care depending on the use case.
   */
  binary?: boolean

  /**
   * Optional pre-built block access list when EIP-7928 is active.
   * If omitted, {@link EVM} creates one automatically when the EIP is activated.
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  blockLevelAccessList?: BlockLevelAccessList

  /**
   * When running the EVM with PoA consensus, the `cliqueSigner` function from the `@ethereumjs/block` class
   * must be provided along with a `BlockHeader` so that the coinbase can be correctly retrieved when the
   * `Interpreter.getBlockCoinbase` method is called.
   */
  cliqueSigner?: (header: Block['header']) => Address
}

/**
 * Result of executing a message via the {@link EVM}.
 */
export interface EVMResult {
  /**
   * Address of created account during transaction, if any
   */
  createdAddress?: Address
  /**
   * Contains the results from running the code, if any, as described in {@link @ethereumjs/evm!EVM.runCode}.
   */
  execResult: ExecResult
}

/**
 * Result of executing a call via the {@link EVM}.
 */
export interface ExecResult {
  runState?: RunState
  /**
   * Description of the exception, if any occurred
   */
  exceptionError?: EVMError
  /**
   * Amount of gas left
   */
  gas?: bigint
  /**
   * Amount of gas the code used to run
   */
  executionGasUsed: bigint
  /**
   * Return value from the contract
   */
  returnValue: Uint8Array
  /**
   * Logs emitted during execution (`LOG0`–`LOG4`, and fork-specific synthetic logs such as
   * [EIP-7708](https://eips.ethereum.org/EIPS/eip-7708) on `runCall`). Cleared when execution
   * reverts. See the package README section on event logs.
   */
  logs?: Log[]
  /**
   * Selfdestructed accounts mapped to their beneficiary
   */
  selfdestruct?: SelfdestructMap
  /**
   * Map of addresses which were created (used in EIP 6780)
   */
  createdAddresses?: Set<PrefixedHexString>
  /**
   * The gas refund counter
   */
  gasRefund?: bigint
  /**
   * Amount of blob gas consumed by the transaction
   */
  blobGasUsed?: bigint
  /**
   * EIP-8037: state gas paid from the frame's regular gas (spilled),
   * including spill merged from successful child frames. Propagated to the
   * parent frame's spill tracker on success; zeroed on frame failure.
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  stateGasSpilled?: bigint
}

/**
 * High level wrapper for BLS libraries used
 * for the BLS precompiles
 */
export type EVMBLSInterface = {
  init?(): void
  addG1(input: Uint8Array): Uint8Array
  addG2(input: Uint8Array): Uint8Array
  mapFPtoG1(input: Uint8Array): Uint8Array
  mapFP2toG2(input: Uint8Array): Uint8Array
  msmG1(input: Uint8Array): Uint8Array
  msmG2(input: Uint8Array): Uint8Array
  pairingCheck(input: Uint8Array): Uint8Array
}

/**
 * High level wrapper for BN254 (alt_BN128) libraries
 * used for the BN254 (alt_BN128) EC precompiles
 */
export type EVMBN254Interface = {
  add: (input: Uint8Array) => Uint8Array
  mul: (input: Uint8Array) => Uint8Array
  pairing: (input: Uint8Array) => Uint8Array
}

/**
 * Log emitted during EVM execution.
 *
 * Tuple of `[emitterAddress, topics, data]` — the same shape used in transaction receipts
 * (`receipt.logs`) and JSON-RPC log objects (before field renaming). See the package README
 * section on event logs and
 * [Receipts and event logs](https://github.com/ethereumjs/ethereumjs-monorepo/tree/master/packages/vm#receipts-and-event-logs)
 * in `@ethereumjs/vm`.
 */
export type Log = [address: Uint8Array, topics: Uint8Array[], data: Uint8Array]

/** Minimal block header fields available to the EVM during execution. */
export type Block = {
  header: {
    number: bigint
    coinbase: Address
    timestamp: bigint
    difficulty: bigint
    prevRandao: Uint8Array
    gasLimit: bigint
    baseFeePerGas?: bigint
    slotNumber?: bigint
    getBlobGasPrice(): bigint | undefined
  }
}

/** EIP-1153 transient storage keyed by address and 32-byte slot. */
export interface TransientStorageInterface {
  get(addr: Address, key: Uint8Array): Uint8Array
  put(addr: Address, key: Uint8Array, value: Uint8Array): void
  commit(): void
  checkpoint(): void
  revert(): void
  toJSON(): { [address: string]: { [key: string]: string } }
  clear(): void
}

/** Minimal block reference returned by {@link EVMMockBlockchainInterface.getBlock}. */
export type EVMMockBlock = {
  hash(): Uint8Array
}

/** Lightweight blockchain interface used by stand-alone EVM execution. */
export interface EVMMockBlockchainInterface {
  getBlock(blockId: number): Promise<EVMMockBlock>
  putBlock(block: EVMMockBlock): Promise<void>
  shallowCopy(): EVMMockBlockchainInterface
}

/** In-memory mock blockchain for tests and stand-alone {@link createEVM} defaults. */
export class EVMMockBlockchain implements EVMMockBlockchainInterface {
  async getBlock() {
    return {
      hash() {
        return new Uint8Array(32)
      },
    }
  }
  async putBlock() {}
  shallowCopy() {
    return this
  }
}

/** EIP-7702 delegation prefix (`0xef0100`) at the start of delegated EOA code. */
export const DELEGATION_7702_FLAG = new Uint8Array([0xef, 0x01, 0x00])
