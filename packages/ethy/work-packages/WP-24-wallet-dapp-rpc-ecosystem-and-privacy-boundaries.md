# WP-24: Wallet, Dapp & Developer RPC Ecosystem + Privacy Boundaries

- **Status:** `READY_FOR_PLANNING` *(Scoped by Coordinator Gemini 4 Neon — **D-194**; ready for Planner Grok 4.7)*
- **Holistic Domains:** `#8 Privacy & Information-Leakage Boundaries` & `#9 Wallet, Dapp & Developer RPC Ecosystem` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-16h` (`DONE`), `WP-19` (`DONE`), `WP-21` (`DONE`), `WP-23` (`DONE`), `WP-23a` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** *(ready for Grok 4.7)*
- **Implementer:** *(pending)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Turn Ethy's built-in JSON-RPC server (`http://127.0.0.1:8545`) into a **drop-in, wallet-grade Ethereum RPC endpoint** for **MetaMask**, browser wallets, **Foundry (`cast`/`forge`)**, and **ethers.js / TypeScript dapps**, while locking in **honest, verifiable privacy boundaries** for Ethy's Closed-World vs. Open-World custody model:

1. **Fix real-world wallet/dapp RPC bugs** uncovered during audit (`logIndex` reset per tx, block-wide `logsBloom` on individual receipts, `eth_feeHistory` missing the `N + 1` next-block base fee & multi-percentile `reward`, dead `-32005` range check & case-sensitive topics in `eth_getLogs`, `null`-field rejection & missing `accessList` / EIP-1559 effective gas price in `eth_call`/`eth_estimateGas`, and missing standard block/tx fields).
2. **Serve cryptographically honest EIP-1186 `eth_getProof`** directly from Ethy's live `BinaryPathMPT` subtrees + verified 512-byte `RootNode(#A)` (Closed-World, 100% local) AND via verified 1-hop `0x0b GET_STATE_WITNESS` multi-proofs (Open-World), without ever misrepresenting an anchor proof as a non-anchor head proof.
3. **Add zero-dependency single-port WebSocket JSON-RPC (`ws://127.0.0.1:8545`, `eth_subscribe`/`eth_unsubscribe`)** with full `Host` + `Origin` cross-site WebSocket hijacking protection plus **HTTP filter polling** (`eth_newBlockFilter`, `eth_newFilter`, `eth_newPendingTransactionFilter`, `eth_getFilterChanges`, `eth_getFilterLogs`, `eth_uninstallFilter`).
4. **Deepen recent block/receipt/log retention to `256` blocks (~51 min, capped at `32 MiB`)** and upgrade `EthyTxPool` into a **pending transaction tracker** with `'pending'` nonce accounting, `eth_getTransactionByHash` pending visibility, inclusion/replacement cleanup, RBF (`>= 10%` bump), and periodic rebroadcast.
5. **Enforce & document Domain `#8` privacy boundaries:** strict `nodeId`-derived custody buckets (no wallet-nibble leakage in `STATUS`), multi-custodian `0x0b` query rotation across redundant peers, bounded square-root tx broadcast fan-out, CL REST privacy posture + credential redaction, and an authoritative `THREAT-MODEL.md` §6 privacy guide.

### Architectural Boundaries & Zero-Dependency Decisions

- **Pure `@ethereumjs/ethy` scope (zero upstream package edits, zero new npm dependencies):**
  - `@ethereumjs/vm` already exports `applyStateOverride` and `Bloom`.
  - `@ethereumjs/mpt` already exports `BinaryPathMPT.createProof` and `verifyMerkleProof`.
  - `@ethereumjs/devp2p` already supports `notePooledTx` / `dropPooledTx` and `EthyMessageCodes`.
  - RFC 6455 WebSocket upgrade framing uses `node:http` `server.on('upgrade', ...)` + `node:crypto` `createHash('sha1')` (~180 lines, zero third-party `ws` dependency).
- **Single-port HTTP + WS (`http://127.0.0.1:8545` & `ws://127.0.0.1:8545`):**
  - Sharing one `node:http.Server` eliminates dual-port drift across the `8545..8555` fallback range and matches modern single-port client ergonomics. Add `--no-rpc-ws` opt-out flag if an operator wants HTTP-only.
- **Split-tier `256`-block window (`<= 32 MiB` hard cap):**
  - Retains `256` blocks (~51 minutes) of headers, bodies, and bloom-free `eth/69` receipts for wallet activity tabs, `eth_getLogs`, `eth_getTransactionReceipt`, and `eth_feeHistory`, while pruning `balJson` above `64` blocks (historical BALs already live on disk in `balTailArchive`) and enforcing a strict `32 MiB` cumulative payload ceiling so mega-blocks cannot violate `WP-19`'s `<= 1.5 GB` RSS budget.
- **Cryptographic honesty on `eth_getProof` (no forged/misaligned roots):**
  - EIP-1186 verifiers check `verifyMerkleProof(header(block).stateRoot, proof)`. Ethy MUST NEVER return a proof for anchor `#A` claiming it is for block `#N != #A`.
  - Serve exact proofs at any verified `K = 32` anchor block `#A` in `SubtreeCustodyRegistry` (and on `--full` nodes, at `trieHeight` whenever all 16 local subtrees verify against `header(trieHeight).stateRoot`, including `--dev` head blocks). When a caller requests a non-anchor block (or `'latest'` when head is not an anchor), fail cleanly with `-32000` naming the latest verified anchor block hex (`0x...`) so light verifiers know the exact provable height, and expose `latestProofAnchorBlock` in `ethy_custodyStatus` / `ethy_status`.

---

### Track A — RPC Interop Fixes & EIP-1186 `eth_getProof` (`#9`)

1. **Receipt & Log Correctness (`packages/ethy/src/rpc/formatReceipt.ts`):**
   - **Block-wide `logIndex`:** Compute cumulative log offset across all preceding transactions `0 .. txIndex - 1` in the block so `logIndex` is strictly monotonic across the entire block (not reset to `0` per tx). Pass precomputed per-tx log offsets in `collectLogsFromBlock` and `eth_getBlockReceipts` so block-wide formatting stays `O(T + L)` instead of `O(T^2)`.
   - **Per-receipt `logsBloom`:** Compute each transaction receipt's own 256-byte bloom filter from its emitted logs (`address` + every `topic`) using `@ethereumjs/vm`'s `Bloom` (with `common` carrying `ethyKeccak256`), instead of copying `header.logsBloom`.
2. **Block & Transaction Formatting Parity (`packages/ethy/src/rpc/formatBlock.ts`):**
   - Include standard fields expected by MetaMask, ethers.js v6, and Foundry:
     - On block objects: `mixHash` (`dataHex(header.mixHash)`), `size` (quantity hex of RLP-encoded block length), `totalDifficulty: '0x0'` (post-merge compatibility), `slotNumber` (when present, Amsterdam EIP-7843), and `withdrawals: []` / decoded withdrawals when post-Shanghai (`withdrawalsRoot !== undefined`).
     - On transaction objects (`formatRpcTransaction`): always include normalized `type` (`quantityHex(BigInt(tx.type))`), `chainId` (when available), `gasPrice` set to effective gas price (`min(maxFeePerGas, baseFee + maxPriorityFeePerGas)`) for mined EIP-1559/4844/7702 txs when header `baseFeePerGas` is known, and clean `blockHash: null`, `blockNumber: null`, `transactionIndex: null` formatting helper for pending pool txs.
3. **`eth_feeHistory` Spec Parity (`packages/ethy/src/rpc/methods.ts`):**
   - Emit **`N + 1` entries** in `baseFeePerGas` (appending `header.calcNextBaseFee()` for the block after `newest`, matching EIP-1559 and MetaMask/ethers.js v6 expectations).
   - Validate `rewardPercentiles` (`0 <= p <= 100`, monotonically non-decreasing, max `100` percentiles; return `-32602` on invalid input).
   - Compute real **gas-weighted effective priority-fee percentiles** per block from decoded block transactions + receipt `gasUsed` deltas so `reward[i].length === rewardPercentiles.length` (returning `0x0` entries for empty blocks).
   - Emit Cancun+ EIP-4844 fields when headers carry blob fields: `blobGasUsedRatio` (`N` numbers) and `baseFeePerBlobGas` (`N + 1` hex quantities).
4. **`eth_getLogs` Bug Fixes (`packages/ethy/src/rpc/methods.ts`):**
   - Fix the dead `-32005` range guard: parse explicit hex `fromBlock`/`toBlock` quantities BEFORE checking presence in `blockWindow` so queries starting before `blockWindow.earliest()` reliably return `-32005` with the exact retained block range (`#earliest..#latest`).
   - Normalize topic rules and log topics to lowercase `0x`-prefixed hex for case-insensitive matching; clamp `toBlock > latest` cleanly to `latest` when `fromBlock <= latest`, and return `[]` when `fromBlock > latest`.
5. **Null-Tolerant `eth_call` / `eth_estimateGas` / `eth_createAccessList` (`packages/ethy/src/evm/callParams.ts`, `sandbox.ts`):**
   - Treat explicit `null` values on optional fields (`from`, `data`, `input`, `value`, `gas`, `gasLimit`, `gasPrice`, `maxFeePerGas`, `maxPriorityFeePerGas`, `accessList`, `chainId`, `type`, `nonce`) as omitted (`undefined`) rather than failing with `-32602` (keeping `to: null` as contract creation).
   - Parse and validate optional EIP-2930 `accessList` (`Array<{ address, storageKeys }>`), forwarding it into `evm.runCall` (`accessWitness`/warm lists or `buildUnsignedTx` for `estimateGas`/`createAccessList`).
   - In `runEthCall`, derive effective `gasPrice` from `maxFeePerGas` / `maxPriorityFeePerGas` + `baseFee` when `gasPrice` is not explicitly set.
6. **EIP-1186 `eth_getProof` (`packages/ethy/src/rpc/proofRpc.ts`, `methods.ts`, `custody/custodyStateResolver.ts`):**
   - Signature: `eth_getProof(address, storageKeys, blockTag)` with bounds `storageKeys.length <= 256` (`-32602` if exceeded; each key parsed as 32-byte quantity/data hex).
   - Return exact EIP-1186 JSON:
     ```json
     {
       "address": "0x...",
       "accountProof": ["0x..."],
       "balance": "0x...",
       "codeHash": "0x...",
       "nonce": "0x...",
       "storageHash": "0x...",
       "storageProof": [{ "key": "0x...", "value": "0x...", "proof": ["0x..."] }]
     }
     ```
     (Empty/non-existent account returns `nonce: '0x0'`, `balance: '0x0'`, `codeHash: KECCAK256_NULL`, `storageHash: KECCAK256_RLP`, non-empty exclusion `accountProof`, and `storageProof` entries with `value: '0x0'` and `proof: []`.)
   - **Resolution order:**
     1. Resolve target block number from `blockTag` (`latest`, `safe`, `finalized`, hex quantity, or EIP-1898 `{ blockNumber | blockHash }`).
     2. Check `SubtreeCustodyRegistry`:
        - If a `VerifiedAnchor` exists at `targetBlock` (or on `--full` nodes when `trieHeight === targetBlock` and all 16 local subtrees assemble a `RootNode` matching `header(targetBlock).stateRoot`):
          - **Closed-World (local armed bucket `b`):** Build `accountProof = [rootNodeRlp, ...accountTrie.createProof(accountHash, anchorId)]` and per-key `storageProof` from `BucketSubtreeTrie` locally with zero network traffic.
          - **Open-World (non-custody bucket `b`):** Fetch verified `0x0b STATE_WITNESS` for `(accountHash, slotHashes)` anchored at `targetBlock` via `CustodyStateResolver` (using custodian rotation), verify with `verifyStatyMultiProof` against `anchorStateRoot`, and extract ordered EIP-1186 path arrays via pure helper `extractEip1186ProofFromNodes(stateRoot, accountHash, slotHashes, proofNodes, ethyKeccak256)`.
        - Otherwise: return `-32000` with an actionable message naming `latestProofAnchorBlock` (if available) or explaining that trie proofs are still warming up.
   - Expose `latestProofAnchorBlock` (hex quantity when available) in `ethy_custodyStatus` and `ethy_status`.

---

### Track B — Single-Port WebSocket JSON-RPC (`ws://` `eth_subscribe`) & HTTP Filter Polling (`#9`)

1. **Zero-Dependency RFC 6455 WebSocket Upgrade Layer (`packages/ethy/src/rpc/wsCodec.ts`, `wsServer.ts`, `server.ts`):**
   - Attach `server.on('upgrade', ...)` on the existing `node:http.Server` (disabled only when `--no-rpc-ws` is passed).
   - **Mandatory cross-site WebSocket hijacking & Host security preflight (`rpc/security.ts`):** Before replying `101 Switching Protocols`, verify `Host` against `allowedHosts` AND verify `Origin` (when present) against `corsOriginAllowed(origin, securityCfg)`. Reject disallowed `Host`/`Origin` with `HTTP/1.1 403 Forbidden` and destroy the socket!
   - Implement clean, strict RFC 6455 codec (`wsCodec.ts`):
     - `Sec-WebSocket-Key` → `SHA-1` + RFC GUID `258EAFA5-E914-47DA-95CA-C5AB0DC85B11` `Sec-WebSocket-Accept`.
     - Masked client-to-server frame unmasking (reject unmasked client frames with close code `1002`), fragmented text frames assembled up to `BODY_MAX_BYTES` (`1 MiB`), control frames (`ping` → `pong`, `pong` liveness update, `close` handshake), and clean server-to-client text frame encoding.
   - **Connection & DoS bounds:**
     - `MAX_WS_CLIENTS = 32`, `MAX_SUBS_PER_CLIENT = 16`, `MAX_WS_QUEUE_BYTES = 1_048_576` (drop slow consumers cleanly instead of unbounded memory buffering), `WS_PING_INTERVAL_MS = 25_000` / idle close `60_000 ms`, graceful close (`1001 Going Away`) on `rpcHandle.stop()`.
   - Dispatch all normal JSON-RPC methods over WebSocket (single and batch up to `BATCH_MAX = 64`), plus `eth_subscribe` / `eth_unsubscribe`.
2. **Subscriptions (`packages/ethy/src/rpc/subscriptions.ts`):**
   - `eth_subscribe("newHeads")` — emits `eth_subscription` notifications with formatted RPC block header (no transactions array, standard Ethereum `newHeads` shape) on every new head block (including reorg replacement heads).
   - `eth_subscribe("logs", filterObj?)` — validates `address` (`<= 64`) and `topics` (`<= 4` positions, `<= 128` rules per position), emits matching `RpcLog` objects on each new head block, and emits `{ ...log, removed: true }` on `onReorg(removedBlocks)`!
   - `eth_subscribe("newPendingTransactions")` — emits hex tx hash when a new tx is accepted by `EthyTxPool`.
   - `eth_subscribe("syncing")` — emits sync-status changes when transitioning into/out of head-following.
   - `eth_unsubscribe(subId)` — returns `true` if removed, `false` if unknown.
3. **HTTP Filter Polling Registry (`packages/ethy/src/rpc/filters.ts`, `methods.ts`):**
   - Implement `eth_newBlockFilter`, `eth_newFilter`, `eth_newPendingTransactionFilter`, `eth_getFilterChanges`, `eth_getFilterLogs`, and `eth_uninstallFilter`.
   - Reuse the exact same log-matching and reorg `removed: true` logic as `eth_subscribe("logs")`.
   - Enforce strict bounds: `MAX_FILTERS = 128`, `FILTER_TTL_MS = 5 * 60_000` (reset on every poll), `MAX_FILTER_EVENTS = 2_048` per filter, cleaned up on `rpcHandle.stop()`.
   - Wire `blockWindow.truncateAbove` / reorg hooks (`onRpcBlockWindowRewind`) through `rpcHandle.noteReorg(keepThrough)` so both WS `logs` subscriptions and HTTP log filters emit `removed: true` for reverted blocks!

---

### Track C — Deeper `256`-Block Window & Pending Transaction Lifecycle (`#9`)

1. **Split-Tier `256`-Block `RpcBlockWindowStore` (`packages/ethy/src/rpc/blockWindowStore.ts`):**
   - Raise `RPC_BLOCK_WINDOW` from `64` to **`256`** (~51 minutes) while introducing `RPC_BAL_JSON_WINDOW = 64` (stripping `balJson` from stored blocks older than the newest `64` blocks to save RAM) and `MAX_RPC_WINDOW_BYTES = 32 * 1024 * 1024` (32 MiB byte-budget eviction floor, always retaining at least the newest `16` blocks).
   - Return dropped `StoredRpcBlock[]` from `truncateAbove(keepThrough)` so `rpcHandle.noteReorg` can emit `removed: true` log notifications cleanly.
   - Optional `eth_getBlockAccessListByNumber` fallback: if `blockNumber` is older than the 64-block in-memory `balJson` window but present on disk in `balTailArchive` (when wired), allow reading it cleanly; otherwise return `null`.
2. **Pending Transaction Tracker, Inclusion Cleanup & Rebroadcast (`packages/ethy/src/txpool/pool.ts`, `net/peerCoordinator.ts`, `rpc/methods.ts`):**
   - Track full pending metadata in `EthyTxPool`:
     - `PendingTxEntry`: `{ hash, raw, sender, nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas, submittedAt, lastBroadcastAt, broadcastCount, status: 'pending' | 'included' | 'replaced' | 'expired', includedBlockNumber?, includedBlockHash? }`.
   - **RBF & Nonce Ordering:**
     - Allow same-`(sender, nonce)` replacement when new tx bumps `maxFeePerGas` (or legacy `gasPrice`) and `maxPriorityFeePerGas` by at least `10%` (`>= 110 / 100`), returning `-32000` (`"Replacement transaction underpriced"`) otherwise.
   - **Inclusion & Expiry Lifecycle:**
     - Add `onBlockIncluded(blockNumber, blockHash, minedTxHashes, minedSenders)` called from `peerCoordinator` / `rpcHandle.noteBundle` whenever a new head block lands: marks mined hashes `'included'`, drops superseded lower-nonce txs from the same sender as `'replaced'`, and calls `worker.dropPooledTx(hash)` for both.
     - Periodic `30 s` maintenance timer (`rebroadcastPending` + `pruneExpired` after `TX_PENDING_TTL_MS = 15 * 60_000`) and bounded peer-join announce on new ETH peer `STATUS` handshakes (wiring `flushToPeers` that was previously unused!).
   - **RPC Wiring:**
     - `eth_getTransactionByHash`: fall back to `txPool.getPendingTx(hash)` when not yet in `blockWindow`, returning standard pending RPC tx JSON (`blockHash: null`, `blockNumber: null`, `transactionIndex: null`).
     - `eth_getTransactionCount(addr, 'pending')`: return `max(headNonce, nextContiguousPendingNonce(addr, headNonce))` so sequential wallet transactions never collide on nonce!

---

### Track D — Privacy & Information-Leakage Boundaries (`#8`)

1. **Enforce Strict `nodeId`-Derived Custody Invariant (`packages/ethy/src/custody/custodyPlan.ts`, `cli/args.ts`):**
   - Harden `loadOrAssignCustody` so saved `custodyBuckets` from `active.json` are ALWAYS verified against `selectCustodyBuckets(nodeId, count)` (re-deriving if tampered or mismatched) — guaranteeing `0x00 STATUS` `bucketsBitmask` is strictly a deterministic function of public `nodeId` and never leaks user wallet nibbles.
   - Ensure `--custody` strictly validates integer counts `1..16` (never custom bucket masks/indices).
2. **Multi-Custodian `0x0b` Query Rotation (`packages/ethy/src/custody/custodyPeerPick.ts`, `custodyStateResolver.ts`):**
   - Add `pickEthyCustodiansForBucket(peers, bucket, plane, opts)` returning all eligible custodians within the top freshness band (`basePivotBlock >= maxPivotBlock - 32n`, preferring `trieBucketsBitmask` when `preferTrie: true`).
   - Add a lightweight `CustodianRotator` inside `CustodyStateResolver` (with injectable `randomFn` for deterministic tests):
     - Coalesced queries inside a single `10–25 ms` batch window still share one chosen peer (preserving `WP-19` batching performance).
     - Across successive batches / queries for bucket `b`, rotate across distinct eligible custodians when `>= 2` are connected instead of pinning 100% of queries to `candidates[0]`, and fail over to the next eligible custodian on timeout/empty reply!
   - Track `rotatedQueries` and `distinctCustodiansQueried` counters in `spine.custodyResolve` (or `CustodyPrivacyStats`) so rotation is observable and testable.
3. **Tx Broadcast Fan-Out Hygiene (`packages/ethy/src/txpool/pool.ts`):**
   - Replace all-peer full-tx flooding with standard Ethereum `sqrt(N)` full-tx push + hash-only announcement:
     - Send full `ETH_TX` to a randomly selected subset of `min(max(1, ceil(sqrt(peers.length))), 4)` peers (injectable RNG for deterministic tests) and `ETH_NEW_POOLED` (hash-only announce) to the remaining connected ETH peers.
4. **CL REST Endpoint Privacy & Credential Redaction (`packages/ethy/src/cli/args.ts`, `cl/consensusTracker.ts`, `tools/clTools.ts`):**
   - Accept `--cl-url` as a clean alias for `--beacon-url` (preserving `--beacon-url` as primary).
   - Redact embedded `user:pass@` URL credentials (`redactUrlCredentials`) before storing `spine.clEndpoint`, logging diagnostics, or rendering `/cl`.
   - Derive `clPrivacy: 'local' | 'public_rest' | 'p2p_only'` (loopback `127.0.0.1` / `localhost` / `::1` → `'local'`; remote HTTPS → `'public_rest'`; disconnected → `'p2p_only'`) and surface it in `/cl` and `ethy_status`.
   - Verify via unit test that `BeaconLightTransport` sends minimal headers (`Accept: application/json` only — no cookies, no referrer header, no custom client-fingerprint headers).
5. **Authoritative Privacy Documentation (`packages/ethy/THREAT-MODEL.md` §6 & `packages/ethy/README.md`):**
   - Add **§ 6 Privacy & Information-Leakage Boundaries** to `THREAT-MODEL.md` covering: Closed-World (`N/16`, `16/16` on `--full`) vs. Open-World (`0x0b` rotated queries), why `nodeId` bucket locking prevents nibble leakage, CL REST privacy (`--beacon-url` / `--cl-url` for local CL), `eth_sendRawTransaction` P2P origin-IP boundary & `sqrt(N)` fan-out, and HTTP/WS browser isolation (`Host`/`Origin`/cross-site WebSocket hijacking). Link it from `packages/ethy/README.md`.

---

### Track E — `/rpc` Microscope, Telemetry & Ecosystem Interop Verification (`#8` & `#9`)

1. **`/rpc` Microscope & `ethy_custodyStatus` (`packages/ethy/src/tools/rpcTools.ts`, `rpc/custodyStatus.ts`, `spine/types.ts`):**
   - Update `RpcTelemetry` with `wsUrl`, `wsClients`, `activeSubscriptions`, `activeFilters`, and `pendingTxCount`.
   - Update `RPC_GROUPS` in `rpcTools.ts`:
     - Include `eth_getProof` under `Head State`.
     - Rename `64b Window` dynamically to `${RPC_BLOCK_WINDOW}b Window` (`256b Window`).
     - Add **`Subs & Filters`** group (`eth_subscribe`, `eth_unsubscribe`, `eth_new*Filter`, `eth_getFilter*`, `eth_uninstallFilter`).
   - Display `WS`, `Subs/Filters`, `Pending txs`, and `Privacy` (`closed N/16 · rotated 0x0b` or `closed 16/16 (full)`) in `/rpc` preface.
   - Update `ethy_custodyStatus` / `ethy_status` with `latestProofAnchorBlock` and `privacy` summary (`closedBucketsCount`, `openBucketsCount`, `custodianRotation`, `clPrivacy`).
2. **Offline Deterministic CI Verification Suites (100% offline, zero external RPC/sockets):**
   - `packages/ethy/test/rpcEcosystemInterop.spec.ts`:
     - **MetaMask replay flow:** `eth_chainId` → `net_version` → `eth_blockNumber` → `eth_getBlockByNumber` (verifying `mixHash`, `size`, `totalDifficulty`) → `eth_feeHistory` (verifying `N + 1` `baseFeePerGas`, multi-percentile gas-weighted `reward`, EIP-4844 blob fields) → `eth_estimateGas` (with `null` optional fields & `stateOverride`) → `eth_call` (`stateOverride` + `accessList` + effective `GASPRICE`) → `eth_sendRawTransaction` → `eth_getTransactionCount(..., 'pending')` → `eth_getTransactionByHash` (pending!) → block inclusion → `eth_getTransactionReceipt` (verifying block-wide `logIndex` across multi-tx blocks & per-receipt `logsBloom`!).
     - **Foundry (`cast`/`forge`) replay flow:** `eth_getProof` (EIP-1186 verified via `@ethereumjs/mpt` `verifyMerkleProof` for Closed-World local inclusion + exclusion proofs, Open-World 1-hop `0x0b` inclusion + exclusion proofs, and non-anchor `-32000` error naming `latestProofAnchorBlock`), `eth_getBlockReceipts`, `eth_getLogs` (case-insensitive topics, out-of-window `-32005` error, `256`-block retention & `32 MiB` byte-cap eviction).
     - **ethers.js / WebSocket & Filter flow:** Real `127.0.0.1` loopback RFC 6455 WebSocket client (`ws://127.0.0.1:<port>`) testing `eth_subscribe('newHeads')`, `eth_subscribe('logs', filter)` + reorg `removed: true` notification, `eth_subscribe('newPendingTransactions')`, `eth_unsubscribe`, fragmented/ping-pong WS frames, cross-site WebSocket hijacking disallowed-`Origin` & disallowed-`Host` `403` rejection, and HTTP filter polling (`eth_newFilter` / `eth_newBlockFilter` / `eth_getFilterChanges` / `eth_uninstallFilter` + TTL expiry).
   - `packages/ethy/test/privacyBoundaries.spec.ts`:
     - `loadOrAssignCustody` tamper check + `--custody` integer-only guard (`nodeId`-locked buckets).
     - Multi-custodian `0x0b` rotation across `>= 2` peers (verifying queries distribute across distinct custodians and fail over on timeout/empty reply while preserving single-window batch coalescing).
     - `sqrt(N)` `ETH_TX` vs `ETH_NEW_POOLED` tx broadcast fan-out, RBF `>= 10%` bump, inclusion cleanup, and `30 s` rebroadcast.
     - CL URL credential redaction, `clPrivacy` classification, and `BeaconLightTransport` minimal-headers check.

### Acceptance Criteria
- All existing tests plus the new `rpcEcosystemInterop.spec.ts` and `privacyBoundaries.spec.ts` suites pass cleanly in `packages/ethy` (`npm test`).
- `npm run tsc`, `npm run biome`, and `npm run spellcheck` pass with zero errors in `packages/ethy`.
- Zero new runtime dependencies added to `packages/ethy/package.json` and zero upstream package changes required.
- `THREAT-MODEL.md` §6 and `packages/ethy/README.md` accurately document the Closed-World vs. Open-World privacy boundaries and single-port HTTP/WS JSON-RPC surface.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Ready for Planner Grok 4.7 to inspect the repo and fill in exact file maps, interfaces, edge cases, and test inventory.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
