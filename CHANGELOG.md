# EthereumJS — Release Notes

Round-level release hubs for synchronized `@ethereumjs/*` `v10` library releases (`v<version>` GitHub Releases).

Each release section below gives a single entry point for humans and coding agents: a quick triage table (pillars, affected packages, stability, upgrade impact), weighted stories for the release, and links to per-package changelogs under `packages/<pkg>/CHANGELOG.md`.

For releases prior to `v10.2.0`, see [`packages/vm/CHANGELOG.md`](./packages/vm/CHANGELOG.md) and [GitHub tags](https://github.com/ethereumjs/ethereumjs-monorepo/tags).

## 10.2.0 - 2026-12-17

A major `v10` minor release across **15 active `@ethereumjs/*` libraries** (115+ commits since `10.1.3`): graduating **Amsterdam** to mainnet-scheduled support, introducing the opt-in **Binary EVM** and flat/binary state stack, debuting **`@ethereumjs/beacon-light`**, adding standalone **`BinaryPathMPT`**, and restoring **`@ethereumjs/wallet`** and **`@ethereumjs/e2store`** to the active release line.

> **Package roster note:** `@ethereumjs/client` has been archived under `archive/client` ([#4385](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4385)); `@ethereumjs/devp2p` is temporarily held from synchronized publishing until `@ethereumjs/ethy` networking settles (targeted Jan 2027); `@ethereumjs/ethy` (`0.x`, `AGPL-3.0-only`) follows its own independent release cadence.

### Triage at a glance

| Pillar | Key packages | Status | Upgrade impact |
| --- | --- | --- | --- |
| **Amsterdam hardfork** (`tests@v21.0.3`, Sepolia/Hoodi/Mainnet) | `vm`, `evm`, `block`, `tx`, `common`, `statemanager`, `util` | **Stable** | Drop-in on Osaka & earlier; Amsterdam blocks now always verify `blockAccessListHash` |
| **Opt-in Binary EVM & flat/binary state** (`binary: true`, `FlatStateManager`) | `evm`, `vm`, `statemanager`, `util`, `common` | **Experimental** | Opt-in only; classic EVM & `MerkleStateManager` remain defaults |
| **`@ethereumjs/beacon-light`** (BLS12-381 consensus light client) | `beacon-light`, `common` | **New · Experimental** | Additive new package (first npm publish) |
| **Standalone `BinaryPathMPT` & trie speedups** | `mpt` | **Experimental + Stable** | Additive opt-in trie + faster classic `MerklePatriciaTrie` |
| **`@ethereumjs/wallet`** (direct `@noble`/`@scure`, S0 hardening) | `wallet` | **Under review** | Re-activated from `10.0.0`; public API compatible; pending dedicated S0 review |
| **`@ethereumjs/e2store`** (pure-TS SSZ, CRC32C, zero-copy reads) | `e2store` | **Breaking** | Re-activated from `10.0.0`; dropped LevelDB/`exportHistory` & returns raw SSZ `Uint8Array` |
| **Runtime floor, EOF removal & strict input guards** | All active (`rlp`, `tx`, `util`, `common`, `evm`, `vm`) | **Caveat** | Requires **Node.js ≥ 22**; `@noble/*` 2.4/2.5; unshipped EOF removed; stricter RLP/tx/7702 checks |

---

### Amsterdam hardfork — graduated to mainnet-scheduled

In `10.1.2` and `10.1.3`, Amsterdam shipped as an experimental devnet preview. In **`10.2.0`**, the full **14-EIP `Hardfork.Amsterdam` bundle** graduates to **mainnet-scheduled support**: activation timestamps and fork hashes are configured in `@ethereumjs/common` for **Sepolia** (active Oct 6, 2026), **Hoodi** (active Dec 15, 2026), and **Mainnet** (scheduled Jan 26, 2027, epoch `505600`), and both the classic and Binary EVM pass the official [tests@v21.0.3](https://github.com/ethereum/execution-specs/releases/tag/tests%40v21.0.3) Amsterdam and BPO transition suites ([#4480](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4480), [#4507](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4507)).

Amsterdam changes how blocks are accounted, validated, and synced — and each EthereumJS library now covers its slice cleanly without pulling in the whole stack:

- **Configure & schedule (`@ethereumjs/common`):** Flip the entire 14-EIP bundle with `new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })`, or import custom devnet/testnet configs via `parseGethGenesis` (`amsterdamTime`, `hegotaTime`, and Amsterdam genesis header fields).
- **Transactions & wallet sizing (`@ethereumjs/tx`, `@ethereumjs/vm`):** Amsterdam introduces **two-dimensional gas** (EIP-8037 regular vs. state gas), revised intrinsic/floor pricing (EIP-2780, EIP-7976, EIP-7981), and repriced state access (EIP-8038). Wallets must not assume `21_000` gas for transfers to fresh accounts (~`183_600` additional state gas applies) — call `estimateTxGasDimensions(vm, tx)` for `recommendedGasLimit`, read `txRegularGas` / `txStateGas` / `blockGasSpent` from `RunTxResult` (EIP-7778 keeps tx refunds out of block `gasUsed`), or use `tx.getMinimumGasLimit()`.
- **Blocks, headers & execution payloads (`@ethereumjs/block`, `@ethereumjs/vm`):** Full support for `slotNumber` (EIP-7843) and `blockAccessListHash` (EIP-7928) across headers, `buildBlock()`, and Beacon execution payloads, plus EIP-8282 builder deposit/exit execution requests (`CLRequestType` 3 and 4). In `10.2.0`, `runBlock()` now validates the computed `blockAccessListHash` against the header **unconditionally** after execution even when no external BAL is passed ([#4447](https://github.com/ethereumjs/ethereumjs-monorepo/issues/4447)), and fixes BAL recording for rolled-back EIP-7702 authorizations and reverted no-op writes ([#4455](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4455)).
- **Execution-free state sync (`@ethereumjs/statemanager`, `@ethereumjs/util`):** Apply a verified EIP-7928 Block Level Access List directly onto any state backend via `stateManager.consumeBAL(bal, { shouldApplyAccount })` without running the EVM, and validate, hash, or merge BALs offline (`validateBlockAccessListHashFromRLP`, `mergeBALsBinary`, `CompactBinaryBAL`) via `@ethereumjs/util`.
- **Opcodes, logs & contracts (`@ethereumjs/evm`):** `SLOTNUM` (EIP-7843), `DUPN`/`SWAPN`/`EXCHANGE` plus public immediate encode/decode helpers (`encodeEIP8024SingleImmediate`, `decodeEIP8024PairImmediate`, etc., [#4398](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4398)), 64 / 128 KiB contract & initcode limits (EIP-7954), EIP-7708 ETH transfer/burn system logs (also surfaced live via `evm.events.on('log')`, [#4316](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4316)), EIP-8246 non-burning `SELFDESTRUCT`, and EIP-7997 deterministic `CREATE2` factory cataloging.

> **Upgrade impact:** Drop-in on Osaka and earlier hardforks — Amsterdam rules only activate when `Hardfork.Amsterdam` (or a chain past its Amsterdam timestamp) is selected. EthereumJS covers the **execution-layer (Amsterdam)** surface; consensus-layer headliners (Glamsterdam / ePBS) live outside the execution stack. Full 14-EIP table and runnable walkthroughs: [`packages/vm/README.md#amsterdam-hardfork`](./packages/vm/README.md#amsterdam-hardfork).

---

### Opt-in Binary EVM & flat/binary state stack *(Experimental)*

`10.2.0` ships a synchronous, allocation-lean **Binary EVM** interpreter alongside flat and binary state primitives built for high-throughput replay, simulation, and sync ([#4507](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4507)):

- **Opt in cleanly:** pass `createVM({ binary: true })`, `createEVM({ binary: true })`, or set `BINARY_EVM=1` in Node. Classic EVM remains the default, and tracing hooks (`step` listeners, `DEBUG=ethjs`, profiler, `customOpcodes`) transparently fall back to the classic interpreter.
- **Measured speedup & consensus parity:** compute-heavy contract workloads on `FlatStateManager` / `SimpleStateManager` see **2×–13×** speedups (3×–6×+ typical on contract batches) with identical gas, receipts, state roots, and BAL output — verified across Frontier through Amsterdam in dual Classic + Binary EST CI.
- **Backing primitives across packages:**
  - `@ethereumjs/statemanager`: `FlatStateManager` storing fixed 104-byte binary accounts with resident sync hooks and address/slot-hash caches; `SimpleStateManager` O(1) lazy undo-log checkpoints; `OriginalStorageCache.peek()`/`remember()`; BAL reorg undo helpers (`captureBalUndo`, `revertBalUndo`, `BalUndoRing`) and resume-scale sets (`CompactHash128Set`, `NegativeLookupBloom`).
  - `@ethereumjs/util`: 104-byte `BinaryAccount` codec (`BINARY_ACCOUNT_SIZE`, `getBinaryAccount*`/`setBinaryAccount*`), hex-free `bytesToBigInt`/`bigIntToBytes`, and 32-byte word math (`readBigIntFromBytes32`, `writeBigIntFromBytes32`, `bigIntBitLength`, `bigIntByteLength`).
  - `@ethereumjs/common`: optional sync hooks on `StateManagerInterface`, plus `Common.configVersion`, `Common.paramNumber()`, and `Common.hardforkRank()` cached lookups.

---

### New package: `@ethereumjs/beacon-light` *(Experimental)*

First npm release of **`@ethereumjs/beacon-light`** ([#4431](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4431), [#4487](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4487), [#4489](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4489)) — a pure-TypeScript Ethereum consensus light client that verifies canonical execution `blockHash` and `stateRoot` values from untrusted Beacon REST endpoints using BLS12-381 sync committee signatures (`@noble/curves`) and SSZ Merkle proofs.

- **Three adoptable layers:** browser-safe pure verifier (`createBeaconLightClient` + JSON wire parsers, zero Node builtins at load time), Node live runner (`LightClientRunner`, `BeaconLightTransport`, `BeaconLightStore` with weak-subjectivity expiry checks, multi-endpoint bootstrap quorum, and bounded multi-period catch-up), and a standalone `npx beacon-light` CLI.
- **Fork-aware through Amsterdam:** automatically switches generalized-index proof layouts across Capella, Deneb, Electra, Fulu, and Gloas/Amsterdam using `Common.beaconLightClient()` metadata shipped for `Mainnet`, `Sepolia`, `Hoodi`, and `Holesky` — rejecting unknown future CL forks loudly via `UnsupportedConsensusForkError`.

---

### Standalone `BinaryPathMPT` & trie performance

`@ethereumjs/mpt` adds an opt-in, standalone **`BinaryPathMPT`** engine (`packages/mpt/src/binaryPath/`, [#4457](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4457), [#4476](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4476)) designed for path-keyed storage and snap/custody sync — featuring a packed binary node codec, deferred single-pass `applyBatch` hashing, `O(depth)` streaming `buildFromSortedStream`, lock-free reverse-diff anchor snapshots (`captureAnchor`/`releaseAnchor`), EIP-1186 + `verifyMerkleRangeProof` boundary proofs, and `prefixNibbles` custody subtrees with bit-for-bit classic root/proof parity.

Classic `MerklePatriciaTrie` also gains synchronous `computeSortedTrieRoot`, batched `verifyMultiProof`, `putSortedLeaves()`, faster direct-walk `findPath()`, and correctness fixes for branch-value deletes ([#4448](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4448)) and zero-element range proofs ([#4469](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4469)).

---

### Re-activated packages: `@ethereumjs/wallet` & `@ethereumjs/e2store`

Both packages return to the synchronized `v10` release line (jumping from `10.0.0` to `10.2.0`, [#4516](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4516)):

- **`@ethereumjs/wallet` *(Under re-activation review)*:** Rewritten directly onto `@noble/ciphers`, `@noble/hashes`, `@scure/base`, and `@scure/bip32` (dropping `ethereum-cryptography`, `js-md5`, and `uuid`) with full public API compatibility and extensive S0 hardening (constant-time V3 MAC checks, cipher allowlist, bounded KDF work factors, defensive key copies, best-effort buffer zeroization). Marked **under re-activation review** until the next minor completes a dedicated S0 security review.
- **`@ethereumjs/e2store` *(Breaking removals from `10.0.0`)*:** Removed archived-client `exportHistory.ts` (`exportEpochAsEra1` / LevelDB readers, dropping `level` and `@ethereumjs/blockchain`), replaced `micro-eth-signer` with pure-TS SSZ returning raw `Uint8Array` payloads from `readBeaconState()`/`readBeaconBlock()`/`readBlocksFromEra()`, enabled CRC32C Snappy checksum verification, and switched ERA1/E2HS block tuple reads to zero-copy views (~9s → ~50ms on a full mainnet ERA1 file, [#4493](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4493)).

---

### Notable mid-size additions, security hardening & caveats

- **RPC simulation & gas helpers (`@ethereumjs/vm`):** `applyStateOverride()`, binary-search `estimateGas()`, and EIP-2930 `createAccessList()` (including `sender` support for unsigned RPC transactions, [#4481](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4481), [#4488](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4488)); blob-tx revalidation guard before `BlockBuilder` commits ([#4405](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4405)).
- **EVM introspection & tracing (`@ethereumjs/evm`):** live `evm.events.on('log')` tracing (`LogEvent`, `LogOrigin`, [#4316](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4316)); `decodeRevertReason()` and static bytecode helpers (`parseEip1167Proxy`, `parseEip7702Delegation`, `hasEip1967ProxySlots`, `extractBytecodeSelectors`, `walkBytecode`, [#4481](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4481)); Noble BLS MSM ([#4409](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4409)).
- **Tx pool admission & block/receipt codecs (`@ethereumjs/tx`, `@ethereumjs/block`, `@ethereumjs/util`):** `validateTxAdmission()`, `getEffectiveChainId()`, `Blob4844Tx.getBlobFeeCost()`; `createGenesisBlockHeader()`, `verifyBlockBundleRoots()`, `peekBlockHeaderRlp()`; `buildLogsBloom()`, `decodeWireReceipt()`, `encodeCanonicalReceiptLeaf()`, strict `parseRpcQuantity()`/`parseRpcData()`, and `readResponseBytesWithLimit()` ([#4481](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4481), [#4487](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4487), [#4488](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4488)).
- **S0/S1 validation hardening:** strict EIP-7702 `yParity` ∈ `{0, 1}` & low-`s` in `eoaCode7702RecoverAuthority()` ([#4467](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4467)); EIP-2 low-`s` bound in `isValidSignature()` ([#4412](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4412)); `toCompactSig()` EIP-155 fix ([#4393](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4393)); EIP-7594 5-item blob wrapper version check ([#4468](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4468)); typed-tx `chainId` leading-zero & access-list RLP checks ([#4433](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4433), [#4445](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4445)); `RLP.encode` rejecting `NaN`/floats and `RLP.decode` rejecting `number`/`bigint` ([#4460](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4460), [#4458](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4458)); `RPCStateManager` cache & EIP-1186 root verification fixes ([#4439](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4439), [#4449](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4449), [#4470](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4470)).
- **Breaking / runtime caveats:**
  - **Node.js ≥ 22** minimum runtime across all packages ([#4388](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4388)) and **`@noble/*` 2.4 / 2.5** runtime crypto updates ([#4385](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4385), [#4516](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4516)).
  - **Unshipped EOF removed** from `common`, `evm`, and `vm` ([#4390](https://github.com/ethereumjs/ethereumjs-monorepo/pull/4390)) — affects only callers referencing experimental EOF EIPs/opcodes.
  - **Packaging hygiene:** cleaned `exports` conditions (removed non-standard `"typescript"` condition) and excluded `dist/*.tsbuildinfo` from published npm tarballs.

---

### Package changelogs

| Package | Highlights | Changelog |
| --- | --- | --- |
| `@ethereumjs/beacon-light` | **New (exp.):** BLS12-381 consensus light client, REST runner, browser-safe entry, CLI | [CHANGELOG](./packages/beacon-light/CHANGELOG.md) |
| `@ethereumjs/binarytree` | Maintenance release, Node 22 & `@noble` 2.4 sync | [CHANGELOG](./packages/binarytree/CHANGELOG.md) |
| `@ethereumjs/block` | Amsterdam payload/header fixes, `createGenesisBlockHeader`, `verifyBlockBundleRoots`, `peekBlockHeaderRlp` | [CHANGELOG](./packages/block/CHANGELOG.md) |
| `@ethereumjs/blockchain` | Head pointer cleanup, chain ID error clarity, Node 22 & `@noble` sync | [CHANGELOG](./packages/blockchain/CHANGELOG.md) |
| `@ethereumjs/common` | Amsterdam activation schedule, `beaconLightClient` metadata, fast caches, sync `StateManagerInterface`, EOF removed | [CHANGELOG](./packages/common/CHANGELOG.md) |
| `@ethereumjs/e2store` | **Re-activated (breaking):** pure-TS SSZ, CRC32C Snappy, zero-copy ERA1/E2HS (~180× faster) | [CHANGELOG](./packages/e2store/CHANGELOG.md) |
| `@ethereumjs/evm` | Opt-in Binary EVM (`binary: true`), `log` tracing, revert/bytecode helpers, EIP-8024 helpers, Noble BLS MSM, EOF removed | [CHANGELOG](./packages/evm/CHANGELOG.md) |
| `@ethereumjs/genesis` | Maintenance release, Node 22 & packaging sync | [CHANGELOG](./packages/genesis/CHANGELOG.md) |
| `@ethereumjs/mpt` | Standalone `BinaryPathMPT` *(exp.)*, `computeSortedTrieRoot`, `verifyMultiProof`, `putSortedLeaves`, faster `findPath`, fixes | [CHANGELOG](./packages/mpt/CHANGELOG.md) |
| `@ethereumjs/rlp` | Reject `NaN`/non-integers in `encode` and `number`/`bigint` in `decode` | [CHANGELOG](./packages/rlp/CHANGELOG.md) |
| `@ethereumjs/statemanager` | `FlatStateManager` binary records & sync hooks, `SimpleStateManager` O(1) checkpoints, BAL undo, RPC/EIP-1186 fixes | [CHANGELOG](./packages/statemanager/CHANGELOG.md) |
| `@ethereumjs/tx` | `validateTxAdmission`, EIP-7594 blob wrapper version check, strict typed-tx validation | [CHANGELOG](./packages/tx/CHANGELOG.md) |
| `@ethereumjs/util` | `BinaryAccount` (104 B), fast 32-byte word math, wire receipt/RPC helpers, EIP-7702/EIP-2/BAL hardening | [CHANGELOG](./packages/util/CHANGELOG.md) |
| `@ethereumjs/vm` | Amsterdam mainnet-scheduled (`tests@v21.0.3`), unconditional BAL-hash check, `binary: true`, RPC `estimateGas`/`createAccessList`/state overrides | [CHANGELOG](./packages/vm/CHANGELOG.md) |
| `@ethereumjs/wallet` | **Re-activated (under review):** direct `@noble`/`@scure` crypto, extensive S0 key & V3 keystore hardening | [CHANGELOG](./packages/wallet/CHANGELOG.md) |
