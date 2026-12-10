# WP-23: Live Hardfork Transitions, CL Weak-Subjectivity Recovery & On-Disk Schema Evolution

- **Status:** `READY_FOR_PLANNING` *(Coordinator audit & scope complete — **D-187**; ready for Planner Grok 4.7)*
- **Holistic Domain:** `#3 Protocol Evolution & Live Hardforks` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-05b` (`DONE`), `WP-16h` (`DONE`), `WP-18` (`DONE`), `WP-21a` (`DONE`), `WP-22` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** *(Grok 4.7 — ready to pick up)*
- **Implementer:** *(unassigned)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Make `@ethereumjs/ethy` (together with `@ethereumjs/beacon-light` and `@ethereumjs/devp2p`) safely cross **protocol and persistence time boundaries** without crashing, losing peers, trusting a single Beacon REST provider, mis-indexing unknown future Consensus Layer (CL) forks, or corrupting on-disk state — with **zero new third-party runtime dependencies** and **100% offline, deterministic CI verification**.

### Key Audit Findings (Codebase Reality Today)
Auditing `packages/ethy`, `packages/beacon-light`, `packages/devp2p`, and `packages/common` uncovered four concrete structural gaps:

1. **Boot-frozen EL hardfork across every Ethy subsystem (while `devp2p` rollover hooks sit unused):**
   - `@ethereumjs/devp2p` already implements `RLPx.updateForkContext()`, `DPT.updateForkContext()`, `ETH.refreshForkId()`, and the worker `updateForkContext` command (`packages/devp2p/src/rlpx/rlpx.ts:237`, `dpt/dpt.ts:808`, `worker/host.ts:455`), **but zero call sites in `packages/ethy` invoke it**.
   - `const hardfork = activeHardfork(chain)` is resolved **once at process boot** in `createEthyNode.ts:108`, `cli/main.ts:135`, `cli/rendezvous.ts:41`, and `net/peerCoordinator.ts:694`, then frozen into `Common` (`FlatStateManager`), `PeerBookStore.expectedForkHash`, `RpcBlockWindowStore`, `EthySandbox`, `ETHEconomyDataManager`, `verifyBundleRoots`, `blockBundle.ts`, `balSync.ts`, `balBatch.ts`, `txpool/validate.ts`, and `ethySwarmSync.ts`.
   - When a timestamp-scheduled hardfork activates on a running node (e.g. Osaka → Amsterdam, or Amsterdam → a future fork):
     - Outbound/inbound `ETH STATUS` and EIP-868 ENR `eth` entries remain stuck on the old `forkHash` (`peers disconnect`).
     - `PeerBookStore` (`persist/peerBook.ts:308,455`) continues rejecting or mis-tagging peers against the stale boot `expectedForkHash`.
     - `verifyBundleRoots.ts:22`, `formatBlock.ts:72`, `formatReceipt.ts:80`, `blockWindowStore.ts:77`, `economy/decodeBundle.ts`, and `txpool/validate.ts:51` decode headers, transactions, receipts, or BALs using the frozen boot hardfork instead of each block's own `(blockNumber, timestamp)`.
2. **CL weak-subjectivity blind spot, single-endpoint bootstrap trust & silent future-fork mis-indexing (`@ethereumjs/beacon-light`):**
   - **No weak-subjectivity expiry check (`runner.ts:38-45`):** `LightClientRunner.tryRestoreFromStore()` blindly restores any persisted `light-client.json` regardless of age. After a multi-week laptop sleep, `catchUpUpdates(4)` only requests 4 sync-committee periods (`~4.5 days`) and silently stalls without surfacing weak-subjectivity expiry or offering a safe recovery path.
   - **Single-endpoint bootstrap trust (`transport.ts:158-162`):** `BeaconLightTransport.discoverBootstrapBlockRoot()` queries only the first responding REST endpoint, even though `@ethereumjs/common` already ships `>= 2` default endpoints per network (`beaconLightClientConfigs.ts`). A single compromised or MITM'd REST provider can spoof the initial finalized root and sync committee.
   - **Silent mis-indexing on unknown future CL forks (`proofLayout.ts:57-65`, `wire.ts:168-174`):** `proofLayoutAtEpoch()` falls through to `AMSTERDAM_AND_LATER` for any epoch `>= amsterdam`, and `unwrapData()` ignores the Beacon REST `version` envelope field and `Eth-Consensus-Version` HTTP header. On a post-Amsterdam CL fork with changed SSZ generalized indices, the light client would silently verify against the wrong indices instead of failing loudly with an upgrade notice.
3. **Fragmented disk versioning & destructive config fallback (`packages/ethy/src/persist/`):**
   - `SnapPivotStore.ensureMeta()` (`snapStore.ts:331-341`) already writes a minimal `<dataDir>/meta.json` (`{ "schema": 2 }`), while `bal-tail/manifest.bin`, `tries/` (`BucketSegmentEngine`), `storage/` (`ETY2`), `dirty-overlay.jsonl`, and `cl/light-client.json` track format versions independently with no unified data-directory manifest, downgrade guard, or per-subsystem migration policy.
   - `readUserConfig()` (`userConfig.ts:88`) silently discards the entire user config if `schemaVersion !== 1` — meaning a downgraded binary can silently overwrite a newer `config.json` on the next `mergeUserConfig()` write.
4. **Undocumented `ETHY/0` → `ETHY/1` wire evolution contract:**
   - RLPx (`peer.ts:505-511`) natively negotiates the highest shared subprotocol version per name, and `enrPeerFields.ts` parses the `"ethy"` ENR key, but forward-compatible parsing of non-empty `"ethy"` ENR values and the `ETHY/0` → `ETHY/1` transition contract are not yet locked in tests or `ETHY-0-SPEC.md`.

---

### Upstream Commit Isolation (`D-008`) & Constraints
- **Zero new runtime dependencies (`dependencies.mdc`):** All fork-tracking, weak-subjectivity math, multi-endpoint quorum fetches, and schema migration helpers use built-in `node:*` APIs and existing `@ethereumjs/*` workspace packages.
- **Zero WASM in libraries (`security.mdc` S3):** `@ethereumjs/beacon-light` and `@ethereumjs/devp2p` stay pure JS (honoring `common.customCrypto` where injected).
- **100% backwards-compatible library additions (`code-conventions.mdc`):** Keep existing public signatures in `@ethereumjs/beacon-light` and `@ethereumjs/devp2p` intact; update `config/public-api-snapshots/{beacon-light,devp2p}.json` for any new public exports.
- **Atomic upstream commits (`D-008`):** Land changes cleanly in dependency order:
  1. `@ethereumjs/beacon-light` (Track B library primitives + public API snapshot + tests)
  2. `@ethereumjs/devp2p` (Track A/D rollover & forward-compat ENR/capability hardening + tests)
  3. `@ethereumjs/ethy` (Tracks A, B CLI/TUI, C `<dataDir>/meta.json` & `userConfig` evolution, E integration tests)
  4. `ethereumjs/protocols` (`devp2p/ETHY-0-SPEC.md` `v0.4.4` protocol evolution & hardfork rollover section, no wire break)

---

### Track A — Dynamic Per-Block Hardfork Resolution & Live EIP-2124 Rollover (`@ethereumjs/ethy` + `@ethereumjs/devp2p`)

1. **Dynamic Hardfork Primitives & `HardforkTracker` (`packages/ethy/src/net/chainHardfork.ts`):**
   - Add `activeHardforkAt(chain, nowSec?)` (deterministic injectable clock; `activeHardfork(chain)` delegates to it).
   - Add `nextScheduledHardfork(chain, nowSec?)` → `{ name: string; timestamp: bigint } | null` for upcoming timestamp forks on `chain`.
   - Add `commonForBlock(chain, blockNumber, timestamp, opts?: { customCrypto?; fallbackHardfork? })`: constructs a `Common` positioned via `setHardforkBy({ blockNumber, timestamp })` (with safe fallback when `timestamp === 0n` / genesis).
   - Add `hardforkForHeaderRlp(headerRlp, chain, fallbackHardfork)`: uses `@ethereumjs/block` `peekBlockHeaderRlp()` to read `number` and `timestamp` in `O(1)` without full header validation, then resolves `common.getHardforkBy({ blockNumber, timestamp })`.
   - Add `HardforkTracker`:
     - Holds the node's live `{ hardfork, forkHash, nextFork }` plus an ordered listener set (`onChange(cb)`).
     - `evaluate({ nowSec?, blockNumber?, timestamp? })`: computes the active hardfork monotonically (never regresses backward on slight local clock skew once a verified head block has crossed a fork timestamp); when the hardfork changes, updates internal state, increments a rollover counter, and notifies all listeners once.
2. **Eliminate Boot-Frozen Hardfork Across All Ethy Subsystems:**
   - **Node & Spine (`createEthyNode.ts`, `spine/types.ts`):** Create one `HardforkTracker` in `createEthyNode` and track `activeHardfork`, `activeForkHash`, `nextHardforkName`, `nextHardforkTimestamp`, and `forkRolloverCount` on `EthySpine`.
   - **Block Verification, Bundles, BALs & Swarm (`verifyBundleRoots.ts`, `blockBundle.ts`, `balSync.ts`, `balBatch.ts`, `ethySwarmSync.ts`):** Derive per-block `Common` from each block's own `headerRlp` (`hardforkForHeaderRlp` / `commonForBlock`), so blocks immediately before and immediately after a fork boundary verify and decode cleanly in the same process run. When a verified head header advances past a fork timestamp, feed `{ blockNumber, timestamp }` into `HardforkTracker`.
   - **JSON-RPC, Economy, TxPool & EVM Sandbox (`rpc/blockWindowStore.ts`, `formatBlock.ts`, `formatReceipt.ts`, `rpc/methods.ts`, `rpc/server.ts`, `economy/decodeBundle.ts`, `economy/economyDataManager.ts`, `txpool/validate.ts`, `txpool/pool.ts`, `evm/blockContext.ts`, `evm/sandbox.ts`):**
     - Historical/window reads (`eth_getBlock*`, `eth_getTransaction*`, `eth_getTransactionReceipt`, `eth_getLogs`, `ETHEconomyDataManager.noteBundle`) derive per-block `Common` from that stored block's own header `(number, timestamp)` (not the frozen boot hardfork).
     - Live head/mempool/sandbox operations (`eth_sendRawTransaction`, `eth_call`/`eth_estimateGas` fallback when window empty, `economy.getHardfork()`) read `hardforkTracker.currentHardfork()` dynamically.
   - **Live P2P Rollover (`net/peerCoordinator.ts`, `persist/peerBook.ts`, `cli/rendezvous.ts`):**
     - Add `PeerBookStore.updateExpectedForkHash(forkHash: string)` so remembered-peer filtering and tagging follow the new fork instead of rejecting post-fork peers against the boot `forkHash`.
     - Wire `HardforkTracker.onChange` (driven by both verified head timestamps and a periodic wall-clock check) to:
       1. Call `client.updateForkContext({ hardfork, timestamp })` on `@ethereumjs/devp2p` (which updates `RLPx`, `DPT` ENR `eth` entry + monotonic `seq`, `ETH.refreshForkId()`, and telemetry).
       2. Call `peerBook.updateExpectedForkHash(forkHash)` and `stateManager.common.setHardfork(hardfork)` (keeping the node's shared `Common` aligned).
       3. Post a `NoticeBoard` info notice (`Hardfork rollover: <prev> → <next> (<forkHash>)`) and record a `devp2p` diagnostic.
     - Wire the same wall-clock rollover check into stateless `ethy --rendezvous` (`cli/rendezvous.ts`) so Day-0 seeds never advertise a stale `forkHash` after a fork activates.
   - **Observability (`/diagnose`, `/p2p`):** Display active hardfork + `forkHash` + next scheduled fork timestamp/countdown (when present) without expanding the 4-row top cockpit.

---

### Track B — CL Weak-Subjectivity Expiry, Bootstrap Quorum & Future CL Fork Guards (`@ethereumjs/beacon-light` + `@ethereumjs/ethy`)

1. **Weak-Subjectivity Expiry Detection & Recovery (`packages/beacon-light/src/weakSubjectivity.ts`, `runner.ts`):**
   - Export `DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS = 3_150` (~14 days, conservative floor for PoS weak subjectivity) and `WeakSubjectivityExpiredError` (exposing `finalizedSlot`, `currentSlot`, `ageEpochs`, `maxEpochs`).
   - Export `checkWeakSubjectivity({ finalizedSlot, currentSlot, common, weakSubjectivityPeriodEpochs? })` → `{ status: 'fresh' | 'expiring_soon' | 'expired', ageSlots, ageEpochs, agePeriods, maxEpochs }` (`expiring_soon` when `>= 75%` of `maxEpochs`).
   - Upgrade `LightClientRunner`:
     - Add optional `weakSubjectivityPeriodEpochs?: number` and `weakSubjectivityRecovery?: 'strict' | 'quorum_bootstrap'` (library default: `'strict'`) to `LightClientRunnerOpts`.
     - `tryRestoreFromStore({ currentSlot? })`: check `checkWeakSubjectivity()` on the loaded snapshot's `finalizedHeader.beacon.slot` against `currentSlot ?? wallClockSlot(this.common)`.
       - If `'fresh'` or `'expiring_soon'`: import snapshot as usual.
       - If `'expired'`: do **not** import stale state; record/report expiry. In `ensureBootstrapped()`:
         - If an explicit `checkpointRootHex` was supplied by the caller: bootstrap from that trusted checkpoint.
         - Else if `weakSubjectivityRecovery === 'quorum_bootstrap'` and multi-endpoint bootstrap quorum succeeds: clear stale store and re-bootstrap safely via quorum.
         - Else (strict mode, or quorum unavailable): throw `WeakSubjectivityExpiredError` with clear remediation instructions (`pass an explicit trusted checkpoint root`).
     - Upgrade `catchUpUpdates(maxCount?)` so resuming after a valid multi-day sleep (e.g. `5–10` sync-committee periods, still inside weak subjectivity) advances in bounded batches (`<= 8` periods per request) up to the live period instead of stalling after 4 periods.
2. **Multi-Endpoint Bootstrap Checkpoint Quorum (`packages/beacon-light/src/transport.ts`, `runner.ts`):**
   - Export `BootstrapQuorumError` (listing per-endpoint roots/errors).
   - Add `discoverBootstrapWithQuorum(opts?: { minAgreement?: number; maxEpochSkew?: number })` on `BeaconLightTransport`:
     - Queries all configured endpoints in parallel (honoring `timeoutMs` and `MAX_BEACON_RESPONSE_BYTES`).
     - **Exact match fast path:** if `>= minAgreement` distinct endpoints return the exact same finalized `blockRoot`, quorum succeeds immediately (`{ blockRoot, slot, agreedEndpoints, totalEndpoints, quorumMode: 'quorum' }`).
     - **Skew-tolerant cross-check:** if honest endpoints are `1..maxEpochSkew` (default `4`) epochs apart on `/finality_update`, select the lowest-slot finalized candidate `R_min` and verify `/eth/v1/beacon/light_client/bootstrap/<R_min>` across the other responding endpoint(s), requiring identical `hashTreeRootBeaconBlockHeader(header.beacon) === R_min` AND identical `hashTreeRootSyncCommittee(currentSyncCommittee)`.
     - **Conflict detection:** if two endpoints return different roots for the **same** slot or disagree on the bootstrap payload for `R_min`, throw `BootstrapQuorumError` immediately (fail closed!).
     - **Single-endpoint transparency:** if `< 2` endpoints are configured (e.g. caller passed a single custom `--beacon-url`) and `requireQuorum !== true`, fall back transparently with `quorumMode: 'single_endpoint'` so local dev/custom nodes still work; when `>= 2` endpoints are configured (all default chains), `minAgreement` defaults to `2`.
   - Update `LightClientRunner.ensureBootstrapped()` to use `discoverBootstrapWithQuorum()` whenever no explicit `checkpointRootHex` or `defaultCheckpointRoot` is provided, exposing the resulting bootstrap provenance (`checkpoint` / `quorum` / `single_endpoint` / `restored`).
3. **Unknown Future CL Fork Guard (`packages/beacon-light/src/proofLayout.ts`, `wire.ts`, `transport.ts`):**
   - Export `UnsupportedConsensusForkError` (carrying `forkName?`, `epoch?`, and an explicit upgrade-required message).
   - Replace the open-ended `if (epoch >= amsterdamActivationEpoch)` fallthrough in `proofLayoutAtEpoch(common, epoch)` with an explicit lookup table `KNOWN_CL_PROOF_LAYOUTS` covering `phase0`, `altair`, `bellatrix`, `capella`, `deneb`, `electra`, `osaka` / `fulu`, and `amsterdam` / `gloas`:
     - Resolve the active fork entry in `common.beaconLightClient().forks` at `epoch`.
     - If its normalized `name` is not in `KNOWN_CL_PROOF_LAYOUTS`, throw `UnsupportedConsensusForkError`.
   - Export `assertKnownConsensusForkVersion(version: string)` and call it in `wire.ts` (`unwrapData` and `parseLightClientUpdatesJson`) when `envelope.version` is present, and in `transport.ts` when the HTTP response includes `Eth-Consensus-Version`. Unknown future fork names (e.g. `bogota`, `future_fork`) fail loudly instead of mis-indexing SSZ Merkle branches.
4. **Ethy CL Integration & CLI (`packages/ethy/src/cl/consensusTracker.ts`, `cli/args.ts`, `spine/types.ts`, `tools/clTools.ts`, `tui/cockpit.ts`):**
   - Add CLI flags `--cl-checkpoint <0x64hex>` (explicit trusted weak-subjectivity checkpoint root) and `--beacon-url <url>` (repeatable or comma-separated Beacon REST override URLs).
   - Extend `EthySpine.clStatus` with `'ws_expired'` and `'unsupported_fork'`, plus optional `clBootstrapSource?: 'restored' | 'checkpoint' | 'quorum' | 'single_endpoint'` and `clStatusReason?: string`.
   - On `WeakSubjectivityExpiredError`: set `clStatus = 'ws_expired'`, keep EL P2P sync running cleanly, and post an actionable `NoticeBoard` + `/cl` message (`Persisted CL checkpoint expired (>14d). Pass --cl-checkpoint <root> or reconnect >=2 Beacon endpoints to re-bootstrap.`).
   - On `UnsupportedConsensusForkError`: set `clStatus = 'unsupported_fork'`, stop pointless polling loops, keep EL P2P sync alive, and post an explicit upgrade alert in `NoticeBoard` + `/cl`.

---

### Track C — Unified `<dataDir>/meta.json` Manifest & Non-Destructive Schema Evolution (`@ethereumjs/ethy`)

1. **Unified Data-Directory Manifest (`packages/ethy/src/persist/dataDirMeta.ts`):**
   - Evolve the existing `<dataDir>/meta.json` (currently `{ "schema": 2 }` from `SnapPivotStore`) **non-destructively** into a unified `DataDirMeta` manifest:
     - Preserves `"schema": 2` for compatibility with `SNAP_STORE_SCHEMA`.
     - Adds `formatVersion: 3` (`ETHY_DATA_FORMAT_VERSION`), `clientVersion`, `createdAt`, `updatedAt`, and a `subsystems` version map: `{ snapStore: 2, trieStore: 2, balTail: 1, dirtyOverlay: 1, beaconLight: 1, userConfig: 1 }`.
   - Export `UnsupportedDataDirVersionError` and `ensureDataDirSchema(dataDir, opts: { network, clientVersion, enabled? })`:
     - **Fresh directory:** creates `meta.json` atomically (`tmp` + `rename`).
     - **Legacy `{ schema: 1 | 2 }` (no `formatVersion`):** upgrades `meta.json` in place without deleting `node-key.txt`, `config.json`, `peers.json`, `cl/light-client.json`, `dossiers/`, or valid `pivots/` / `tries/`, returning `{ action: 'migrated_legacy', rebuiltSubsystems: [...] }`.
     - **Future/newer `formatVersion > ETHY_DATA_FORMAT_VERSION` (downgrade protection):** throws `UnsupportedDataDirVersionError` immediately without touching any file on disk, telling the user to upgrade Ethy or run with `--fresh` / a separate `--datadir`.
     - **Selective derived-cache invalidation:** if a derived cache subsystem version (`tries`, `balTail`, `dirtyOverlay`) is strictly older than the supported baseline for a breaking cache change, removes **only** that derived cache directory under `networks/<net>/` and records it in `rebuiltSubsystems` while preserving user identity (`node-key.txt`), preferences (`config.json`), peer book, and dossiers.
2. **Non-Destructive `userConfig.ts` Evolution (`packages/ethy/src/persist/userConfig.ts`):**
   - Replace the silent wipe on `parsed.schemaVersion !== 1` (`userConfig.ts:88`):
     - `schemaVersion === CURRENT_USER_CONFIG_SCHEMA (1)`: normal parse.
     - Legacy missing `schemaVersion` on valid object: migrate in memory (and back up `config.json.bak` before saving).
     - **Newer `schemaVersion > CURRENT_USER_CONFIG_SCHEMA`:** mark read result as incompatible/read-only (do **not** silently wipe or allow `mergeUserConfig()` to overwrite the newer file with `schemaVersion: 1`; emit a clear warning diagnostic instead).
3. **Boot & Diagnostic Integration (`createEthyNode.ts`, `snapStore.ts`, `tools/diagnose.ts`):**
   - Run `ensureDataDirSchema()` once at node boot before opening `SnapPivotStore` / `DirtyOverlayStore` / `PeerBookStore` (and have `SnapPivotStore.ensureMeta()` respect the enriched `meta.json` fields without clobbering them back to `{ schema: 2 }`!).
   - Surface `Data format: v3 (migrated: ...)` in `/diagnose`.

---

### Track D — `ETHY/0` Forward Wire-Evolution Contract (`@ethereumjs/devp2p` + `ethereumjs/protocols`)

Resolves the open wire-evolution question from the initial `WP-23` sketch cleanly with zero wire breaks:

1. **Forward-Compatible `"ethy"` ENR Parsing (`packages/devp2p/src/dns/enrPeerFields.ts`):**
   - Ensure `peerFieldsFromEnrPairs()` recognizes the `"ethy"` key both when its value is empty `0x` (`ETHY/0`) and when future clients encode optional compact version bytes (e.g. `[0, 1]`), setting `ethyCapable: true` without rejecting forward-compatible peers.
2. **RLPx Multi-Version Negotiation Verification (`packages/devp2p/test/`):**
   - Add a focused test locking RLPx's existing highest-shared-version negotiation (`peer.ts:505-511`) when a peer advertises `['ethy', 0]` alongside a future `['ethy', 1]`, confirming seamless fallback to `ethy/0` with `ETHY/0`-only peers and upgrade to `ethy/1` when both support it.
3. **Protocol Spec Alignment (`protocols/devp2p/ETHY-0-SPEC.md` `v0.4.4`):**
   - Add a concise **"Hardfork Rollover & Forward Wire Evolution (`ETHY/0` → `ETHY/1`)"** subsection documenting:
     - `ETHY/0` sessions remain continuous across EL timestamp hardforks (custody state roots and BALs follow EL fork rules while `ETH` EIP-2124 `forkHash` and EIP-868 ENR roll over dynamically).
     - Future breaking state/BAL encodings (e.g. Binary Trie / Verkle) negotiate via standard RLPx dual capability advertisement (`["ethy", 0], ["ethy", 1]`) and forward-compatible `"ethy"` ENR presence.

---

### Track E — Offline Deterministic Verification Strategy (`@ethereumjs/beacon-light`, `@ethereumjs/devp2p`, `@ethereumjs/ethy`)

Every track must be verified **100% offline in CI** (zero live Beacon REST calls, zero external P2P sockets, zero wall-clock sleeps):

| Layer | What It Verifies | Offline Mechanism |
| :--- | :--- | :--- |
| **1. `@ethereumjs/beacon-light` tests** | Weak-subjectivity `fresh` / `expiring_soon` / `expired` math; strict `WeakSubjectivityExpiredError` vs `quorum_bootstrap`; multi-period (`> 4` periods) catch-up loop; multi-endpoint bootstrap quorum (2/2 exact match, 1-epoch skew cross-verified via `/bootstrap/<R_min>`, conflicting-root `BootstrapQuorumError`, single-endpoint fallback); unknown future CL fork rejection (`proofLayoutAtEpoch` + REST `version` + `Eth-Consensus-Version` header). | Synthetic BLS/Merkle fixtures + injectable mock `fetchImpl` + injectable `currentSlot`. |
| **2. `@ethereumjs/devp2p` tests** | Live `createThreadedNetwork` `updateForkContext` crossing Sepolia `osaka` → `amsterdam` (verifying `WorkerTelemetrySnapshot.discovery.fork`, DPT EIP-868 ENR `eth` entry + monotonic `seq`, and new RLPx `ETH STATUS` handshakes); forward-compatible non-empty `"ethy"` ENR value parsing; RLPx `ethy/0` + mock `ethy/1` dual capability negotiation. | Local `inProcess` / `127.0.0.1` loopback network + unit tests. |
| **3. `@ethereumjs/ethy` hardfork rollover tests (`test/hardforkRollover.spec.ts`)** | End-to-end mixed-fork block sequence crossing an Osaka → Amsterdam timestamp boundary (`block N` pre-fork, `block N+1` post-fork): `HardforkTracker` monotonicity & listener dispatch, `verifyBundleRoots`, `RpcBlockWindowStore`, `formatRpcBlock`, `formatRpcReceipt`, `ETHEconomyDataManager`, `EthySandbox` (`eth_call`), `validateRawTransaction`, `PeerBookStore.updateExpectedForkHash`, and `cli/rendezvous` rollover wiring. | Synthetic pre-fork & post-fork blocks/RLP + injectable clock (`nowSec`). |
| **4. `@ethereumjs/ethy` CL & Schema tests (`test/clSync.spec.ts`, `test/dataDirMeta.spec.ts`)** | `consensusTracker` handling `WeakSubjectivityExpiredError` (`ws_expired`), `UnsupportedConsensusForkError` (`unsupported_fork`), `--cl-checkpoint`, and `--beacon-url` without stalling EL sync; `ensureDataDirSchema()` fresh init, legacy `{ schema: 1 \| 2 }` non-destructive migration, newer `formatVersion` fail-fast downgrade guard, selective subsystem cache rebuild, `SnapPivotStore` non-clobbering of `meta.json`, and `userConfig.ts` read-only protection for newer `schemaVersion`. | Temp directories (`fs.mkdtempSync`) + mock `fetchImpl`. |

---

### Acceptance Criteria (Coordinator Gate for `DONE`)
- [ ] **Track A:** Zero boot-frozen `hardfork` usage on per-block verification/decode/RPC/economy/sandbox/txpool paths; `HardforkTracker` drives live `devp2p` `updateForkContext`, `PeerBookStore.updateExpectedForkHash`, `stateManager.common`, and `--rendezvous` across a timestamp fork boundary without restart.
- [ ] **Track B:** `@ethereumjs/beacon-light` detects weak-subjectivity expiry, supports multi-period catch-up within WS, enforces `>= 2`-endpoint bootstrap quorum (with skew tolerance and conflict abort), and rejects unknown post-Amsterdam CL forks via both `proofLayoutAtEpoch` and REST version metadata; Ethy surfaces `ws_expired` / `unsupported_fork` cleanly and exposes `--cl-checkpoint` and `--beacon-url`.
- [ ] **Track C:** `<dataDir>/meta.json` unified manifest (`schema: 2`, `formatVersion: 3`, `subsystems`) migrates legacy dirs non-destructively, blocks downgrades cleanly without mutating disk, supports selective derived-cache rebuilds, is never clobbered by `SnapPivotStore`, and `userConfig.ts` never silently overwrites newer `schemaVersion` files.
- [ ] **Track D:** Forward-compatible `"ethy"` ENR parsing + RLPx multi-version negotiation tests green; `protocols/devp2p/ETHY-0-SPEC.md` updated to `v0.4.4`.
- [ ] **Track E & Gates:** Zero new runtime deps; atomic **D-008** commits (`beacon-light` → `devp2p` → `ethy`, plus `protocols`); `npm run tsc`, full `npm test`, `npm run spellcheck`, Biome, and `node --test scripts/public-api-snapshot.spec.mjs` all green across touched packages.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Ready for Grok 4.7 — fill exact file map, interfaces, edge cases, and test inventory, update `PROGRESS.md` to `PLANNED`, run `npm run spellcheck`, and make the standing local commit.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
