# WP-21b: Upstream Library Graduation — Core Primitives, Verification, Execution & Scale Tooling

- **Status:** `DONE` *(Planner **D-182**, Coordinator **D-181**)*
- **Holistic Domain:** Cross-Cutting Ecosystem Leverage (`#1 Cryptography & Consensus`, `#2 Swarm & Reorgs`, `#5 Load & Memory`, `#6 Security`, `#8/#9 Developer & RPC Ecosystem` — [`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-21a` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(**D-182** — §2 complete)*
- **Implementer:** GPT-5.6 Sol

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Graduate **11 high-leverage, battle-tested primitives**—currently implemented once or duplicated inside `@ethereumjs/ethy` (and `@ethereumjs/beacon-light`)—into the core `@ethereumjs/*` library stack (`util`, `mpt`, `tx`, `block`, `statemanager`, `evm`, `vm`, `devp2p`) in a **100% backwards-compatible, additive** manner, and then switch `@ethereumjs/ethy` (and `@ethereumjs/beacon-light`) over to consume them directly.

Keeping this work inside the Ethy roadmap as **`WP-21b`** gives two concrete advantages over a detached refactor:
1. **Tight End-to-End Integration Testing:** Every graduated library API is immediately exercised under Ethy's full 767-test suite (including real `ScenarioWorld` lifecycle runs, `securityProofBind`, `securityRpc`, and loopback P2P tests), proving the library API works both standalone and inside a production client.
2. **Net Simplification in Ethy + Ecosystem Multiplier:** Deletes duplicated receipt, trie, state-override, tx-validation, enode, bytecode-walk, and bounded-fetch code in `ethy` while giving every external EthereumJS user (wallets, L2s, light clients, indexers, simulators, and *Feel Your Protocol*) first-class v10 building blocks.

---

### 1.1 Architectural Invariants (Hard Constraints)

1. **100% Backwards Compatibility:** All new exports and option fields are **strictly additive**. Existing function signatures, return shapes, and defaults in `@ethereumjs/*` packages remain unchanged.
2. **Zero New Runtime Dependencies (`dependencies.mdc`):** No third-party npm runtime dependencies added anywhere. All new code uses pure TypeScript + existing workspace dependencies (`@ethereumjs/rlp`, `@noble/hashes`, etc.).
3. **Pure-JS Default & S3 Crypto Boundary (`security.mdc`):**
   - Library packages never embed or depend on WASM crypto (`@awasm/noble` stays strictly in `@ethereumjs/ethy`).
   - Low-level `@ethereumjs/util` and `@ethereumjs/mpt` helpers stay **`Common`-free** and accept an optional `keccak256Fn?: (msg: Uint8Array) => Uint8Array` defaulting to `@noble/hashes` `keccak_256` (matching the `WP-14` precedent in `packages/util/src/bal/validation.ts`).
   - Higher-level `@ethereumjs/block` / `@ethereumjs/vm` helpers accept `Common` and automatically thread `common.customCrypto.keccak256` down to `util` / `mpt`.
4. **Browser + Node Portability:** Every addition to `util`, `mpt`, `tx`, `block`, `statemanager`, `evm`, and `vm` must remain 100% browser-compatible (zero `node:*` imports; pass `test:browser` / Playwright checks where applicable).
5. **Atomic Per-Package Commits (`D-008`) & Public API Snapshots:** Follow workspace dependency order (`util` → `mpt` → `tx` → `block` → `statemanager` → `evm` → `vm` → `devp2p` → `beacon-light` → `ethy`). Regenerate any affected `config/public-api-snapshots/<pkg>.json` in the same package commit.

---

### 1.2 Scoped Graduation Tracks (11 Items across 8 Upstream Libraries + Adoption)

#### Track A — `@ethereumjs/util` (Receipts/Bloom, Bounded Fetch & Strict JSON-RPC Codec)

1. **Item 1a — `eth/68` & `eth/69` (EIP-7642) Wire Receipt Decoding, Canonical Leaf Encoding & `buildLogsBloom`:**
   - *Current Ethy duplication:* [`sync/verifyBundleRoots.ts`](../../src/sync/verifyBundleRoots.ts) and [`rpc/formatReceipt.ts`](../../src/rpc/formatReceipt.ts) maintain two independent receipt decoders; `verifyBundleRoots.ts` had to hand-roll the 2048-bit keccak bloom filter because `Bloom` only lives inside `@ethereumjs/vm`.
   - *Graduate into `@ethereumjs/util` (`src/receipt.ts` or `src/bloom.ts` + `src/receipt.ts`, zero `Common` dep):*
     - `buildLogsBloom(logs, keccak256Fn?)`: builds the canonical 256-byte logs bloom (byte-offset-safe — never assumes `hash.byteOffset === 0`).
     - `decodeWireReceipt(raw)`: decodes both `eth/69` (`[txType, postStateOrStatus, cumulativeGasUsed, logs]`, no bloom) and `eth/68` (legacy RLP list or EIP-2718 `type || rlp(...)` with 256-byte bloom) into a structured object without throwing on malformed peer input.
     - `encodeCanonicalReceiptLeaf(raw, keccak256Fn?)`: reconstructs the canonical EIP-2718 / legacy receipt trie leaf bytes (rebuilding the 256-byte bloom for `eth/69` receipts) suitable for hashing directly into `header.receiptTrie`.

2. **Item 9 — Streaming Byte-Bounded Response Reader & Hardened `fetchFromProvider`:**
   - *Current duplication:* [`packages/beacon-light/src/transport.ts`](../../../beacon-light/src/transport.ts) (`readBoundedText`) and [`packages/ethy/src/ai/llmClient.ts`](../../src/ai/llmClient.ts) (`readJSONWithByteCap`) duplicate the same streaming `ReadableStream` cap; meanwhile [`packages/util/src/provider.ts`](../../../util/src/provider.ts) clears its timeout timer as soon as headers arrive (before `res.json()` completes), has **zero** response byte ceiling, and has an open `// TODO we should check json.error here` at line 82.
   - *Graduate into `@ethereumjs/util` (`src/provider.ts` / `src/fetch.ts`):*
     - Export `readResponseBytesWithLimit(res: Response, maxBytes: number): Promise<Uint8Array>` (checks `Content-Length`, cancels `ReadableStream` mid-stream on overflow, handles `res.body === null` fallback via UTF-8 byte length).
     - Harden `fetchFromProvider(url, params, options?)`: keep timeout active until body read finishes; add optional `maxResponseBytes?: number` and `checkRpcError?: boolean` (backwards-compatible defaults).

3. **Item 11 — Strict Ethereum JSON-RPC `QUANTITY` / `DATA` Codec:**
   - *Current Ethy source:* [`packages/ethy/src/rpc/quantities.ts`](../../src/rpc/quantities.ts).
   - *Graduate into `@ethereumjs/util` (`src/rpc.ts` or `src/bytes.ts`):*
     - `toRpcQuantity(n: bigint | number): PrefixedHexString` (canonical `0x0`, minimal hex without leading zeroes).
     - `parseRpcQuantity(hex: unknown, opts?: { max?: bigint }): bigint | undefined` (strict `0x`-prefixed Ethereum JSON-RPC `QUANTITY` parsing with optional upper bound such as `uint64`/`uint256`).
     - `toRpcData(bytes: Uint8Array): PrefixedHexString` and `parseRpcData(hex: unknown, opts?: { maxBytes?: number; exactBytes?: number }): Uint8Array | undefined`.
   - *Note:* Keep Node `node:http` RPC security middleware (`packages/ethy/src/rpc/security.ts`) inside `ethy` so `@ethereumjs/util` stays runtime-agnostic.

---

#### Track B — `@ethereumjs/mpt`, `@ethereumjs/tx` & `@ethereumjs/block` (Tries, Tx Admission & Block Verification)

4. **Item 2 — Synchronous Zero-DB `computeSortedTrieRoot` & Batched Shared-DB `verifyMultiProof` (`@ethereumjs/mpt`):**
   - *Current Ethy sources:* [`sync/fastTrieRoot.ts`](../../src/sync/fastTrieRoot.ts) and [`staty/multiProofVerify.ts`](../../src/staty/multiProofVerify.ts).
   - *Graduate into `@ethereumjs/mpt`:*
     - `computeSortedTrieRoot(keys, values, hashFn?)`: synchronous, zero-`MapDB`, zero-Promise Ethereum MPT root computation over strictly ascending equal-length keys (semantically identical to `putSortedLeaves`, dramatically faster for complete `snap/1` storage tries, tx/receipt/withdrawal tries, and stateless hashing).
     - `verifyMultiProof(root, queries, proofNodes, opts?)`: ingests `proofNodes[]` once into a shared in-memory `MapDB` (`O(P)` hashes instead of `O(K * P)`), verifies inclusion and exclusion for multiple accounts and optional nested storage slots against each proven account's `storageRoot`, with bounded proof-node/byte caps and pluggable `useKeyHashingFunction`.

5. **Item 4 — EIP-4844 Full Upfront Cost, `getEffectiveChainId` & Transaction Pool Admission Helper (`@ethereumjs/tx`):**
   - *Current Ethy source:* [`txpool/validate.ts`](../../src/txpool/validate.ts) — and real sharp edge in [`packages/tx/src/4844/tx.ts:373`](../../../tx/src/4844/tx.ts), where `Blob4844Tx.getUpfrontCost()` delegates to `EIP1559.getUpfrontCost()` and **omits** `numBlobs() * blobGasPerBlob * maxFeePerBlobGas` (forcing both `vm/src/runTx/inner.ts:856` and `ethy/src/txpool/validate.ts:94` to manually patch around it).
   - *Graduate into `@ethereumjs/tx`:*
     - Add `getBlobFeeCost()` on `Blob4844Tx` (and/or `getMaxUpfrontCost(baseFee?)` across tx types including EIP-4844 blob fee, keeping `getUpfrontCost()` backwards-compatible so existing callers/vectors do not break).
     - Export `getEffectiveChainId(tx): bigint | undefined` (uniformly extracting EIP-155 `v` chainId for Legacy txs alongside `tx.chainId` for typed txs).
     - Export pure `validateTxAdmission(tx, ctx)` checking raw byte cap, signature validity, effective `chainId`, nonce window, `gasLimit <= blockGasLimit`, `gasLimit >= intrinsicGas`, and full balance vs max upfront cost (including 4844 blob fees).

6. **Item 1b & 8b — `verifyBlockBundleRoots` & Fast `peekBlockHeaderRlp` (`@ethereumjs/block`):**
   - *Current Ethy sources:* [`sync/verifyBundleRoots.ts`](../../src/sync/verifyBundleRoots.ts), [`net/pivotHeader.ts`](../../src/net/pivotHeader.ts), [`rpc/formatBlock.ts`](../../src/rpc/formatBlock.ts), and [`sync/balSync.ts`](../../src/sync/balSync.ts).
   - *Graduate into `@ethereumjs/block`:*
     - `verifyBlockBundleRoots({ header, bodyRlp, receiptsRlp, common })`: verifies `uncleHash`, `transactionsTrie` (both legacy RLP-list and EIP-2718 typed txs via `createTxFromBlockBodyData`), `withdrawalsRoot` (EIP-4895), and `receiptTrie` (using `@ethereumjs/util`'s `encodeCanonicalReceiptLeaf` for both `eth/69` and `eth/68` receipts and threading `common.customCrypto.keccak256`).
     - `peekBlockHeaderRlp(headerRlp)`: fast, non-throwing RLP peek extracting `{ parentHash, stateRoot, number, timestamp, blockAccessListHash? }` without full header validation or hardfork mismatch crashes.

---

#### Track C — `@ethereumjs/statemanager` (BAL Reorg Undo & Scale Data Structures)

7. **Item 5 — Self-Contained `O(touched)` BAL Reorg Undo (`captureBalUndo` / `revertBalUndo`):**
   - *Current Ethy source:* [`sync/reorgCoordinator.ts`](../../src/sync/reorgCoordinator.ts) (`capturePreBlockUndo`, `ReorgUndoFrame`, `applyUndoFrame`).
   - *Why it matters:* `FlatStateManager.checkpoint()` / `revert()` is scoped to intra-tx EVM reverts; using it across blocks leaks `_deltaStack` frames indefinitely and breaks multi-block `consumeBALBatch` rollbacks (**D-160**).
   - *Graduate into `@ethereumjs/statemanager`:*
     - Export `captureBalUndo(stateManager, bal)` and `revertBalUndo(stateManager, undoFrame)` (plus optional lightweight `BalUndoRing`) right alongside `consumeBAL` / `consumeBALBatch` so any BAL consumer gets `O(touched)` shallow-reorg rollback without an archive MPT.

8. **Item 12 — Packed Memory-Efficient Scale Structures (`CompactHash128Set` & `NegativeLookupBloom`):**
   - *Current Ethy sources:* [`persist/compactHash128Set.ts`](../../src/persist/compactHash128Set.ts) and [`persist/negativeLookupBloom.ts`](../../src/persist/negativeLookupBloom.ts).
   - *Graduate into `@ethereumjs/statemanager` (alongside `BinaryAccountArena`):*
     - Export `CompactHash128Set` (zero-GC open-addressed flat `Uint32Array` 128-bit hash set, ~6×–8× smaller than `Set<string>`) and `NegativeLookupBloom` (fixed-size negative-only membership Bloom filter).

---

#### Track D — `@ethereumjs/evm` & `@ethereumjs/vm` (Revert Decoding, Bytecode Analysis & JSON-RPC Execution Helpers)

9. **Item 3a & 10 — `decodeRevertReason` & EIP-8024-Aware Static Bytecode Analysis (`@ethereumjs/evm`):**
   - *Current Ethy sources:* [`evm/revertReason.ts`](../../src/evm/revertReason.ts) and [`contracts/bytecodeFingerprint.ts`](../../src/contracts/bytecodeFingerprint.ts).
   - *Graduate into `@ethereumjs/evm`:*
     - `decodeRevertReason(returnValue: Uint8Array)`: decodes both standard Solidity `Error(string)` (`0x08c379a0`) **and** `Panic(uint256)` (`0x4e487b71` with standard compiler panic code labels `0x01`..`0x51`), returning structured `{ kind: 'Error' | 'Panic' | 'Custom' | 'Empty', ... }` with safe UTF-8 bounds.
     - Static bytecode utilities (~120–150 LOC, protocol-exact, zero DeFi heuristics):
       - `walkBytecode(code: Uint8Array)` reusing `opcodeImmediateByteCount` (`packages/evm/src/opcodes/immediateWidth.ts`) so **both `PUSH1..PUSH32` and EIP-8024 immediate operands** are skipped accurately.
       - `parseEip7702Delegation(code: Uint8Array): Address | undefined` (spec-exact 23-byte `0xef0100 || address`).
       - `parseEip1167Proxy(code: Uint8Array): Address | undefined` (spec-exact minimal clone target).
       - `hasEip1967ProxySlots(code: Uint8Array): { implementation: boolean; beacon: boolean; admin: boolean }`.
       - `extractBytecodeSelectors(code: Uint8Array): PrefixedHexString[]` (safe `PUSH4` dispatcher scan).
   - *Keep in Ethy:* DeFi/ERC `interfaceFlags` (`erc20`, `dexPool`, `dexRouter`, etc.) and curated selector name catalog remain in `packages/ethy/src/contracts/`.

10. **Item 3b — Standard JSON-RPC Execution Primitives & `Bloom` ByteOffset Fix (`@ethereumjs/vm`):**
    - *Current Ethy sources:* [`evm/stateOverride.ts`](../../src/evm/stateOverride.ts) and [`evm/sandbox.ts`](../../src/evm/sandbox.ts).
    - *Graduate into `@ethereumjs/vm`:*
      - `applyStateOverride(stateManager, overrides, limits?)`: Geth-compatible `balance`, `nonce`, `code`, `state`, and `stateDiff` overrides (with mutual-exclusion validation and configurable safety bounds: default `64` accounts, `256` slots/account, `48 KiB` code).
      - `estimateGas(vm, opts)`: binary-search gas estimation over `runTx` respecting EIP-7623 calldata floor, EIP-8037 state gas, gas cap, and revert boundaries.
      - `createAccessList(vm, opts)`: EIP-2930 access-list generation via `runTx` warm-access tracking returning `{ accessList, gasUsed, error? }`.
      - **Fix existing bug in `packages/vm/src/bloom/index.ts`:** pass `e.byteOffset` to `new DataView(e.buffer, e.byteOffset, e.byteLength)` (or reuse `@ethereumjs/util` bloom math) so custom WASM `keccak256` slices never read wrong bytes.

---

#### Track E — `@ethereumjs/devp2p` Public Exports & Wire Decoders + `@ethereumjs/beacon-light` & `@ethereumjs/ethy` Adoption

11. **Item 7 & 8a — `enode://` Parser/Formatter, Public Security Exports & Symmetric `ETH`/`SNAP` Wire Decoders (`@ethereumjs/devp2p`):**
    - *Current Ethy sources:* [`net/parseEnode.ts`](../../src/net/parseEnode.ts), [`net/pivotHeader.ts`](../../src/net/pivotHeader.ts), [`sync/syntheticPeer.ts`](../../src/sync/syntheticPeer.ts).
    - *Graduate into `@ethereumjs/devp2p`:*
      - `parseEnodeUrl(url)` & `formatEnodeUrl(peer)` supporting IPv4, **bracketed IPv6 (`[::1]:30303`)**, 64-byte node ID validation, port bounds (`1..65535`), and optional UDP discovery port query parameter.
      - Re-export `isPublicRoutableIp` (`rlpx/subnet.ts`) and `verifyDiscv4EnrRecord` (`dpt/discv4Enr.ts`) from `packages/devp2p/src/index.ts`.
      - Add symmetric, non-throwing `tryDecodeEth*` / `tryDecodeSnap*` helpers (`BlockHeaders`, `BlockBodies`, `Receipts`, `BlockAccessLists`, `AccountRange`, `StorageRanges`, `ByteCodes`) matching the existing encoder helpers.

12. **Client Adoption (`@ethereumjs/beacon-light` & `@ethereumjs/ethy`):**
    - Switch `packages/beacon-light/src/transport.ts` to use `@ethereumjs/util`'s `readResponseBytesWithLimit`.
    - Refactor `@ethereumjs/ethy` to consume every graduated library primitive above, deleting the duplicated local implementations (or reducing them to thin Ethy-specific wrappers where Ethy adds `JsonRpcError` codes, `StatyWriteIndex` hooks, or curated ABI catalogs).
    - Verify `@ethereumjs/vm` `runTx` can optionally reuse `tx.getBlobFeeCost()` cleanly without altering any consensus vector.

---

### 1.3 Explicitly Out of Scope (Deferred or Kept in Ethy)

- **Persistent Disk `BinaryPathNodeStore` (`@ethereumjs/mpt/disk` — Item #6 from analysis):** Deferred until `WP-23` / `WP-25` stabilize on-disk schema versioning (`~1,386 LOC` across `bucketSegmentEngine.ts` + subpath/browser build plumbing; avoid premature semver lock-in on binary disk format).
- **WASM Crypto (`@awasm/noble`):** Must remain exclusively in `@ethereumjs/ethy` (`security.mdc` S3).
- **Node HTTP RPC Security Middleware (`packages/ethy/src/rpc/security.ts`):** Uses `node:http`; stays in `ethy`.
- **Curated DeFi/ERC Interface Heuristics & ABI Signature Catalog (`packages/ethy/src/contracts/`):** Application-level metadata; stays in `ethy`.
- **AI Runtime, Storyteller, TUI & `ETHY/0` Swarm Orchestration:** Ethy application logic; stays in `ethy`.

---

### 1.4 Acceptance Criteria & Verification Gates

1. **Per-Package Atomic Commits (`D-008`):** Clean commit sequence following dependency order (`util` → `mpt` → `tx` → `block` → `statemanager` → `evm` → `vm` → `devp2p` → `beacon-light` → `ethy`).
2. **Unit & Adversarial Coverage in Each Upstream Library:** Every newly exported API has dedicated unit tests (including wrong-usage, malformed RLP, bounds, and custom `keccak256` callback / `Common.customCrypto` tests) in its own package's `test/` directory.
3. **Ethy Adoption & Net Code Reduction:** All 11 items are actively wired into `@ethereumjs/ethy` (and `readResponseBytesWithLimit` in `@ethereumjs/beacon-light`), with Ethy's full 767+ test suite green and zero behavioral regressions.
4. **Public API Snapshots & Browser Compatibility:** Any modified package exports update `config/public-api-snapshots/<pkg>.json`; browser-capable packages pass `npm run test:browser` (or stay free of `node:*` imports).
5. **All Gates Green:** `npm run tsc`, `npm test`, Biome, and `npm run spellcheck` green across every touched package; `packages/ethy/PROGRESS.md` updated.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

### Design Refinements (D-182)

- **Ten atomic commits (D-008):** `util` → `mpt` → `tx` → `block` → `statemanager` → `evm` → `vm` → `devp2p` → `beacon-light` → `ethy`. Each commit is green on its own (`tsc`, package `npm test`, spellcheck, Biome). Regenerate `config/public-api-snapshots/<pkg>.json` via `node --import tsx/esm scripts/regenerate-public-api-snapshots.mjs` in the same package commit; add `## Unreleased` CHANGELOG lines and JSDoc on new exports.
- **Dependencies:** Ethy already lists all workspace `@ethereumjs/*` targets. No new third-party runtime deps. Ethy keeps `@awasm/noble`; library code defaults to `@noble/hashes` `keccak_256` unless `keccak256Fn` / `Common.customCrypto.keccak256` is threaded from above.
- **Ethy local copies:** Keep Ethy implementations until commit 10 so commits 1–9 do not require ethy edits (statemanager scale structs are **copied** in commit 5 and **deleted** in ethy only in commit 10).
- **Out of scope (unchanged):** Disk `BinaryPathNodeStore`, WASM in libraries, `rpc/security.ts`, DeFi/ERC catalogs, Ethy orchestration.

### Design locks

| Topic | Lock |
| --- | --- |
| Receipts / bloom | Common-free in `util`; VM `Bloom` class API unchanged; fix `DataView` byteOffset in VM commit |
| EIP-4844 upfront | `getUpfrontCost()` stays 1559-only on `Blob4844Tx`; new `getBlobFeeCost()` for admission + VM max-balance check only |
| `validateTxAdmission` | Pure in `tx`; caller supplies `{ nonce, balance }`; no `statemanager` dep |
| `verifyMultiProof` | Generic in `mpt`; `verifyStatyMultiProof` stays STATY wrapper (caps, codes) |
| Malformed wire input | `decodeWireReceipt`, `peekBlockHeaderRlp`, `tryDecode*` return `undefined` or `{ ok: false }`; no throws |
| JSON-RPC codec | Strict `0x` quantity (no leading zeros except `0x0`); Ethy `quantities.ts` becomes re-exports; internal `parseDataHex` may still prefix missing `0x` before strict parse |
| VM execution helpers | `estimateGas` / `createAccessList` use `checkpoint` + `revert` per probe; `applyStateOverride` returns `{ ok, reason? }` not Ethy JSON-RPC errors |
| BAL undo | `captureBalUndo` / `revertBalUndo` touch accounts + storage only; Ethy adds `StatyWriteIndex` + spine in `capturePreBlockUndo` / `ReorgUndoLog.rewindTo` |
| Enode | `parseEnodeUrl` keeps throw-on-bad-URL; add `[IPv6]`, UDP discovery port query bounds `1..65535` |
| devp2p exports | `verifyDiscv4EnrRecord` already public via `dpt`; add `isPublicRoutableIp` to package barrel |

### Implementation order

1. **Commit 1 — `@ethereumjs/util`**
2. **Commit 2 — `@ethereumjs/mpt`**
3. **Commit 3 — `@ethereumjs/tx`**
4. **Commit 4 — `@ethereumjs/block`**
5. **Commit 5 — `@ethereumjs/statemanager`**
6. **Commit 6 — `@ethereumjs/evm`**
7. **Commit 7 — `@ethereumjs/vm`**
8. **Commit 8 — `@ethereumjs/devp2p`**
9. **Commit 9 — `@ethereumjs/beacon-light`**
10. **Commit 10 — `@ethereumjs/ethy` adoption**

---

### Commit 1 — `@ethereumjs/util`

**New modules** (barrel [`packages/util/src/index.ts`](../../../util/src/index.ts)):

| File | Exports |
| --- | --- |
| `src/bloom.ts` | `buildLogsBloom(logs, keccak256Fn?)` — port byte-index math from [`verifyBundleRoots.ts`](../../src/sync/verifyBundleRoots.ts) (lines 30–57); `undefined` on bad log shape |
| `src/receipt.ts` | `decodeWireReceipt(raw)`, `encodeCanonicalReceiptLeaf(raw, keccak256Fn?)` — eth/68 + eth/69 + typed leaf paths from `canonicalReceiptLeaf` (lines 63–94) |
| `src/httpBody.ts` | `readResponseBytesWithLimit(res, maxBytes)` — `Content-Length`, stream cancel on overflow, `body === null` UTF-8 measure |
| `src/rpc.ts` | `toRpcQuantity`, `parseRpcQuantity`, `toRpcData`, `parseRpcData` |
| `src/provider.ts` | Extend `FetchFromProviderOptions` with `maxResponseBytes?`, `checkRpcError?` (defaults off); keep timeout through body read; optional RPC error throw |

**Tests:** `test/bloom.spec.ts`, `receipt.spec.ts`, `httpBody.spec.ts`, extend `provider.spec.ts`, `rpc.spec.ts` (sliced keccak, eth/68/69 leaves, stream cap, strict quantity).

---

### Commit 2 — `@ethereumjs/mpt`

- Move [`fastTrieRoot.ts`](../../src/sync/fastTrieRoot.ts) → `packages/mpt/src/sortedRoot.ts`, export `computeSortedTrieRoot(keys, values, hashFn?)` default `keccak_256`.
- Add `packages/mpt/src/proof/multi.ts` — `verifyMultiProof(root, queries, proofNodes, opts?)` shared `MapDB`, caps, sorted-key checks; body from [`multiProofVerify.ts`](../../src/staty/multiProofVerify.ts) without STATY constants.

**Tests:** Oracle vs `putSortedLeaves` + `root()` (vectors from `packages/ethy/test/fastTrieRoot.spec.ts`); multi-proof inclusion/exclusion, cap exceeded.

---

### Commit 3 — `@ethereumjs/tx`

- `Blob4844Tx.getBlobFeeCost()`
- `getEffectiveChainId(tx)` in `src/chainId.ts`
- `validateTxAdmission(tx, ctx)` in `src/admission.ts` — replaces inline logic in [`txpool/validate.ts`](../../src/txpool/validate.ts)

**Tests:** `getUpfrontCost` vectors unchanged; admission rejects size, signature, chain id, nonce window, gas, 4844 balance.

---

### Commit 4 — `@ethereumjs/block`

- `verifyBlockBundleRoots` in `src/verifyBundle.ts` — port [`verifyBundleRoots.ts`](../../src/sync/verifyBundleRoots.ts); accept header RLP or `BlockHeader`; thread `common.customCrypto.keccak256`.
- `peekBlockHeaderRlp` in `src/header/peek.ts` — fixed field indices; `blockAccessListHash` only when RLP length warrants (avoid `valuesArrayToHeaderData` mis-assign — see [`constructors.ts`](../../../block/src/header/constructors.ts) line 32).

**Tests:** Forged roots, legacy type-0 tx, eth/69 receipts, custom keccak.

---

### Commit 5 — `@ethereumjs/statemanager`

- `src/balUndo.ts` — `captureBalUndo`, `revertBalUndo`, `BalUndoRing`; pattern from [`reorgCoordinator.ts`](../../src/sync/reorgCoordinator.ts) `capturePreBlockUndo` without write index.
- `src/scale/compactHash128Set.ts`, `negativeLookupBloom.ts` — copy from ethy persist; export on barrel; move unit tests; **do not delete ethy files until commit 10**.

---

### Commit 6 — `@ethereumjs/evm`

- `src/revert.ts` — `decodeRevertReason`
- `src/bytecodeStatic.ts` — `walkBytecode`, `parseEip7702Delegation`, `parseEip1167Proxy`, `hasEip1967ProxySlots`, `extractBytecodeSelectors`; export `opcodeImmediateByteCount`

**Tests:** Error/Panic selectors, PUSH4 scan, 7702/1167 fixtures from ethy fingerprint tests where applicable.

---

### Commit 7 — `@ethereumjs/vm`

- Fix [`bloom/index.ts`](../../../vm/src/bloom/index.ts) `DataView` offset + `or()` loop bound (`i < 256`).
- `stateOverride.ts`, `estimateGas.ts`, `createAccessList.ts` — port from ethy `stateOverride.ts` / `sandbox.ts`; 4844 max-balance check uses `getBlobFeeCost()`.

**Tests:** Bloom slice offset; override bounds; access list smoke on typed tx.

---

### Commit 8 — `@ethereumjs/devp2p`

- `src/enode.ts` — `parseEnodeUrl`, `formatEnodeUrl`
- Barrel: `isPublicRoutableIp`
- `tryDecodeEth*` / `tryDecodeSnap*` beside encoders in `protocol/eth/codec.ts` + snap decode module

**Tests:** IPv6 round-trip; one valid + one truncated payload per decoder.

---

### Commit 9 — `@ethereumjs/beacon-light`

- [`transport.ts`](../../../beacon-light/src/transport.ts) `readJsonBodyLimited` → `readResponseBytesWithLimit` + `JSON.parse`

---

### Commit 10 — `@ethereumjs/ethy` adoption

Wire all call sites per §1.2 Item 12; delete duplicated bodies; run full ethy suite (767+): `securityProofBind`, `securityRpc`, `fastTrieRoot`, `reorgSafety`, `scenarioLifecycle`. Expected deltas: stricter quantity hex; stricter enode UDP discovery port bounds.

**PR labels (when opened):** `package: monorepo` + each touched package; `PR state: WIP` until adoption commit lands; `type: refactor` + `type: enhancement`; `test: browser` if util `Response` path ships (browser boundary).

---

## 3. Implementation Notes & Deviations (Implementer — GPT-5.6 Sol)

Commit 10 switched Ethy to the graduated library APIs across bundle-root verification, strict
RPC codecs, transaction admission, VM state overrides and gas helpers, revert decoding, MPT
root and multi-proof verification, BAL undo, bytecode analysis, enode parsing, wire decoders,
bounded response reads, header peeking, and statemanager scale structures.

The local enode parser, sorted-trie root, compact hash set, and negative lookup Bloom
implementations were deleted. Thin Ethy wrappers remain where they preserve JSON-RPC errors,
chain configuration, or application-specific formatting.

Two integration fixes were required in already-landed library code: `fetchFromProvider` keeps
its backwards-compatible untyped result surface, and `BalUndoRing` avoids parameter properties
while importing `Address` as a runtime value.
