# WP-24: Wallet, Dapp & Developer RPC Ecosystem + Privacy Boundaries

- **Status:** `DONE` *(Implemented by Composer 2.5; Coordinator review-hardened by Gemini 4 Neon — **D-196**; planned by Grok 4.7 — **D-195**; scoped — **D-194**)*
- **Holistic Domains:** `#8 Privacy & Information-Leakage Boundaries` & `#9 Wallet, Dapp & Developer RPC Ecosystem` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-16h` (`DONE`), `WP-19` (`DONE`), `WP-21` (`DONE`), `WP-23` (`DONE`), `WP-23a` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7
- **Implementer:** Composer 2.5 (Tracks A–E) + Gemini 4 Neon (Coordinator review hardening & PR #4488 alignment)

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

### Design Refinements (D-195)

Inspected `packages/ethy/src/{rpc,evm,txpool,custody,cl,tools,cli,net,spine,dev}` plus `@ethereumjs/mpt` `BinaryPathMPT.createProof` / `verifyMerkleProof`, `@ethereumjs/vm` `Bloom`, `@ethereumjs/block` `calcNextBaseFee` / `calcNextBlobGasPrice` / `slotNumber`, and `@ethereumjs/beacon-light` `BeaconLightTransport` (already sends only `Accept: application/json`). One `packages/ethy` commit. Zero upstream edits. Zero new dependencies.

1. **Proofs are canonical MPT RLP.** `encodeBinaryNodeToRlp` already emits standard 16-way branch / extension / leaf nodes. `accountProof` is `[rootNodeRlp, ...subtreeProof]` so `verifyMerkleProof(accountHash, proof, { root: anchorStateRoot, useKeyHashing: false, useKeyHashingFunction: ethyKeccak256 })` passes. Storage proofs are storage-trie-only. Every returned proof is self-checked with `verifyMerkleProof` before the RPC result is sent. A failed self-check is `-32000`, never a bag of witness nodes.
2. **Anchor height is the proof height.** `verifyAnchor` stays on the `K = 32` grid. A non-grid block is provable only when all 16 local subtrees are present, `lastAppliedBlock() === target`, and `keccak(encodeRootBranch(slots))` equals that block's state root (the `--full` / `--dev` head case). An anchor proof is never labeled with another block number. Anchors still inside `SubtreeCustodyRegistry` (up to 16) stay provable after they leave the 256-block RPC window.
3. **`eth_subscribe` is WebSocket-only.** HTTP returns `-32601` (`Subscription method is only available over WebSocket`). Filter methods work on HTTP and WebSocket. A missing `Origin` is allowed (Foundry, ethers from Node). A present `Origin` must pass `corsOriginAllowed` (default CORS off rejects every origin). `Host` uses the existing allowlist.
4. **Pending nonce does not rewrite admission.** `validateTxAdmission` keeps the on-chain nonce and its window of 15. `eth_getTransactionCount(addr, 'pending')` is a separate contiguous cursor on top of that. `takePendingRaw()` still drains, so `--dev` does not reseal the same transactions.
5. **Syncing subscriptions hook `setPhase`.** One optional `spine.onPhaseChange` fired only when the phase string changes. No poll timer.
6. **Beacon header test stays in Ethy.** `transport.ts` already sets `headers: { Accept: 'application/json' }`. Do not edit `@ethereumjs/beacon-light`.

### Design locks

| Lock | Value |
| --- | --- |
| Commit | One `@ethereumjs/ethy` commit. No upstream touch-queue row |
| `RPC_BLOCK_WINDOW` | `256` |
| `RPC_BAL_JSON_WINDOW` | `64` (strip `balJson` on older rows) |
| `MAX_RPC_WINDOW_BYTES` | `32 * 1024 * 1024`. Always keep the newest `16` blocks, even if one block is larger than the cap |
| `storageKeys` cap | `256` (`-32602`) |
| WS bounds | `32` clients, `16` subs each, `1 MiB` outbound queue, `1 MiB` message, ping `25_000` ms, idle close `60_000` ms, batch `64` |
| Filters | `128` filters, TTL `5 * 60_000` ms reset on poll, `2_048` queued events |
| RBF | `new * 100n >= old * 110n` on both fee fields. Else `-32000` `"Replacement transaction underpriced"` |
| Tx fan-out | `min(max(1, ceil(sqrt(N))), 4)` full `ETH_TX`; everyone else hash-only `ETH_NEW_POOLED`. Never both to the same peer |
| Pending TTL | `15 * 60_000` ms. Maintenance every `30_000` ms. Timers must not pin the process open. Cleared on stop |
| Custody heal | Tampered `active.json` buckets are replaced by `selectCustodyBuckets`. Do not throw |
| `0x0b` rotation | One peer per `10–25` ms batch. Next batch advances. One fail-over on timeout or empty reply |

### Implementation order

All inside `packages/ethy`. Later steps may import earlier files. Do not start the two large specs until the production seams they call exist.

1. Track A — receipt, block, fee history, logs, call params, `eth_getProof`.
2. Track C — 256-block window, then the pool lifecycle (window eviction changes `noteBundle` return data that Track B consumes).
3. Track B — codec, upgrade, subscriptions, filters, reorg `removed: true`.
4. Track D — custody heal, custodian rotation, fan-out, CL redaction.
5. Track E — `/rpc`, status fields, `rpcEcosystemInterop.spec.ts`, `privacyBoundaries.spec.ts`, `THREAT-MODEL.md` §6, README link.
6. Touch `test/rpc.spec.ts` only where a new assertion is cheap or an old one breaks. Do not weaken it.

### Track A — RPC fixes and EIP-1186 `eth_getProof`

#### Receipts — [`src/rpc/formatReceipt.ts`](../src/rpc/formatReceipt.ts)

Add `logIndexBase = 0` to `formatRpcReceipt`. The per-tx loop starts at `logIndexBase` and still increments by one. `logsBloom` becomes the receipt bloom, not `header.logsBloom`.

```ts
export function receiptLogCount(receipt: unknown): number
export function logIndexBases(decodedReceipts: unknown[]): number[]
```

`logIndexBases` walks the decoded list once and returns `bases[i]` = sum of log counts in `0 .. i-1`. Skip malformed rows (count `0`) the same way `formatRpcReceipt` skips them.

`collectLogsFromBlock` decodes `receiptsEth69Rlp` once, computes bases, and passes `logIndexBase: bases[idx]`.

Bloom: construct that block's `Common` with `customCrypto: { keccak256: ethyKeccak256 }` (`customCrypto` is readonly; do not assign it after `new`). Then `new Bloom(undefined, common)`. `bloom.add(addressBytes)` and `bloom.add(topicBytes)` for every topic (raw bytes, not the `0x` string). `logsBloom` is `dataHex` of the bloom's 256-byte buffer.

`eth_getBlockReceipts` in [`methods.ts`](../src/rpc/methods.ts) already decodes once. Pass `logIndexBases(decodedReceipts)[i]` into `formatRpcReceipt`. Do not call `formatRpcReceipt` in a way that re-walks `0 .. i` for every transaction.

#### Blocks and transactions — [`src/rpc/formatBlock.ts`](../src/rpc/formatBlock.ts)

`formatRpcBlock` adds:

| Field | Rule |
| --- | --- |
| `mixHash` | `dataHex(header.mixHash)` |
| `totalDifficulty` | `'0x0'` |
| `size` | Byte length of the re-encoded block. `RLP.encode([RLP.decode(headerRlp), ...body])`. Missing body uses `[[], []]`. If `withdrawalsRoot !== undefined` and the body has no third list, append `[]` |
| `slotNumber` | `quantityHex(header.slotNumber)` only when `header.slotNumber !== undefined` |
| `withdrawals` | `[]` when `withdrawalsRoot !== undefined`. When `body[2]` is a non-empty list, map each item with the withdrawal shape `{ index, validatorIndex, address, amount }` via existing `@ethereumjs/block` helpers if they accept the raw list item; otherwise `[]` is not acceptable for a non-empty list — decode the four fields from the RLP list directly |

`formatRpcTransaction(tx, blockHashHex, blockNumber, txIndex, baseFee?)`:

- Force `type` to `quantityHex(BigInt(tx.type))` (overwrite `toJSON()`).
- When `tx.chainId` is defined, set `chainId` to `quantityHex(tx.chainId)`.
- When `baseFee` is passed and the tx has `maxFeePerGas`, set `gasPrice` to `min(maxFeePerGas, baseFee + (maxPriorityFeePerGas ?? 0n))`. Legacy `gasPrice` stays the tx field.

New helper, same file:

```ts
export function formatPendingRpcTransaction(
  tx: ReturnType<typeof createTxFromBlockBodyData>,
  baseFee?: bigint,
): Record<string, unknown>
```

Same fee and `type` / `chainId` rules, with `blockHash: null`, `blockNumber: null`, `transactionIndex: null`.

Mined call sites in `methods.ts` pass `header.baseFeePerGas` from `decodeRpcHeader`.

#### `eth_feeHistory` — [`src/rpc/methods.ts`](../src/rpc/methods.ts)

Keep the `blockCount` check (`1 .. 1024`).

`rewardPercentiles` (`params[2]`):

- Omitted or `[]`: omit `reward` (current shape).
- Otherwise require an array of at most `100` numbers, each `0 <= p <= 100`, non-decreasing. Anything else, including strings that are not finite numbers: `-32602` `"Invalid reward percentiles"`.

For each block `oldest .. newest` that is actually stored, push one `gasUsedRatio` and one `baseFeePerGas` as today. Then append **one** extra `baseFeePerGas`: `header(newest).calcNextBaseFee()`. If `calcNextBaseFee` throws (pre-1559), append `0x0`. Do not append an extra `gasUsedRatio` or `reward` row. `oldestBlock` stays the first included block.

`reward[i]` has one entry per percentile:

- Effective tip: EIP-1559/4844/7702 `min(maxPriorityFeePerGas, maxFeePerGas - baseFee)` floored at `0`. Legacy `gasPrice - baseFee` floored at `0`.
- Gas weight: receipt cumulative-gas delta (same subtraction `formatRpcReceipt` uses). A tx with `gasUsed === 0` does not move the cursor.
- Sort that block's txs by tip ascending. Walk cumulative gas. Percentile `p` selects the first tx where `cumulativeGas * 100n >= gasUsed * p` (use integer math; `p` may be fractional — convert with `Math.round(p * 1_000_000)` and scale). Empty block or `gasUsed === 0`: every percentile is `0x0`.

Blob fields, only when `header(newest).excessBlobGas !== undefined`:

- `blobGasUsedRatio`: `N` numbers, `Number(blobGasUsed) / blobGasLimit` from `header` (the header's own target/limit helper if present, else `0` when `blobGasUsed` is missing).
- `baseFeePerBlobGas`: `N + 1` quantities. Per stored block `quantityHex(header.getBlobGasPrice())` (the existing `eth_blobBaseFee` fallback applies). The extra entry is `quantityHex(header(newest).calcNextBlobGasPrice(childCommon))` with a `Common` set to the next block's number and timestamp guess `header.timestamp + 12n`. On throw, repeat the last price.

Blocks missing from the window are skipped, matching today. The `N + 1` base fee is still appended from `newest` when at least one block was included. If none were included, keep the empty result and do not invent a base fee.

#### `eth_getLogs` — [`src/rpc/methods.ts`](../src/rpc/methods.ts)

`resolveWindowTag` returns `{ missing: true }` for a quantity that is not stored, so the current `< earliest` check never sees those queries. That is the dead `-32005`.

Add `parseExplicitBlockQuantity(tag): bigint | undefined` next to `resolveWindowTag`. It returns a bigint only for `0x` quantities that are not 32-byte hashes (`length === 66` stays a hash). Tags `latest`, `earliest`, `pending`, `safe`, `finalized`, and objects are not explicit quantities.

In `eth_getLogs`, before `resolveWindowTag`:

- No `blockHash`: if `fromBlock` is an explicit quantity and `earliest` is defined and `from < earliest`, return `-32005` with `#${earliest}..#${latest}` and the live `RPC_BLOCK_WINDOW` in the message (do not hardcode `64`).
- If `fromBlock` is an explicit quantity and `latest` is defined and `from > latest`, return `[]`.
- If `toBlock` is an explicit quantity and `to > latest` and `from <= latest`, clamp `to` to `latest` before resolving.
- `from > to` after clamp returns `[]`.

Topic match: lowercase both the rule and `log.topics[i]` (`0x` + hex). `null` rule still matches any topic. Address matching is already case-insensitive.

#### Calls — [`src/evm/callParams.ts`](../src/evm/callParams.ts), [`src/evm/sandbox.ts`](../src/evm/sandbox.ts)

`parseRpcTxObject`: for `from`, `data`, `input`, `value`, `gas`, `gasLimit`, `gasPrice`, `maxFeePerGas`, `maxPriorityFeePerGas`, `accessList`, `chainId`, `type`, `nonce`, a JSON `null` is treated as omitted. `to: null` stays contract creation. A non-string `from` that is not `null` is still `-32602`.

Extend `ParsedRpcCall` with optional `accessList?: Array<{ address: Address; storageKeys: Uint8Array[] }>`. Parse `Array<{ address: string; storageKeys: string[] }>`. Bad address, bad key, or a non-array is `-32602`. Cap at `256` entries and `256` keys per entry (`-32602`). `chainId`, `type`, and `nonce` are accepted and ignored for the call (they must not `-32602` when null or well-formed). A non-null malformed `nonce` is `-32602`.

`runEthCall` gas price when `gasPrice` is omitted:

- `maxFeePerGas` set: `min(maxFeePerGas, baseFee + (maxPriorityFeePerGas ?? 0n))`.
- Otherwise: `baseFee` (today).

`runCall` has no `accessList` argument (`EVMRunCallOpts`). After `createEVM`, warm the journal:

- `evm.journal.addAlwaysWarmAddress(addressString)`
- `evm.journal.addAlwaysWarmSlot(addressString, slotHex)` for each key

`buildUnsignedTx` copies `accessList` onto the unsigned tx data so `estimateGas` and `createAccessList` see the warm list. Empty access list is omitted, not `[]`, if the tx factory rejects an empty list — confirm with a unit call; if the factory accepts `[]`, pass `[]`.

#### `eth_getProof` — new [`src/rpc/proofRpc.ts`](../src/rpc/proofRpc.ts)

```ts
export const MAX_PROOF_STORAGE_KEYS = 256

export type AccountProofJson = {
  address: string
  accountProof: string[]
  balance: string
  codeHash: string
  nonce: string
  storageHash: string
  storageProof: Array<{ key: string; value: string; proof: string[] }>
}

export async function extractEip1186ProofFromNodes(
  stateRoot: Uint8Array,
  accountHash: Uint8Array,
  slotHashes: readonly Uint8Array[],
  proofNodes: readonly Uint8Array[],
  keccak256: (data: Uint8Array) => Uint8Array,
): Promise<
  | { accountRlp: Uint8Array | null; accountProof: Uint8Array[]; storageProof: Array<{ key: Uint8Array; value: Uint8Array; proof: Uint8Array[] }> }
  | undefined
>
```

`extractEip1186ProofFromNodes` puts every node into one `MapDB` keyed by `keccak256(node)`, builds a `MerklePatriciaTrie` at `stateRoot` with `useKeyHashing: false`, and uses `createMerkleProof` for the account. Storage proofs use a second trie on the **same** db rooted at the account `storageRoot`. `storageRoot === KECCAK256_RLP` or a missing account yields `proof: []` and `value` empty. Return `undefined` if `createMerkleProof` throws.

`buildClosedWorldProof(...)` (same file):

- Bucket `b = accountHash[0] >> 4`.
- Local only when the registry trie for `b` exists and that bucket's anchor slot matches `verifiedAnchor.slots[b]` (armed).
- `accountProofNodes = [anchor.rootNodeRlp, ...await trie.accountTrie().createProof(accountHash, anchorId)]`.
- Account value from `accountTrie().get`. Empty value → empty account fields (`nonce`/`balance` `0x0`, `codeHash` `KECCAK256_NULL`, `storageHash` `KECCAK256_RLP`) and storage proofs with `value: '0x0'`, `proof: []`.
- Otherwise open `openExistingStorageTrie` and `createProof(slotHash, anchorId)` per key. Missing storage trie with a non-empty storage root is `-32000` (do not invent `proof: []`).
- `anchorId` is `anchor.anchorBlock.toString()`. For the non-grid full-node head, pass `undefined` so `createProof` reads the live trie, and require `lastAppliedBlock() === target`.

Self-check both paths with `verifyMerkleProof` before returning JSON. Hex-encode with `bytesToHex`.

Registry addition on [`subtreeCustodyRegistry.ts`](../src/custody/subtreeCustodyRegistry.ts):

```ts
latestVerifiedAnchor(): VerifiedAnchor | undefined
proofRootAt(blockNumber: bigint, stateRoot: Uint8Array): { rootNodeRlp: Uint8Array; anchorId?: string } | undefined
```

`latestVerifiedAnchor` is the max `anchorBlock` in `_verified` (use `latestVerifiedAnchorAtOrAbove(0n)` if that already does this). `proofRootAt` returns the grid `verifiedAnchor` when `stateRoot` matches. Else, only when `_tries.size === 16`, `lastAppliedBlock() === blockNumber`, and `verifyRootBranch(currentSlots, stateRoot, ethyKeccak256)`, return `{ rootNodeRlp }` without an anchor id. Do not call `verifyAnchor` off-grid.

Resolver addition on [`custodyStateResolver.ts`](../src/custody/custodyStateResolver.ts):

```ts
fetchWitnessAtAnchor(
  anchorBlock: bigint,
  anchorStateRoot: Uint8Array,
  queries: ReadonlyArray<{ accountHash: Uint8Array; slotHashes: Uint8Array[] }>,
): Promise<StatyMultiProofGroup | undefined>
```

Send `GET_STATE_WITNESS` with `minAnchor = anchorBlock` (not `balEarliestBlock()`). Accept a group only when `group.anchorBlock === anchorBlock` and `equalsBytes(group.anchorRoot, anchorStateRoot)` and `verifyStatyMultiProof` returns `ok`. Any other anchor is a failed reply (fail over once). This method does not fold the witness into head state.

`methods.ts` case `eth_getProof`:

1. `params`: address string, storage-key array, block tag. More than `256` keys → `-32602`. Each key parses with `parseData32Hex` (pad quantities to 32 bytes). Bad key → `-32602`.
2. Resolve the tag with the same vocabulary as `resolveWindowTag` (`latest`, `pending`, `safe`, `finalized`, hex quantity, EIP-1898 object) to a block number. Unknown hash → `-32602`. This path does **not** use `flatStateError` ("only serves state at head").
3. Read `header.stateRoot` from the RPC window when the block is stored. If it is not stored, use `spine.headStateRoot` only when the number equals the local verified head. Otherwise `-32000` naming `latestProofAnchorBlock` when `spine.latestProofAnchorBlock` is set, else `"Trie proofs are still warming up"`.
4. `proofRootAt(target, stateRoot)`. Missing → the same `-32000` message, including the hex quantity of `latestProofAnchorBlock` when known (`Latest provable anchor is 0x…`).
5. Closed-world bucket → `buildClosedWorldProof`. Else `fetchWitnessAtAnchor` + `extractEip1186ProofFromNodes`. No resolver wired → `-32000` warming-up text.
6. Map bytes to the EIP-1186 JSON in §1. Account address is the checksum from `createAddressFromString` input, lowercased `0x` + 40 hex is acceptable if that is what `eth_getBalance` already returns — match `eth_getBalance` (it uses `createAddressFromString(...).toString()`).

Wire `stateProof` on `RpcHandlerContext` as an optional object `{ registry, resolver?, fullCustody }`. Absent → warming-up `-32000`. [`server.ts`](../src/rpc/server.ts) accepts it on `StartJsonRpcOpts` and `JsonRpcHandle.setStateProof`. [`cli/main.ts`](../src/cli/main.ts) calls `setStateProof` from `startPeerCoordinator` once `subtreeRegistry` exists (the registry is constructed inside the coordinator — return it on `PeerCoordinatorHandle` if it is not already exposed).

Publish `spine.latestProofAnchorBlock` (hex quantity string) wherever `verifyAnchor` succeeds in [`peerCoordinator.ts`](../src/net/peerCoordinator.ts), and clear it when a reorg drops that anchor (`rewindTo`). [`custodyStatus.ts`](../src/rpc/custodyStatus.ts) adds `latestProofAnchorBlock: spine.latestProofAnchorBlock ?? null`.

### Track B — WebSocket and HTTP filters

#### Security — [`src/rpc/security.ts`](../src/rpc/security.ts)

Export the existing `hostAllowed(hostHeader, cfg)` (it is currently file-private). Do not duplicate the allowlist.

#### Codec — new [`src/rpc/wsCodec.ts`](../src/rpc/wsCodec.ts)

Pure functions, no sockets:

- `WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'`
- `secWebSocketAccept(key: string): string` — `sha1(key + GUID)` base64 via `node:crypto`.
- `encodeServerTextFrame(payload: Uint8Array): Uint8Array` — FIN + opcode `0x1`, unmasked, 16-bit or 64-bit length when needed.
- `encodeServerCloseFrame(code: number): Uint8Array`, `encodeServerPongFrame(payload: Uint8Array)`.
- `encodeClientTextFrame(payload: Uint8Array, maskKey: Uint8Array): Uint8Array` — test helper only. Production never sends masked frames.
- `pushWsBytes(state, chunk): WsEvent[]` — incremental parser. Events: `text`, `ping`, `pong`, `close`, `protocolError`.

Client frames must be masked. An unmasked client data frame emits `protocolError` with close code `1002`. Control frames are processed even between fragments. Text fragments accumulate until FIN, then one `text` event. Cap the accumulator at `BODY_MAX_BYTES` (`1009`). Refuse non-zero RSV bits (`1002`). Opcode `0x2` binary is `1003` (close). UTF-8 check the finished text; invalid UTF-8 is `1007`.

#### Server — new [`src/rpc/wsServer.ts`](../src/rpc/wsServer.ts)

`attachWebSocketRpc(httpServer, opts)` registers `server.on('upgrade')`. `opts.enabled === false` destroys the socket (no `101`). `--no-rpc-ws` sets that flag. Default is on whenever JSON-RPC is on.

Before `101`:

1. Path must be `/`. Anything else: destroy.
2. `hostAllowed` fails → write `HTTP/1.1 403 Forbidden` and destroy.
3. `Origin` present and `!corsOriginAllowed` → `403` and destroy.
4. `Upgrade: websocket` and `Connection` contains `Upgrade` (case-insensitive). Missing `Sec-WebSocket-Key` → `400` and destroy.
5. At `MAX_WS_CLIENTS` (32): `503` and destroy.

Write the `101` with `Sec-WebSocket-Accept` and no body. Then the codec.

Per socket: `MAX_SUBS_PER_CLIENT = 16`, outbound queue `MAX_WS_QUEUE_BYTES = 1_048_576` (drop the socket with close `1008` instead of growing the queue), ping every `25_000` ms, close `1001` if no inbound data or pong for `60_000` ms. `stop()` closes every socket with `1001` and clears timers. Timers must not pin the process open.

Inbound text is one JSON-RPC object or a batch (`BATCH_MAX = 64`, same error shape as HTTP). Dispatch through the shared handler. `eth_subscribe` / `eth_unsubscribe` are handled here, not by pretending HTTP can push.

#### Subscriptions — new [`src/rpc/subscriptions.ts`](../src/rpc/subscriptions.ts)

```ts
export type RpcSubscriptionHub = {
  subscribe(clientId: string, name: string, filter: unknown): { id: string } | { error: JsonRpcError }
  unsubscribe(clientId: string, id: string): boolean
  closeClient(clientId: string): void
  onNewHead(stored: StoredRpcBlock): void
  onReorg(removed: readonly StoredRpcBlock[]): void
  onPendingTx(hash: string): void
  onPhase(phase: string): void
  activeCount(): number
}
```

Subscription id: `0x` + 16 random bytes hex (`node:crypto` `randomBytes`). Inject `randomBytes` in tests.

| Name | Emits |
| --- | --- |
| `newHeads` | `formatRpcBlock(stored, ..., false)` with `transactions` and `uncles` removed. On reorg, emit the replacement head only (the new canonical head arrives as a later `onNewHead`) |
| `logs` | Same address (`<= 64`) and topic (`<= 4` positions, `<= 128` rules) checks as `eth_getLogs`. Match logs from `onNewHead`. `onReorg` emits each removed log with `removed: true` |
| `newPendingTransactions` | The `0x` tx hash string |
| `syncing` | Geth shape: `false` when `phase === 'HEAD_FOLLOWING'`, otherwise `{ startingBlock, currentBlock, highestBlock }` quantity hex from `localVerifiedBlock` / `bestPeerHead` (missing values are `0x0`). Emit only when the JSON result changes |

Unknown subscription name → `-32602`. `eth_unsubscribe` returns `true` or `false` (unknown id is `false`, not an error). Notification envelope: `{ jsonrpc: '2.0', method: 'eth_subscription', params: { subscription, result } }` with no `id`.

`setPhase` in [`createSpine.ts`](../src/spine/createSpine.ts) calls `spine.onPhaseChange?.(phase)` when `phase !== previous`. Add optional `onPhaseChange?: (phase: EthyPhase) => void` on `EthySpine`. The RPC handle sets it in `start` and clears it in `stop`.

#### Filters — new [`src/rpc/filters.ts`](../src/rpc/filters.ts)

```ts
export type RpcFilterHub = {
  newBlockFilter(): string
  newPendingTransactionFilter(): string
  newLogFilter(filter: unknown): { id: string } | { error: JsonRpcError }
  getChanges(id: string): { result: unknown } | { error: JsonRpcError }
  getLogs(id: string, storedLogs: () => RpcLog[]): { result: unknown } | { error: JsonRpcError }
  uninstall(id: string): boolean
  onNewHead(stored: StoredRpcBlock): void
  onReorg(removed: readonly StoredRpcBlock[]): void
  onPendingTx(hash: string): void
  stop(): void
  activeCount(): number
}
```

Ids are quantity hex (`0x1`, `0x2`, …). Unknown id on `eth_getFilterChanges` / `eth_getFilterLogs` / `eth_uninstallFilter` is `-32000` `"filter not found"`. `eth_uninstallFilter` of an unknown id returns `false`.

- Block filter changes: block-hash `0x` strings.
- Pending filter changes: tx-hash strings.
- Log filter changes: matching logs, plus `removed: true` from `onReorg`.
- `eth_getFilterLogs` returns the current window matches (not the drained queue). Reuse `collectLogsFromBlock` over `blockWindow` inside the method, not a second matcher.
- `getChanges` drains and resets `FILTER_TTL_MS`. A filter that is not polled within `5` minutes is deleted. Sweep on each poll and on `onNewHead`. Also run a `60_000` ms sweep so an idle process still expires filters. That timer must not pin the process open.
- Cap `MAX_FILTERS = 128` (`-32000` `"Too many filters"`) and `MAX_FILTER_EVENTS = 2_048` (drop the oldest queued event, do not drop the filter).
- `stop()` clears the map and the sweep timer.

`dispatchRpcMethod` grows an optional `ctx.filters`. When it is missing, filter methods return `-32000` `"Filters unavailable"`. Production always sets it.

HTTP `eth_subscribe` / `eth_unsubscribe`: `-32601` with the WebSocket message above.

#### Reorg — [`src/rpc/blockWindowStore.ts`](../src/rpc/blockWindowStore.ts), [`src/rpc/server.ts`](../src/rpc/server.ts), [`src/cli/main.ts`](../src/cli/main.ts)

`truncateAbove(keepThrough)` returns `StoredRpcBlock[]` (the dropped rows, ascending). Copy what the hubs need before deleting maps.

`JsonRpcHandle` gains `noteReorg(keepThrough: bigint)`. It calls `truncateAbove`, then `subscriptions.onReorg` and `filters.onReorg`. [`main.ts`](../src/cli/main.ts) `onRpcBlockWindowRewind` calls `noteReorg` instead of `truncateAbove` directly.

`noteBundle` notifies `onNewHead` and `onPending` inclusion (Track C) after the row is stored.

### Track C — 256-block window and pending transactions

#### Window — [`src/rpc/blockWindowStore.ts`](../src/rpc/blockWindowStore.ts)

```ts
export const RPC_BLOCK_WINDOW = 256
export const RPC_BAL_JSON_WINDOW = 64
export const RPC_WINDOW_FLOOR_BLOCKS = 16
export const MAX_RPC_WINDOW_BYTES = 32 * 1024 * 1024
```

`StoredRpcBlock` gains `payloadBytes: number` = `headerRlp.length + bodyRlp.length + receiptsEth69Rlp.length + balJsonBytes`. Compute `balJsonBytes` once at insert with `JSON.stringify(balJson).length` (one block per slot; do not recompute on read). `0` when `balJson` is absent.

After insert:

1. While `byNumber.size > RPC_BLOCK_WINDOW`, drop the smallest number.
2. Let `latest` be the max number. For every row with `blockNumber <= latest - RPC_BAL_JSON_WINDOW`, set `balJson = undefined`, subtract the old `balJsonBytes`, set `balJsonBytes = 0`.
3. While `sum(payloadBytes) > MAX_RPC_WINDOW_BYTES` and `byNumber.size > RPC_WINDOW_FLOOR_BLOCKS`, drop the smallest number.

`dropBlockNumber` stays the single remover. `truncateAbove` returns the removed rows.

`eth_getBlockAccessListByNumber`: if `balJson` is gone, call optional `ctx.readHistoricalBalJson?(blockNumber)`. Wire it in `main.ts` to `readBalTailBundle(pivotRoot, n)` plus the existing BAL JSON decoder already used when a bundle is noted (`@ethereumjs/util` decode that `noteBundle` stores). If the pivot dir is unknown or the decode throws, return `null`. Do not read the archive on the hash method unless the number is known from the window row (hash lookup that still has the row can use the same hook with `stored.blockNumber`). A hash miss stays `null`.

The economy manager's 64-block lens is unchanged. Only the RPC window grows.

#### Pool — [`src/txpool/pool.ts`](../src/txpool/pool.ts)

```ts
export type PendingTxStatus = 'pending' | 'included' | 'replaced' | 'expired'

export type PendingTxEntry = {
  hash: string
  raw: Uint8Array
  sender: string
  nonce: bigint
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
  submittedAt: number
  lastBroadcastAt: number
  broadcastCount: number
  status: PendingTxStatus
  includedBlockNumber?: bigint
  includedBlockHash?: string
}

export type EthyTxPool = {
  submitRawTransactionHex: ...
  takePendingRaw: () => Uint8Array[]
  flushToPeers: (peerIds: string[], sendEth: ...) => void
  getPendingTx: (hash: string) => PendingTxEntry | undefined
  pendingTransactionCount: (sender: string, headNonce: bigint) => bigint
  onBlockIncluded: (blockNumber: bigint, blockHash: string, minedTxHashes: readonly string[]) => void
  runMaintenance: (nowMs: number) => void
  stop: () => void
  pendingCount: () => number
}
```

`createEthyTxPool` options gain `now?: () => number`, `random?: () => number`, `maintenanceMs?: number` (default `30_000`), `pendingTtlMs?: number` (default `15 * 60_000`). Tests pass `maintenanceMs: 0` to skip the timer and call `runMaintenance`. The production interval must not pin the process open, and `stop()` clears it. [`createEthyNode.ts`](../src/core/createEthyNode.ts) `stop` calls `txPool.stop()`.

Fee fields on the entry: EIP-1559 `maxFeePerGas` and `maxPriorityFeePerGas`. Legacy `gasPrice` is stored in **both** fields so one comparison covers both. Blob txs use `maxFeePerGas` / `maxPriorityFeePerGas` the same way (blob fee is not part of RBF).

Same `(sender, nonce)`:

- Identical hash: return the existing hash, do not rebroadcast.
- `newFee * 100n >= oldFee * 110n` for **both** fee fields: status of the old entry becomes `replaced`, `dropPooledTx(oldHash)`, insert the new one, `notePooledTx`, broadcast.
- Otherwise `-32000` with message exactly `Replacement transaction underpriced`. The old tx stays.

`POOL_CAP` stays `256` pending rows. Evict the oldest `pending` row (not an already `included` row — included rows are not retained; see below).

`onBlockIncluded`: for each mined hash still `pending`, `dropPooledTx`, delete the row (do not keep `included` rows in the map — the RPC window serves the receipt). Also delete other `pending` rows from the same sender with `nonce < minedNonce` of a mined tx from that sender (`replaced` + `dropPooledTx`). `noteBundle` in the RPC server is the single caller: decode the stored txs' hashes (already on `StoredRpcBlock.txHashes`) and call `onBlockIncluded`. Pass the pool in via `StartJsonRpcOpts.onBlockIncluded` so the server does not import the pool type's send path.

`takePendingRaw`: unchanged contract for `--dev` — return current `pending` raw bytes in pool order and **remove** them (so `sealOnce` cannot reseal). `dropPooledTx` each. [`devBlockProducer.ts`](../src/dev/devBlockProducer.ts) already drops a tx that `addTransaction` rejects; those stay out. After a successful seal, `commitBlock` leads to `noteBundle` → `onBlockIncluded`, which is a no-op for hashes already removed.

`pendingTransactionCount(sender, headNonce)`: walk pending nonces for that sender starting at `headNonce` while `nonce === cursor` exists. Return the first missing cursor. Ignore `replaced` / `expired`. This is `max(headNonce, nextContiguous)` because the walk starts at `headNonce` and only moves forward.

`eth_getTransactionCount`: when `params[1] === 'pending'` and `ctx.pendingTransactionCount` is set, use it. Other tags stay on `resolveStateTag` (today's head nonce). When the callback is absent, `'pending'` keeps today's head nonce so old unit tests stay valid. Production wires it.

`eth_getTransactionByHash`: window hit stays first. Else `ctx.getPendingTx`. Format with `formatPendingRpcTransaction`. Unknown → `null`.

`runMaintenance(now)`:

- `pending` and `now - submittedAt >= ttl` → `expired`, `dropPooledTx`, delete.
- Remaining `pending`: call the same broadcast helper (rebroadcast). Bump `broadcastCount` and `lastBroadcastAt`.

`broadcast` / `flushToPeers` share `selectFullRecipients(peerIds, random)`:

```ts
export function fullTxRecipientCount(peerCount: number): number {
  if (peerCount <= 0) return 0
  return Math.min(Math.max(1, Math.ceil(Math.sqrt(peerCount))), 4)
}
```

Partial Fisher-Yates with the injected `random` (default `Math.random`). Selected peers get `ETH_TX` only. The rest get `ETH_NEW_POOLED` only.

`flushToPeers(peerIds, sendEth)` announces the current pending set to **those** peer ids, using the same split against `peerIds` (a one-peer join usually gets the full tx because `sqrt(1) = 1`). Do not also send to peers outside `peerIds`.

Wire the join in [`peerCoordinator.ts`](../src/net/peerCoordinator.ts): when telemetry first shows `hasHead === true` for a peer id, `txPool.flushToPeers([id], sendEth)`. Forget the id when the peer disappears. Do not flush on every `150` ms tick.

`submitRawTransactionHex` calls `opts.onPending?.(hash)` after a new accept so the subscription hub can emit `newPendingTransactions`. The RPC server passes that hook. A replacement also notifies (the new hash).

### Track D — Privacy

#### Custody buckets — [`src/custody/custodyPlan.ts`](../src/custody/custodyPlan.ts), [`src/cli/args.ts`](../src/cli/args.ts)

`loadOrAssignCustody`: when node id and count match, still require the saved bucket set to equal `selectCustodyBuckets(nodeId, count)` as a set (sort both before compare). A mismatch falls through and returns the derived buckets. Callers that already persist the return value will heal `active.json`. Do not accept a custom mask from disk.

`--custody` already rejects non-integers (`/^\d+$/`) and the range `1..16`. Add a unit test for `0`, `1.5`, `0x2`, and `17`. No new flag.

#### Custodian rotation — [`src/custody/custodyPeerPick.ts`](../src/custody/custodyPeerPick.ts), [`src/custody/custodyStateResolver.ts`](../src/custody/custodyStateResolver.ts)

```ts
export function pickEthyCustodiansForBucket(
  peers: WorkerPeerSnapshot[],
  bucket: number,
  plane: 'accounts' | 'code' | 'storage',
  opts?: { preferTrie?: boolean; freshnessBlocks?: bigint },
): WorkerPeerSnapshot[]
```

Same filters and sort as `pickEthyCustodianForBucket` (that function becomes `return pickEthyCustodiansForBucket(...)[0]`). Then keep peers whose `basePivotBlock >= maxPivot - (opts.freshnessBlocks ?? 32n)`. Trie preference stays the first sort key, so a trie-capable peer in the band stays ahead of a non-trie peer.

`CustodianRotator` is a small class in `custodyStateResolver.ts` (not a new file), constructed with `random?: () => number`. Per bucket, remember the last peer id. The next batch picks the next peer in the eligible list after that id (wrap). If the last id is gone, start at index `floor(random() * length)`.

The existing `10–25` ms witness batch keeps one peer for the whole batch (choose when the batch flushes, not per key). On timeout or empty verified group, try the next eligible peer **once** with the same queries. Then fail the batch as today.

`CustodyResolverDeps` gains `onPrivacy?(delta: { rotatedQueries?: number; custodianId?: string }): void`. The coordinator writes:

- `spine.custodyResolve.rotatedQueries`
- `spine.custodyResolve.distinctCustodiansQueried` from a `Set` capped at `64` ids

Extend the `custodyResolve` object on `EthySpine` with those two optional numbers (default `0` when the object is created). Do not reset `local` / `tombstone` / `ethyProof` / `ethyChunk` / `snap`.

`fetchWitnessAtAnchor` uses the rotator. Ordinary cold-miss batches use it too, so account reads and `eth_getProof` share one rotation.

#### Fan-out

Track C's `selectFullRecipients` is the only broadcast path. Delete the loop that sends both `ETH_TX` and `ETH_NEW_POOLED` to every peer.

#### CL — new [`src/cl/privacy.ts`](../src/cl/privacy.ts), [`src/cli/args.ts`](../src/cli/args.ts), [`src/cl/consensusTracker.ts`](../src/cl/consensusTracker.ts), [`src/tools/clTools.ts`](../src/tools/clTools.ts)

```ts
export function redactUrlCredentials(url: string): string
export function classifyClPrivacy(urls: readonly string[], connected: boolean): 'local' | 'public_rest' | 'p2p_only'
```

`redactUrlCredentials`: `new URL`. If `username` or `password` is set, clear both and return `toString()`. On parse failure, strip `//user:pass@` with a single replace. Do not log the original.

`classifyClPrivacy`: `connected === false` or no URLs → `p2p_only`. Every host `127.0.0.1`, `localhost`, or `::1` → `local`. Any other host → `public_rest` (mixed lists are `public_rest`).

`--cl-url` is parsed by the same branch as `--beacon-url` (repeatable, comma-separated). Both fill `beaconUrls`. Usage text lists `--cl-url` next to `--beacon-url`.

`consensusTracker` assigns `spine.clEndpoint` only after `redactUrlCredentials`. Set `spine.clPrivacy` from `classifyClPrivacy`. `/cl` prints the redacted endpoint and `clPrivacy`. Never print `user:pass`.

`ethy_status` includes `clPrivacy`.

#### Docs

[`THREAT-MODEL.md`](../THREAT-MODEL.md): add `## 6. Privacy and Information-Leakage Boundaries` after §5. Cover, in prose plus one table:

- Closed-world: local buckets (`N/16`, `16/16` with `--full`) never ask the network for those nibbles.
- Open-world: `0x0b` is visible to the chosen custodian; queries rotate across the freshness band when two or more custodians exist.
- `bucketsBitmask` is `selectCustodyBuckets(nodeId)`, so a wallet address cannot steer `STATUS`.
- CL: loopback `--beacon-url` / `--cl-url` is `local`; a remote URL is `public_rest` and sees the requested roots. Credentials in the URL are stripped before the spine and the TUI.
- `eth_sendRawTransaction` reveals the sender IP to the `sqrt(N)` peers that receive the full tx (cap 4).
- HTTP and `ws://` share port `8545`. `Host` plus `Origin` reject cross-site browser websockets. A missing `Origin` is how local CLI tools connect. Point at `--rpc-cors-domain` for a browser wallet (the existing §4 examples stay).

Remove the §5 bullet that says privacy is only tracked in WP-24. Replace it with a pointer to §6.

[`README.md`](../README.md) capability row **Wallet / Dapp RPC Interop & Privacy Model**: keep `Partial (WP-24)` until the implementer finishes. Add one sentence that the plan is `PLANNED` (**D-195**) and link `THREAT-MODEL.md` §6. Do not claim MetaMask or `eth_getProof` already work.

### Track E — Microscope, status, tests

#### Telemetry — [`src/spine/types.ts`](../src/spine/types.ts), [`src/rpc/methods.ts`](../src/rpc/methods.ts) `initRpcTelemetry`, [`src/tools/rpcTools.ts`](../src/tools/rpcTools.ts)

`RpcTelemetry` gains optional `wsUrl?: string`, `wsClients?: number`, `activeSubscriptions?: number`, `activeFilters?: number`, `pendingTxCount?: number`. The handle updates the counters on connect, subscribe, filter create, and pool `pendingCount` after each submit and inclusion. `wsUrl` is `ws://` + host + port + `/` when WS is on, omitted when `--no-rpc-ws`.

`RPC_GROUPS`:

- `Head State` methods include `eth_getProof`.
- Rename the window group label to `` `${RPC_BLOCK_WINDOW}b Window` `` (import the constant; do not write `64`).
- New group `Subs & Filters`: `eth_subscribe`, `eth_unsubscribe`, `eth_newBlockFilter`, `eth_newFilter`, `eth_newPendingTransactionFilter`, `eth_getFilterChanges`, `eth_getFilterLogs`, `eth_uninstallFilter`. Status `active` when listening.

`/rpc` preface lines: `WS`, `Subs/Filters` (`activeSubscriptions` / `activeFilters`), `Pending txs`, `Privacy`. Privacy text: `closed ${n}/16` and, when `n < 16`, `rotated 0x0b` when `rotatedQueries > 0`, else `open ${16-n}/16`. When `n === 16`, `closed 16/16 (full)`.

`custodyStatusPayload` adds:

```ts
latestProofAnchorBlock: string | null
privacy: {
  closedBucketsCount: number
  openBucketsCount: number
  custodianRotation: { rotatedQueries: number; distinctCustodiansQueried: number }
  clPrivacy: 'local' | 'public_rest' | 'p2p_only' | null
}
```

`closedBucketsCount` is the bit count of `closedBucketsMask` (already computed as `privateBucketsCount` — keep that field, and also set `closedBucketsCount` to the same number). `openBucketsCount = 16 - closedBucketsCount`.

#### [`test/rpcEcosystemInterop.spec.ts`](../test/rpcEcosystemInterop.spec.ts)

Offline. No live sockets except `127.0.0.1` inside this process. Build on the helpers in `test/rpc.spec.ts` (`buildCtx`, signed txs, eth/69 receipts).

**MetaMask sequence** (one test, real `dispatchRpcMethod` order):

1. `eth_chainId`, `net_version`, `eth_blockNumber`.
2. `eth_getBlockByNumber` on a fixture block: `mixHash`, `size` (equals the re-encoded length), `totalDifficulty === '0x0'`.
3. `eth_feeHistory` with percentiles `[25, 50, 75]` over a block whose two txs have different tips and known receipt gas: `baseFeePerGas.length === gasUsedRatio.length + 1`, `reward[0].length === 3`, the higher-gas tx determines the 75th percentile, a second empty block yields `['0x0','0x0','0x0']`. A Cancun header with `excessBlobGas` / `blobGasUsed` adds `blobGasUsedRatio.length === N` and `baseFeePerBlobGas.length === N + 1`.
4. Invalid percentiles (`[50, 10]`, `[101]`, `101` entries) → `-32602`.
5. `eth_estimateGas` and `eth_call` with explicit `null` on `from`, `gasPrice`, `accessList: null`, plus a real `accessList` and `maxFeePerGas` without `gasPrice`. `stateOverride` still works (existing sandbox path).
6. `eth_sendRawTransaction`, then `eth_getTransactionCount(sender, 'pending')` equals on-chain nonce + 1, then `eth_getTransactionByHash` has `blockHash: null`. A second tx, same nonce, fee bump under 10% → `Replacement transaction underpriced`. A 10% bump replaces it.
7. `onBlockIncluded` / `noteBundle` for a two-tx block whose receipts each emit one log. Receipt `logIndex` is `0x0` then `0x1`. The two `logsBloom` values differ when the log addresses differ, and neither is required to equal `header.logsBloom`. `Bloom.check` on the receipt bloom accepts that log address.

**Foundry sequence:**

1. Closed-world `eth_getProof` on a tiny `BucketSubtreeTrie` plus a `VerifiedAnchor` whose `rootNodeRlp` matches the trie slots. `verifyMerkleProof` accepts inclusion and a missing account (exclusion, empty account fields, non-empty `accountProof`).
2. Open-world: stub `fetchWitnessAtAnchor` (or a one-peer in-memory resolver if that is less code) that returns a `StatyMultiProofGroup` built with `createMerkleProof` from a normal `MerklePatriciaTrie`. The RPC proof verifies. A witness whose `anchorBlock` is not the requested block does not verify and the method returns `-32000`.
3. `eth_getProof` at a non-anchor height returns `-32000` and the message contains the hex of `latestProofAnchorBlock`.
4. `storageKeys.length === 257` → `-32602`.
5. `eth_getBlockReceipts` log indexes match the receipt test.
6. `eth_getLogs`: topic `0xABCDEF` matches a log stored as lowercase `0xabcdef`. Explicit `fromBlock` below `earliest()` → `-32005` and the message contains the earliest and latest numbers. `fromBlock` above `latest` → `[]`. `toBlock` above `latest` clamps.
7. Insert `257` small blocks: the oldest is gone, the newest `256` remain. Insert blocks whose `payloadBytes` sum above `32 MiB`: count stays `>= 16` and the byte sum of the dropped prefix is what pushed it over (assert the floor, not a specific survivor hash).

**ethers / WebSocket sequence** (real `node:net` socket to `127.0.0.1` and the port from `server.address()`):

1. Upgrade with a matching `Host` and no `Origin` → `101`. `eth_subscribe('newHeads')` then `noteBundle` → one `eth_subscription` whose result has `mixHash` and no `transactions`.
2. `eth_subscribe('logs', { address, topics })` → matching log. `noteReorg` → the same log with `removed: true`.
3. `eth_subscribe('newPendingTransactions')` after `eth_sendRawTransaction` → the hash.
4. `eth_unsubscribe` → `true`, then `false` for the same id.
5. A client frame split across two TCP writes is one JSON-RPC response (fragment test). A ping gets a pong.
6. An unmasked client text frame is closed with `1002`.
7. Upgrade with `Origin: https://evil.example` and default CORS → `403` and the socket ends. Upgrade with `Host: evil.example` → `403`.
8. HTTP `eth_newFilter` / `eth_newBlockFilter` / `eth_getFilterChanges` / `eth_uninstallFilter`. Advance time with the injected clock or the sweep's `now` parameter so TTL expiry makes the next poll `-32000`. HTTP `eth_subscribe` → `-32601`.
9. `--no-rpc-ws` (pass `ws: false` into `startJsonRpcServer`): the upgrade is not `101`.

Keep this file under a few seconds. No `SubtreeCustodyRegistry` disk builds — construct an in-memory trie the way `packages/mpt/test/binaryPath/binaryPathMPT.spec.ts` does, and hand the registry a pre-verified anchor if `proofRootAt` can be satisfied without a slab build. If the registry cannot accept an injected anchor, add `noteVerifiedAnchorForTests(anchor: VerifiedAnchor)` that only writes `_verified` and is not called from production. Prefer a package-visible test hook over exporting `_verified`.

#### [`test/privacyBoundaries.spec.ts`](../test/privacyBoundaries.spec.ts)

1. `loadOrAssignCustody` with a saved bucket list that does not match `selectCustodyBuckets` returns the derived list. A matching list is kept. `parseEthyArgs(['--custody', '0'])`, `'1.5'`, `'0x2'` throw. `'2'` and `'16'` parse.
2. Two peers, same bucket, pivot blocks inside 32 of each other. Two sequential witness batches (or two `fetchWitnessAtAnchor` calls) use different peer ids. A timeout from the first peer is followed by one attempt on the second. Two queries inside one batch window share a peer (use the existing batch clock; do not add a second batch window). `rotatedQueries` and `distinctCustodiansQueried` move.
3. `fullTxRecipientCount`: `1 → 1`, `2 → 2`, `9 → 3`, `25 → 4`, `100 → 4`. With `random` fixed, a 9-peer broadcast sends `ETH_TX` to 3 peers and `ETH_NEW_POOLED` to 6, and no peer receives both. RBF: `110/100` replaces, `109/100` returns the underpriced error. `onBlockIncluded` drops the mined hash and a lower nonce from that sender. `runMaintenance(submittedAt + 15 * 60_000)` drops an untouched pending tx. `runMaintenance` before that calls the send function again (rebroadcast).
4. `redactUrlCredentials('https://user:secret@beacon.example/eth/v1')` contains neither `user` nor `secret`. `classifyClPrivacy(['http://127.0.0.1:5052'], true)` is `local`. A remote `https` URL is `public_rest`. `connected: false` is `p2p_only`. `startConsensusTracker` with an injected endpoint stores the redacted string on `spine.clEndpoint`.
5. Import `BeaconLightTransport` is unnecessary. Call the transport the way `packages/beacon-light/test` does only if Ethy already constructs it in a unit-testable function. Simpler lock: a 10-line test next to `classifyClPrivacy` is not enough for headers. Read `packages/beacon-light/src/transport.ts` `headers: { Accept: 'application/json' }` in an Ethy test via a dynamic import of `@ethereumjs/beacon-light` and a mocked `fetch` that records `init.headers` and checks the only header is `Accept: application/json` (no cookie, no referrer, no user agent). One `get` of a loopback URL is enough. If the package export does not accept `fetchImpl`, use the options object the constructor already has (WP-23 tests do). Do not add a header in Ethy to "fix" this test.

#### Existing tests

- [`test/rpc.spec.ts`](../test/rpc.spec.ts): the two-tx fixture has a single log, so `logIndex` stays `0x0`. Add one assertion that `type` is a quantity string. Do not assert `logsBloom === header.logsBloom`.
- [`test/devBlockProducer.spec.ts`](../test/devBlockProducer.spec.ts): the pool fake must grow the new methods (`getPendingTx`, `pendingTransactionCount`, `onBlockIncluded`, `runMaintenance`, `stop`, `pendingCount`) as no-ops.
- Any `EthyTxPool` object literal in tests gets the same no-op methods. Search `flushToPeers:` and update each fake.
- `custodyResolve` object literals stay valid because the new fields are optional.

### Acceptance mapping

| §1 item | Planned home |
| --- | --- |
| Block-wide `logIndex`, per-receipt bloom | `formatReceipt.ts`, `methods.ts` `eth_getBlockReceipts` |
| Block `mixHash` / `size` / `totalDifficulty` / `slotNumber` / `withdrawals`, tx `type` / `chainId` / effective `gasPrice`, pending nulls | `formatBlock.ts` |
| `eth_feeHistory` `N + 1`, percentiles, blob arrays | `methods.ts` |
| `eth_getLogs` `-32005`, case, clamp | `methods.ts` |
| Null call fields, access list, effective gas | `callParams.ts`, `sandbox.ts` |
| EIP-1186 local + `0x0b` + non-anchor error + status field | `proofRpc.ts`, registry, resolver, `methods.ts`, `custodyStatus.ts` |
| RFC 6455, Host/Origin, bounds | `wsCodec.ts`, `wsServer.ts`, `security.ts`, `--no-rpc-ws` |
| `newHeads` / `logs` / pending / `syncing` / unsubscribe | `subscriptions.ts`, `setPhase` |
| HTTP filters and reorg `removed` | `filters.ts`, `truncateAbove` return, `noteReorg` |
| 256 / 64 / 32 MiB window, BAL archive read | `blockWindowStore.ts`, `readBalTailBundle` hook |
| Pending metadata, RBF, inclusion, rebroadcast, pending nonce, pending hash | `pool.ts`, `methods.ts`, `dev` drain kept |
| `nodeId` bucket heal, `--custody` integer tests | `custodyPlan.ts` (logic), `args.ts` (already rejects non-integers; test it) |
| Multi-custodian rotation | `custodyPeerPick.ts`, `custodyStateResolver.ts` |
| `sqrt(N)` fan-out | `pool.ts` |
| `--cl-url`, redaction, `clPrivacy`, minimal headers | `privacy.ts`, `args.ts`, `consensusTracker.ts`, beacon fetch spy |
| `THREAT-MODEL.md` §6 and README pointer | those two files |
| `/rpc` groups and preface | `rpcTools.ts`, `RpcTelemetry` |
| MetaMask / Foundry / ethers suites | `rpcEcosystemInterop.spec.ts` |
| Privacy suite | `privacyBoundaries.spec.ts` |

### Gates for the implementer

From `packages/ethy`: `npm run tsc`, `npm test`, `npm run biome`, `npm run spellcheck`. `package.json` dependency list unchanged. No files outside `packages/ethy`.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5 & Coordinator Review — Gemini 4 Neon)

- **Shipped pure `@ethereumjs/ethy` (zero new dependencies):**
  - **Track A (Wallet RPC fixes & EIP-1186 `eth_getProof`):** `formatReceipt.ts` (`logIndexBases` + per-receipt `Bloom`), `formatBlock.ts` (full MetaMask/ethers block & tx fields + canonical block RLP `size`), `callParams.ts` (`null`-tolerant fields + `accessList`), `logFilter.ts` (`-32005` below-window error + case-insensitive topics), `proofRpc.ts` (Closed-World `BucketSubtreeTrie` + Open-World `0x0b` witness proofs self-checked via `verifyMerkleProof`), `methods.ts` (`eth_feeHistory` `N + 1` base fees, gas-weighted percentiles, Cancun blob arrays, `eth_getProof`, `eth_getBlockReceipts`).
  - **Track B (Single-port RFC 6455 `ws://` & HTTP filters):** `wsCodec.ts`, `wsServer.ts`, `subscriptions.ts`, `filters.ts`, `server.ts`, `--no-rpc-ws` flag in `cli/args.ts`, `rpcTools.ts` (`/rpc` microscope updates).
  - **Track C (256-block window & pending tx pool):** `blockWindowStore.ts` (`256`-block / `32 MiB` cap / `64`-block RAM BAL retention + `readBalTailBundle` historical fallback wired in `cli/main.ts`), `txpool/pool.ts` (`pendingTransactionCount`, pending `eth_getTransactionByHash`, RBF `>= 10%`, inclusion cleanup, periodic rebroadcast, `flushToPeers` on peer join).
  - **Track D (Privacy boundaries):** `custodyPlan.ts` (`nodeId`-locked custody self-heal), `custodyPeerPick.ts` + `custodyStateResolver.ts` (per-plane `CustodianRotator` + timeout failover), `txpool/pool.ts` (`sqrt(N)` full-tx fan-out), `cl/privacy.ts` (`redactUrlCredentials`, `classifyClPrivacy`, `--cl-url` alias), `THREAT-MODEL.md` §6.
  - **Track E (Interop & privacy tests):** `test/rpcEcosystemInterop.spec.ts` & `test/privacyBoundaries.spec.ts`.
- **Coordinator Review Hardening (**D-196**) & `master` / PR #4488 integration:**
  - Merged `origin/master` (PR #4488, PR #4489, PR #4490, PR #4491, PR #4492 Biome `2.6.10`) and resolved the `chainHardfork.ts` ↔ `networkConfig.ts` import cycle (`noImportCycles`).
  - Fixed **13 bugs** caught during line-by-line review and expanded end-to-end testing:
    1. `wsCodec.ts` / `wsServer.ts`: removed illegal `0x80` MASK bit on all server-to-client WS frames (RFC 6455 §5.1 violation), rejected unmasked client control frames and oversized length headers before buffering, handled pipelined upgrade `head` bytes, and routed WS batch `eth_subscribe`/`eth_unsubscribe` cleanly.
    2. `proofRpc.ts` / `methods.ts` / `subtreeCustodyRegistry.ts`: hashed storage keys via `ethyKeccak256(slot32)` (while echoing EIP-1186 `QUANTITY` keys and values instead of `DATA`), passed `bigint` `anchorBlock` (not `.toString()`) to `BinaryPathMPT` anchor lookups, failed closed on missing storage proof nodes, wrapped `createAddressFromString` in `-32602`, and included `latestProofAnchorBlock=<N>` in `-32000` errors.
    3. `quantities.ts`: restored odd-length 32-byte slot key support (`"0x0"`, `"0x1"`) in `parseData32Hex` after PR #4488 tightened `@ethereumjs/util`'s `parseRpcData`.
    4. `methods.ts`: fixed `eth_getTransactionReceipt` hardcoding `logIndexBase = 0`, `eth_getTransactionByBlockHashAndIndex` broken `endsWith('ByHash')` check, `eth_feeHistory` skipping legacy txs (`Array.isArray(rawTx)`) and dividing `blobGasUsedRatio` by execution `gasLimit` instead of `maxBlobGasPerBlock`, and `oldestBlock` tracking.
    5. `formatBlock.ts`: fixed `size` double-RLP-encoding header & body.
    6. `txpool/pool.ts` & `net/peerCoordinator.ts`: fixed `takePendingRaw()` mutating `order` during iteration (skipping odd entries), `onBlockIncluded()` keeping max mined nonce per sender, `submitRawTransactionHex()` broadcasting only the new tx, and `txPool.stop()` on coordinator shutdown.
    7. `custodyStateResolver.ts`: keyed `CustodianRotator` per `(bucket, plane, preferTrie)` so witness fallbacks onto flat chunks cannot cancel out rotation on 2-custodian sets.
    8. `server.ts`, `cli/main.ts`, `cli/args.ts`, `evm/sandbox.ts`: wired live `activeSubscriptions`/`activeFilters` telemetry updates, wired `readHistoricalBalJson` to `readBalTailBundle`, updated CLI usage, and adopted PR #4488's `sender` option on `estimateGas`/`createAccessList` (eliminating `freeze: false` monkey-patching) + Type 1 fallback for `gasPrice` + `accessList`.
