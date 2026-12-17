[**@ethereumjs/evm**](../README.md)

***

[@ethereumjs/evm](../README.md) / EVMOpts

# Interface: EVMOpts

Defined in: [types.ts:282](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L282)

Options for instantiating a [EVM](../classes/EVM.md).

## Properties

### allowUnlimitedContractSize?

> `optional` **allowUnlimitedContractSize?**: `boolean`

Defined in: [types.ts:358](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L358)

Allows unlimited contract sizes while debugging. By setting this to `true`, the check for
contract size limit of 24KB (see [EIP-170](https://git.io/vxZkK)) is bypassed.

Default: `false` [ONLY set to `true` during debugging]

***

### allowUnlimitedInitCodeSize?

> `optional` **allowUnlimitedInitCodeSize?**: `boolean`

Defined in: [types.ts:364](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L364)

Allows unlimited contract code-size init while debugging. This (partially) disables EIP-3860.
Gas cost for initcode size analysis will still be charged. Use with caution.

***

### binary?

> `optional` **binary?**: `boolean`

Defined in: [types.ts:495](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L495)

Opt-in synchronous interpreter (`BinaryInterpreter`).

Default `false` keeps the classic interpreter. `true` runs Frontier through
Hegota bytecode on the binary loop. Frames that need step tracing, debug,
the profiler, custom opcodes, a gas limit above `Number.MAX_SAFE_INTEGER`,
or Verkle / binary-tree code charging use the classic interpreter automatically.

#### Remarks

Experimental: API and functionality are not yet stable and may change across releases.
Production usage should be evaluated with care depending on the use case.

***

### blockchain?

> `optional` **blockchain?**: [`EVMMockBlockchainInterface`](EVMMockBlockchainInterface.md)

Defined in: [types.ts:477](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L477)

The EVM comes with a basic mock blockchain interface and implementation for
non-block containing use cases.

For block-containing setups use the full blockchain implementation from the
`@ethereumjs/blockchain package.

***

### blockLevelAccessList?

> `optional` **blockLevelAccessList?**: `BlockLevelAccessList`

Defined in: [types.ts:501](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L501)

Optional pre-built block access list when EIP-7928 is active.
If omitted, [EVM](../classes/EVM.md) creates one automatically when the EIP is activated.

***

### bls?

> `optional` **bls?**: [`EVMBLSInterface`](../type-aliases/EVMBLSInterface.md)

Defined in: [types.ts:434](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L434)

For the EIP-2537 BLS Precompiles, the native JS `ethereum-cryptography` (`@noble/curves`)
https://github.com/ethereum/js-ethereum-cryptography BLS12-381 curve implementation
is used (see `noble.ts` file in the `precompiles/bls12_381/` folder).

To use an alternative implementation this option can be used by passing
in a wrapper implementation integrating the desired library and adhering
to the `EVMBLSInterface` specification.

An interface for the MCL WASM implementation https://github.com/herumi/mcl-wasm
is shipped with this library which can be used as follows (with `mcl-wasm` being
explicitly added to the set of dependencies):

```ts
import * as mcl from 'mcl-wasm'

await mcl.init(mcl.BLS12_381)
const evm = await createEVM({ bls: new MCLBLS(mcl) })
```

***

### bn254?

> `optional` **bn254?**: [`EVMBN254Interface`](../type-aliases/EVMBN254Interface.md)

Defined in: [types.ts:457](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L457)

For the EIP-196/EIP-197 BN254 (alt_BN128) EC precompiles, the native JS `ethereum-cryptography`
(`@noble/curves`) https://github.com/ethereum/js-ethereum-cryptography BN254 curve implementation
is used (see `noble.ts` file in the `precompiles/bn254/` folder).

To use an alternative implementation this option can be used by passing
in a wrapper implementation integrating the desired library and adhering
to the `EVMBN254Interface` specification.

An interface for a WASM wrapper https://github.com/ethereumjs/rustbn.js around the
Parity fork of the Zcash bn pairing cryptography library is shipped with this library
which can be used as follows (with `rustbn.js` being explicitly added to the set of
dependencies):

```ts
import { initRustBN } from 'rustbn-wasm'

const bn254 = await initRustBN()
const evm = await createEVM({ bn254: new RustBN254(bn254) })
```

***

### cliqueSigner?

> `optional` **cliqueSigner?**: (`header`) => [`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

Defined in: [types.ts:508](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L508)

When running the EVM with PoA consensus, the `cliqueSigner` function from the `@ethereumjs/block` class
must be provided along with a `BlockHeader` so that the coinbase can be correctly retrieved when the
`Interpreter.getBlockCoinbase` method is called.

#### Parameters

##### header

###### baseFeePerGas?

`bigint`

###### coinbase

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

###### difficulty

`bigint`

###### gasLimit

`bigint`

###### number

`bigint`

###### prevRandao

`Uint8Array`

###### slotNumber?

`bigint`

###### timestamp

`bigint`

###### getBlobGasPrice

#### Returns

[`Address`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/util/docs/classes/Address.md)

***

### common?

> `optional` **common?**: [`Common`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md)

Defined in: [types.ts:350](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L350)

Use a [@ethereumjs/common!Common](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/classes/Common.md) instance for EVM instantiation.

### Supported EIPs

Sorted by EIP number:

- [EIP-1153](https://eips.ethereum.org/EIPS/eip-1153) - Transient storage opcodes (Cancun)
- [EIP-1559](https://eips.ethereum.org/EIPS/eip-1559) - Fee market change for ETH 1.0 chain
- [EIP-2537](https://eips.ethereum.org/EIPS/eip-2537) - Precompile for BLS12-381 curve operations (Prague)
- [EIP-2565](https://eips.ethereum.org/EIPS/eip-2565) - ModExp gas cost
- [EIP-2718](https://eips.ethereum.org/EIPS/eip-2718) - Transaction Types
- [EIP-2780](https://eips.ethereum.org/EIPS/eip-2780) - Reduce intrinsic transaction gas (Amsterdam)
- [EIP-2929](https://eips.ethereum.org/EIPS/eip-2929) - Gas cost increases for state access opcodes
- [EIP-2930](https://eips.ethereum.org/EIPS/eip-2930) - Optional access list tx type
- [EIP-2935](https://eips.ethereum.org/EIPS/eip-2935) - Serve historical block hashes in state (Prague)
- [EIP-3198](https://eips.ethereum.org/EIPS/eip-3198) - Base fee opcode
- [EIP-3529](https://eips.ethereum.org/EIPS/eip-3529) - Reduction in refunds
- [EIP-3541](https://eips.ethereum.org/EIPS/eip-3541) - Reject new contracts starting with the 0xEF byte
- [EIP-3554](https://eips.ethereum.org/EIPS/eip-3554) - Difficulty Bomb Delay to December 2021 (only PoW networks)
- [EIP-3607](https://eips.ethereum.org/EIPS/eip-3607) - Reject transactions from senders with deployed code
- [EIP-3651](https://eips.ethereum.org/EIPS/eip-3651) - Warm COINBASE (Shanghai)
- [EIP-3675](https://eips.ethereum.org/EIPS/eip-3675) - Upgrade consensus to Proof-of-Stake
- [EIP-3855](https://eips.ethereum.org/EIPS/eip-3855) - PUSH0 opcode (Shanghai)
- [EIP-3860](https://eips.ethereum.org/EIPS/eip-3860) - Limit and meter initcode (Shanghai)
- [EIP-4345](https://eips.ethereum.org/EIPS/eip-4345) - Difficulty Bomb Delay to June 2022
- [EIP-4399](https://eips.ethereum.org/EIPS/eip-4399) - Supplant DIFFICULTY opcode with PREVRANDAO (Merge)
- [EIP-4788](https://eips.ethereum.org/EIPS/eip-4788) - Beacon block root in the EVM (Cancun)
- [EIP-4844](https://eips.ethereum.org/EIPS/eip-4844) - Shard Blob Transactions (Cancun)
- [EIP-4895](https://eips.ethereum.org/EIPS/eip-4895) - Beacon chain push withdrawals as operations (Shanghai)
- [EIP-5133](https://eips.ethereum.org/EIPS/eip-5133) - Delaying Difficulty Bomb to mid-September 2022 (Gray Glacier)
- [EIP-5656](https://eips.ethereum.org/EIPS/eip-5656) - MCOPY - Memory copying instruction (Cancun)
- [EIP-6110](https://eips.ethereum.org/EIPS/eip-6110) - Supply validator deposits on chain (Prague)
- [EIP-6780](https://eips.ethereum.org/EIPS/eip-6780) - SELFDESTRUCT only in same transaction (Cancun)
- [EIP-7002](https://eips.ethereum.org/EIPS/eip-7002) - Execution layer triggerable exits (Prague)
- [EIP-7251](https://eips.ethereum.org/EIPS/eip-7251) - Increase the MAX_EFFECTIVE_BALANCE (Prague)
- [EIP-7516](https://eips.ethereum.org/EIPS/eip-7516) - BLOBBASEFEE opcode (Cancun)
- [EIP-7594](https://eips.ethereum.org/EIPS/eip-7594) - PeerDAS blob transactions (Osaka)
- [EIP-7623](https://eips.ethereum.org/EIPS/eip-7623) - Increase calldata cost (Prague)
- [EIP-7685](https://eips.ethereum.org/EIPS/eip-7685) - General purpose execution layer requests (Prague)
- [EIP-7691](https://eips.ethereum.org/EIPS/eip-7691) - Blob throughput increase (Prague)
- [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702) - Set EOA account code (Prague)
- [EIP-7708](https://eips.ethereum.org/EIPS/eip-7708) - ETH transfers emit a log (Amsterdam)
- [EIP-7709](https://eips.ethereum.org/EIPS/eip-7709) - Read BLOCKHASH from storage and update cost (Verkle, experimental)
- [EIP-7778](https://eips.ethereum.org/EIPS/eip-7778) - Block-level gas accounting without refunds (Amsterdam)
- [EIP-7823](https://eips.ethereum.org/EIPS/eip-7823) - Set upper bounds for MODEXP (Osaka)
- [EIP-7825](https://eips.ethereum.org/EIPS/eip-7825) - Transaction gas limit cap (Osaka)
- [EIP-7843](https://eips.ethereum.org/EIPS/eip-7843) - SLOTNUM opcode (Amsterdam)
- [EIP-7864](https://eips.ethereum.org/EIPS/eip-7864) - Ethereum state using a unified binary tree (experimental)
- [EIP-7883](https://eips.ethereum.org/EIPS/eip-7883) - ModExp gas cost increase (Osaka)
- [EIP-7918](https://eips.ethereum.org/EIPS/eip-7918) - Blob base fee bounded by execution cost (Osaka)
- [EIP-7928](https://eips.ethereum.org/EIPS/eip-7928) - Block Level Access Lists (Amsterdam)
- [EIP-7934](https://eips.ethereum.org/EIPS/eip-7934) - RLP Execution Block Size Limit (Osaka)
- [EIP-7939](https://eips.ethereum.org/EIPS/eip-7939) - Count leading zeros (CLZ) opcode (Osaka)
- [EIP-7951](https://eips.ethereum.org/EIPS/eip-7951) - Precompile for secp256r1 curve support (Osaka)
- [EIP-7954](https://eips.ethereum.org/EIPS/eip-7954) - Increase max contract and initcode size (Amsterdam)
- [EIP-7976](https://eips.ethereum.org/EIPS/eip-7976) - Increase calldata floor cost (Amsterdam)
- [EIP-7981](https://eips.ethereum.org/EIPS/eip-7981) - Access list data pricing (Amsterdam)
- [EIP-8024](https://eips.ethereum.org/EIPS/eip-8024) - DUPN, SWAPN and EXCHANGE instructions (Amsterdam)
- [EIP-8037](https://eips.ethereum.org/EIPS/eip-8037) - State creation gas cost increase (Amsterdam)

*Annotations:*

- Hardfork labels (e.g. `(Prague)`) indicate default activation on that fork
- `(experimental)` marks unstable specs; behaviour can change on patch releases
- Release ↔ spec tracking: canonical Amsterdam overview in `@ethereumjs/vm` README (`#amsterdam-hardfork`)

***

### customOpcodes?

> `optional` **customOpcodes?**: [`CustomOpcode`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/docs/type-aliases/CustomOpcode.md)[]

Defined in: [types.ts:404](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L404)

Override or add custom opcodes to the EVM instruction set
These custom opcodes are EIP-agnostic and are always statically added
To delete an opcode, add an entry of format `{opcode: number}`. This will delete that opcode from the EVM.
If this opcode is then used in the EVM, the `INVALID` opcode would instead be used.
To add an opcode, add an entry of the following format:
{
   // The opcode number which will invoke the custom opcode logic
   opcode: number
   // The name of the opcode (as seen in the `step` event)
   opcodeName: string
   // The base fee of the opcode
   baseFee: number
   // If the opcode charges dynamic gas, add this here. To charge the gas, use the `i` methods of the BN, to update the charged gas
   gasFunction?: function(runState: RunState, gas: BN, common: Common)
   // The logic of the opcode which holds the logic of changing the current state
   logicFunction: function(runState: RunState)
}
Note: gasFunction and logicFunction can both be async or synchronous functions

***

### customPrecompiles?

> `optional` **customPrecompiles?**: [`CustomPrecompile`](../type-aliases/CustomPrecompile.md)[]

Defined in: [types.ts:412](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L412)

***

### params?

> `optional` **params?**: `ParamsDict`

Defined in: [types.ts:382](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L382)

EVM parameters sorted by EIP can be found in the exported `paramsEVM` dictionary,
which is internally passed to the associated `@ethereumjs/common` instance which
manages parameter selection based on the hardfork and EIP settings.

This option allows providing a custom set of parameters. Note that parameters
get fully overwritten, so you need to extend the default parameter dict
to provide the full parameter set.

It is recommended to deep-clone the params object for this to avoid side effects:

```ts
const params = JSON.parse(JSON.stringify(paramsEVM))
params['1679']['bn254AddGas'] = 100 // 150
```

***

### profiler?

> `optional` **profiler?**: `EVMProfilerOpts`

Defined in: [types.ts:482](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L482)

Optional performance profiler settings for opcode and precompile timing.

***

### stateManager?

> `optional` **stateManager?**: [`StateManagerInterface`](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/common/docs/interfaces/StateManagerInterface.md)

Defined in: [types.ts:468](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/evm/src/types.ts#L468)
