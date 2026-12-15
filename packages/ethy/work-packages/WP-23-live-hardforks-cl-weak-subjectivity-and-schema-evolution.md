# WP-23: Live Hardfork Transitions, CL Weak-Subjectivity Recovery & On-Disk Schema Evolution

- **Status:** `DONE` *(Implementer **D-189**; Coordinator review-hardened **D-192** — all Track A/B/C/D gaps & residuals closed)*
- **Holistic Domain:** `#3 Protocol Evolution & Live Hardforks` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-05b` (`DONE`), `WP-16h` (`DONE`), `WP-18` (`DONE`), `WP-21a` (`DONE`), `WP-22` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 (**D-188**)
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

### Design Refinements (D-188)

- **Four steps, two repos.** Monorepo order is `@ethereumjs/beacon-light` → `@ethereumjs/devp2p` → `@ethereumjs/ethy`. Each commit is green alone (`tsc`, package `npm test`, Biome, spellcheck). Regenerate `config/public-api-snapshots/beacon-light.json` in commit 1. Do not add new `@ethereumjs/devp2p` exports, so its snapshot stays untouched. `ETHY-0-SPEC.md` `v0.4.4` lands in the sibling `ethereumjs/protocols` repo after commit 2, not inside a monorepo commit.
- **One shared `Common`, many per-block copies.** The `Common` built in `createEthyNode` stays the live identity (`stateManager`, txpool, default `eth_call`, devp2p fork context). Historical decode never calls `setHardfork` on that instance. `commonForBlock` returns a separate `Common` (cache at most 8, keyed by `chainId:hardfork`, always with `customCrypto.keccak256 = ethyKeccak256`).
- **Header peek wins; the stored `hardfork` string is only a fallback.** `verifyBundleRoots`, `formatRpcBlock`, `formatRpcReceipt`, `RpcBlockWindowStore.noteBundle`, `decodeBundle`, `headFieldsFromHeaderRlp`, and `applyBlockBal` already receive `headerRlp`. They call `hardforkForHeaderRlp` and use the constructor/opts `hardfork` only when `peekBlockHeaderRlp` returns `undefined`. Do not thread a new argument through every call site.
- **Live readers use a getter, not a boot string.** `ETHEconomyDataManager.getHardfork()`, txpool admission, sandbox calls with no window block, and `eth_call` / `eth_estimateGas` when the window is empty call `hardforkSource(): string` (`tracker.currentHardfork()`). `setHardfork(name)` on those objects exists only so a rollover updates the fallback string.
- **Peer-book rollover rewrites stored fork hashes.** Changing `expectedForkHash` alone makes the next `noteTelemetryPeer` delete every row still stamped with the previous hash (`peerBook.ts` mismatch branch). `updateExpectedForkHash` rewrites `row.forkHash` from the previous value to the new value, then persists. `pruneOnStart` still drops a hash that matches neither (a different chain).
- **Clock lead cap.** Once a verified header has been observed, wall-clock evaluation may advance the tracker at most `60` seconds past that header's timestamp. A laptop clock set a day fast must not advertise a future `forkHash` while the verified head is still on the old fork. `--rendezvous` has no verified head and follows the wall clock only. The tracker never moves to an earlier schedule index (a reorg does not un-fork P2P identity). Per-block decode of the reorged block still uses that block's own timestamp.
- **Blob-schedule forks are real rollovers.** Sepolia `osaka` (`1760427360`, `0xe2ae4999`) → `bpo1` (`1761017184`, `0x56078a1e`) → `bpo2` → `amsterdam` (`1791294816`, `0x6c1d9423`) each change `forkHash`. Do not special-case the name `amsterdam`. Mainnet `amsterdam` and the following row have no timestamp yet: `nextScheduledHardfork` skips rows with neither `block` nor `timestamp` and returns `null` when nothing dated remains.
- **One notification when several forks were missed.** `evaluate` jumps to the latest applicable fork, increments `forkRolloverCount` by 1, and notifies listeners once (`prev` = last announced name, `next` = latest).
- **Existing ETH sessions are not force-disconnected.** `refreshForkId` updates the fork hash used on the next `STATUS`. Peers that stay connected keep their session. Tests assert the next handshake, not a mass disconnect.
- **`--beacon-url` replaces defaults.** Repeatable or comma-separated URLs become `BeaconLightTransportOpts.endpoints` and do not keep `defaultEndpoints`. The existing singular `overrideEndpoint` still prepends one URL (library callers stay backwards-compatible). One replacement URL → `quorumMode: 'single_endpoint'`. Two or more → quorum with `minAgreement` default `2`.
- **Same-slot disagreement fails closed.** If two endpoints report different finalized roots for the same slot, throw `BootstrapQuorumError` even when a third endpoint matches one of them.
- **Legacy `meta.json` is a file upgrade, not a cache wipe.** `{ schema: 1 | 2 }` without `formatVersion` is rewritten to `formatVersion: 3` with empty `rebuiltSubsystems`. Do not delete `tries/`, `bal-tail/`, or `dirty-overlay.jsonl` on that path. Selective deletion runs only when `formatVersion` is already `3` and a derived subsystem number is strictly below the baseline (`trieStore` / `balTail` / `dirtyOverlay`).
- **`--fresh` is the only downgrade bypass.** `formatVersion > 3` throws `UnsupportedDataDirVersionError` and must not create or rename any file. With `--fresh`, rewrite `meta.json` to v3, delete derived caches and pivots, and keep `node-key.txt`, `config.json`, `peers.json`, `cl/light-client.json`, and `dossiers/`.
- **Library weak-subjectivity default stays `'strict'`.** Ethy and the `beacon-light` CLI pass `'quorum_bootstrap'` only when at least two endpoints are configured. Existing restore tests that use a low fixture slot against the real wall clock must inject `nowSlot` so they stay inside the window; do not weaken the check to keep those tests green.
- **Cockpit stays as it is.** No new Node Pulse row and no new cockpit box row. Fork identity is a `/diagnose` summary row plus a `/peers` debug section. CL expiry and unknown-fork text go to `NoticeBoard` and `/cl`.

### Design locks

| Topic | Lock |
| --- | --- |
| Commit order | `beacon-light` → `devp2p` → `ethy`, then protocols `v0.4.4` |
| Wire | `ETHY/0` codes `0x00`–`0x0e` unchanged. No `ETHY/1` implementation |
| Tracker monotonicity | Schedule index only increases. Same fork → no listener call, counter unchanged |
| Clock lead | `MAX_CLOCK_LEAD_SEC = 60` after the first verified header. Rendezvous passes `trustWallClock: true` |
| Genesis / peek miss | `timestamp === 0n` or peek `undefined` → `fallbackHardfork`, do not call `setHardforkBy` |
| Shared `Common` | `common.setHardfork(next)` on rollover. Per-block work uses `commonForBlock` |
| Peer book | Rewrite stored `forkHash` from `prev` to `next`. Do not delete VIP rows on rollover |
| P2P apply order | Spine fields, shared `Common`, peer-book rewrite, `client.updateForkContext`, then notice + diagnostic. One listener throwing must not skip the others |
| Clock timer | `12_000` ms, timer does not keep the process alive, cleared on stop. Tests call `evaluate` / `observeVerifiedHeader` directly |
| Weak subjectivity | `3_150` epochs (~14 days at 32 slots × 12 s). `expiring_soon` at `>= 75%`. `currentSlot < finalizedSlot` → `fresh`, ages `0` |
| Catch-up | `<= 8` periods per REST request, stop when a batch applies `0` or the period does not advance, hard cap `32` batches |
| Quorum | Parallel finality fetches. Exact root agreement fast path only when no same-slot conflict. Skew default `4` epochs: lowest slot `R_min`, bootstrap payload must match header root and sync-committee root |
| Unknown CL fork | Throw when the fork **name** at that epoch is outside `KNOWN_CL_PROOF_LAYOUTS`. An epoch past `amsterdam` whose scheduled name is still `amsterdam` stays on the Amsterdam layout |
| Known CL names | `phase0` `altair` `bellatrix` `capella` `deneb` → pre-Electra indices; `electra` `osaka` `fulu` → Electra indices; `amsterdam` `gloas` → Amsterdam indices |
| REST version | Missing `version` / `Eth-Consensus-Version` is allowed. A present unknown name (`bogota`) throws |
| `meta.json` | Path stays `<dataDir>/meta.json`. Keep `"schema": 2`. Add `formatVersion: 3`. Atomic `tmp` + `rename` |
| `config.json` | Newer `schemaVersion` → `mergeUserConfig` writes nothing. Missing `schemaVersion` on a valid object → in-memory migrate, `config.json.bak` once, then save as schema `1` |
| Diagnostics | `recordDiagnostic` / `NoticeBoard` only. No `console.log` |

### Implementation order

1. **Commit 1 — `@ethereumjs/beacon-light`** (Track B library + snapshot + tests)
2. **Commit 2 — `@ethereumjs/devp2p`** (Track D ENR tests + Track A/E `updateForkContext` proof; no new exports)
3. **Commit 3 — `@ethereumjs/ethy`** (Tracks A, B CLI/TUI, C manifest, E ethy tests)
4. **Protocols repo — `ETHY-0-SPEC.md` `v0.4.4`** (Track D wording)

---

### Commit 1 — `@ethereumjs/beacon-light`

**New** [`packages/beacon-light/src/weakSubjectivity.ts`](../../beacon-light/src/weakSubjectivity.ts) (pure; no `node:*`):

```ts
export const DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS = 3_150

export class WeakSubjectivityExpiredError extends Error {
  readonly finalizedSlot: number
  readonly currentSlot: number
  readonly ageEpochs: number
  readonly maxEpochs: number
}

export type WeakSubjectivityStatus = 'fresh' | 'expiring_soon' | 'expired'

export function checkWeakSubjectivity(opts: {
  finalizedSlot: number
  currentSlot: number
  common: Common
  weakSubjectivityPeriodEpochs?: number // default DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS
}): {
  status: WeakSubjectivityStatus
  ageSlots: number
  ageEpochs: number
  agePeriods: number
  maxEpochs: number
}
```

`ageSlots = max(0, currentSlot - finalizedSlot)`. `ageEpochs = floor(ageSlots / slotsPerEpoch)` from `common.beaconLightClient()` (missing config throws the existing `EthereumJSErrorWithoutCode`). `expired` when `ageEpochs >= maxEpochs`. `expiring_soon` when `ageEpochs * 4 >= maxEpochs * 3` and not expired. `agePeriods` uses `epochsPerSyncCommitteePeriod` (`256`). The error message must tell the caller to pass an explicit trusted checkpoint root.

**`LightClientRunnerOpts` additions** (all optional; existing callers keep today's behavior except the restore check below):

```ts
weakSubjectivityPeriodEpochs?: number
weakSubjectivityRecovery?: 'strict' | 'quorum_bootstrap' // default 'strict'
nowSlot?: () => number // default () => wallClockSlot(this.common)
```

- `tryRestoreFromStore({ currentSlot? })`: load snapshot; if not bootstrapped, return `false`. Run `checkWeakSubjectivity` with `currentSlot ?? this.nowSlot()`. `fresh` / `expiring_soon` → `importState` and return `true` (remember `expiring_soon` on a field `lastWeakSubjectivityStatus()`). `expired` → do **not** import; remember the error inputs; return `false`.
- `ensureBootstrapped(checkpointRootHex?)`: if already bootstrapped, return. If restore returns `true`, return. If the remembered check is `expired`: explicit `checkpointRootHex` → fetch that bootstrap and persist; else if `weakSubjectivityRecovery === 'quorum_bootstrap'` and `discoverBootstrapWithQuorum()` resolves → `store.clear()` (delete the stale file; add `BeaconLightStore.clear()` as `unlink` of `filePath`, ignore a missing file) then bootstrap from the quorum root; else throw `WeakSubjectivityExpiredError`. If there was no snapshot, keep today's order: explicit checkpoint, then `defaultCheckpointRoot`, then quorum discovery instead of `discoverBootstrapBlockRoot()`.
- `catchUpUpdates(maxCount = 8)`: clamp `maxCount` to `1..8`. Loop: `fetchUpdates(period, maxCount)`, apply, persist when `applied > 0`. Stop when this batch applies `0`, the client's sync-committee period does not advance, or `32` batches ran. `pollOnce` calls `catchUpUpdates(8)` in both places that today pass `4` and `2`.
- Expose `bootstrapProvenance(): 'restored' | 'checkpoint' | 'quorum' | 'single_endpoint' | undefined`.

**`BeaconLightTransport`** ([`transport.ts`](../../beacon-light/src/transport.ts)):

```ts
export class BootstrapQuorumError extends Error {
  readonly attempts: Array<{ endpoint: string; blockRoot?: string; slot?: number; message: string }>
}

export type BootstrapQuorumResult = {
  blockRoot: string
  slot: number
  agreedEndpoints: number
  totalEndpoints: number
  quorumMode: 'quorum' | 'single_endpoint'
}

// BeaconLightTransportOpts — add, do not remove overrideEndpoint
endpoints?: string[] // when non-empty, this list replaces defaultEndpoints
requireQuorum?: boolean // default false

discoverBootstrapWithQuorum(opts?: {
  minAgreement?: number
  maxEpochSkew?: number // default 4
}): Promise<BootstrapQuorumResult>
```

Endpoint list: `endpoints` (validated, replaces defaults) else today's `overrideEndpoint` prepend else `defaultEndpoints`. `discoverBootstrapWithQuorum` fetches `/eth/v1/beacon/light_client/finality_update` from every endpoint with `Promise.allSettled` (own `getJsonFrom(base)`; do not use the sequential `getJson` failover). Honor `timeoutMs` and `MAX_BEACON_RESPONSE_BYTES`. Read `Eth-Consensus-Version` when present.

- Fewer than 2 endpoints and `requireQuorum !== true`: return that one root with `quorumMode: 'single_endpoint'` (or throw `BootstrapQuorumError` if the single fetch fails).
- Fewer than 2 and `requireQuorum === true`: throw `BootstrapQuorumError`.
- `minAgreement` defaults to `2` when at least two endpoints are configured.
- Same slot, two different roots: throw immediately.
- One root shared by `>= minAgreement` endpoints and no same-slot conflict: return `quorum`.
- Otherwise, if every pair of successful slots is within `maxEpochSkew` epochs (`slotsPerEpoch`), pick the lowest slot's root `R_min`. Fetch `/eth/v1/beacon/light_client/bootstrap/<R_min>` from each endpoint that answered finality. Require `bytesToHex(hashTreeRootBeaconBlockHeader(header.beacon)) === R_min` and identical `hashTreeRootSyncCommittee(currentSyncCommittee)` across those bootstraps. Any mismatch throws. If the slot spread is wider than `maxEpochSkew`, throw (do not pick a winner).

Keep `discoverBootstrapBlockRoot()` as the single-endpoint helper. `getJson` / quorum fetches call `assertKnownConsensusForkVersion` when the header or envelope carries a version.

**Proof layout** ([`proofLayout.ts`](../../beacon-light/src/proofLayout.ts)):

```ts
export class UnsupportedConsensusForkError extends Error {
  readonly forkName?: string
  readonly epoch?: number
}

export const KNOWN_CL_PROOF_LAYOUTS: Readonly<Record<string, ProofLayout>>

export function assertKnownConsensusForkVersion(version: string): void
export function proofLayoutForForkName(name: string): ProofLayout
```

`proofLayoutAtEpoch`: resolve `common.beaconLightClient().forks`, take the row with the greatest `epoch <= target` (throw if the list is missing or no row applies), then `proofLayoutForForkName(row.name)`. Delete the open `epoch >= amsterdam` fallthrough. `assertKnownConsensusForkVersion` lowercases and accepts only the keys of `KNOWN_CL_PROOF_LAYOUTS`.

**Wire** ([`wire.ts`](../../beacon-light/src/wire.ts)): `unwrapData` and `parseLightClientUpdatesJson`, when `envelope.version` is a non-empty string, call `assertKnownConsensusForkVersion` before parsing `data`. Absent `version` stays valid.

**Exports** ([`index.ts`](../../beacon-light/src/index.ts)): the constants, three error classes, `checkWeakSubjectivity`, `assertKnownConsensusForkVersion`, `proofLayoutForForkName`, `KNOWN_CL_PROOF_LAYOUTS`. `BootstrapQuorumResult` type too. Regenerates the public API snapshot. One `## Unreleased` changelog line.

**CLI** ([`cli/main.ts`](../../beacon-light/src/cli/main.ts)): construct the runner with `weakSubjectivityRecovery: 'quorum_bootstrap'` (default endpoint lists already have two URLs). `catchUpUpdates(4)` / `(8)` may stay; the new loop is inside the method.

**Tests** (extend existing beacon-light specs; injectable `fetchImpl` + `nowSlot` only):

| Case | Expect |
| --- | --- |
| Ages `0`, `74%`, `75%`, `100%` of `3_150` epochs | `fresh`, `fresh`, `expiring_soon`, `expired` |
| `currentSlot < finalizedSlot` | `fresh`, zero ages |
| Restore inside the window | imports, provenance `restored` |
| Restore expired, recovery `strict`, no checkpoint | throws `WeakSubjectivityExpiredError`, store file unchanged |
| Restore expired, explicit checkpoint | bootstraps that root, provenance `checkpoint` |
| Restore expired, `quorum_bootstrap`, 2/2 match | clears the stale file, provenance `quorum` |
| Catch-up `10` periods behind, mock returns one period per call | more than one `fetchUpdates`, stops at the injected live period, never asks for `count > 8` |
| Mock returns `[]` on the second call | stops, no spin |
| 2/2 identical finality root | `quorum` |
| Roots one epoch apart, bootstrap header + committee match | `quorum` via skew path |
| Same slot, different roots | `BootstrapQuorumError` |
| One configured endpoint | `single_endpoint` |
| `requireQuorum` with one endpoint | `BootstrapQuorumError` |
| `proofLayoutAtEpoch` at Sepolia `electra` / `osaka` / `amsterdam` | Electra, Electra, Amsterdam indices |
| Custom chain whose last fork is `bogota` | `proofLayoutAtEpoch` throws `UnsupportedConsensusForkError` |
| Envelope `version: "capella"` | parses |
| Envelope `version: "bogota"` or header `Eth-Consensus-Version: bogota` | throws |
| Missing version | parses |

Search existing `tryRestoreFromStore` tests. If a fixture slot is more than `3_150` epochs behind `wallClockSlot`, pass `nowSlot` (or `currentSlot`) inside the window. Do not skip the check.

---

### Commit 2 — `@ethereumjs/devp2p`

No production behavior change required for ENR: [`peerFieldsFromEnrPairs`](../../devp2p/src/dns/enrPeerFields.ts) already sets `ethyCapable` whenever the `"ethy"` key is present, and [`peer.ts`](../../devp2p/src/rlpx/peer.ts) already keeps the highest shared `(name, version)`. This commit locks that with tests and proves `updateForkContext` across a real Sepolia timestamp.

**ENR tests** (extend the existing ENR field spec):

- `"ethy"` value empty `Uint8Array(0)` → `ethyCapable === true`
- `"ethy"` value `Uint8Array([0, 1])` → `ethyCapable === true`, no throw
- key absent → not capable
- `ethyCapableFromDiscv4Record` true for both empty and non-empty values

**Capability test** `packages/devp2p/test/rlpx/ethyCapabilityNegotiation.spec.ts`:

Use the smallest existing in-process RLPx pair (see `test/protocol/ethy.spec.ts`). Do not implement `ETHY/1` messages.

- Peer A advertises `ETHY.ethy0` only. Peer B advertises `ethy0` plus a stub `{ name: 'ethy', version: 1, length: 15, constructor }` that extends `Protocol` and does not parse payloads. Negotiated ethy version is `0`.
- Both advertise `0` and `1`. Negotiated version is `1` (one ethy protocol, not both).
- Disconnect after HELLO. Send no `ETHY` payload on version `1`.

**Fork rollover tests:**

- Unit: `DPT.updateForkContext({ timestamp })` on Sepolia from `1761017183` (`osaka`, `0xe2ae4999`) to `1761017184` (`bpo1`, `0x56078a1e`) changes `getForkContext().forkHash` and increments ENR `seq` by `1n`. A second call with the same timestamp does not bump `seq`.
- Worker / loopback: `createThreadedNetwork({ inProcess: true })` started on the pre-`bpo1` timestamp, then `client.updateForkContext({ timestamp: '1761017184' })`. Assert `WorkerTelemetrySnapshot` advertised fork (`advertisedFork` / `discovery` fork fields already filled in [`host.ts`](../../devp2p/src/worker/host.ts) `case 'updateForkContext'`). Dial a second in-process peer after the update and assert its `ETH` `STATUS` fork hash is `0x56078a1e`. No live sockets, no `setTimeout` sleeps (poll the telemetry snapshot).

`updateForkContext` already calls `noteAdvertisedEndpoint`, which bumps `seq` when the fork hash changes. Do not add a second bump.

---

### Commit 3 — `@ethereumjs/ethy`

#### Track A — `packages/ethy/src/net/chainHardfork.ts`

```ts
export function activeHardforkAt(chain: ChainConfig, nowSec?: bigint): string
export function nextScheduledHardfork(
  chain: ChainConfig,
  nowSec?: bigint,
): { name: string; timestamp: bigint } | null
export function commonForBlock(
  chain: ChainConfig,
  blockNumber: bigint,
  timestamp: bigint,
  opts?: { customCrypto?: Common['customCrypto']; fallbackHardfork?: string },
): Common
export function hardforkForHeaderRlp(
  headerRlp: Uint8Array,
  chain: ChainConfig,
  fallbackHardfork: string,
): string

export type HardforkSnapshot = {
  hardfork: string
  forkHash: string
  next: { name: string; timestamp: bigint } | null
  rolloverCount: number
}

export class HardforkTracker {
  constructor(opts: { chain: ChainConfig; nowSec?: bigint; trustWallClock?: boolean })
  currentHardfork(): string
  snapshot(): HardforkSnapshot
  onChange(cb: (prev: HardforkSnapshot, next: HardforkSnapshot) => void): () => void
  evaluate(input?: { nowSec?: bigint; blockNumber?: bigint; timestamp?: bigint }): boolean
  observeVerifiedHeader(blockNumber: bigint, timestamp: bigint, nowSec?: bigint): boolean
}
```

`activeHardfork(chain)` becomes `activeHardforkAt(chain)` with `nowSec = floor(Date.now()/1000)`. `nextScheduledHardfork` walks `hardforks()` and returns the first row whose timestamp is strictly greater than `nowSec`. Rows with no timestamp and no block are ignored.

`commonForBlock`: if `timestamp === 0n`, `new Common({ chain, hardfork: fallbackHardfork, customCrypto })`. Otherwise `setHardforkBy({ blockNumber, timestamp })` on a fresh `Common`. Cache key `` `${chainId}:${hardfork}` ``, max 8, each entry's `customCrypto.keccak256` is `ethyKeccak256` unless the caller passed `customCrypto`.

`evaluate` / `observeVerifiedHeader`:

- Candidate from the header timestamp when `timestamp > 0n`, else from `nowSec`.
- With `trustWallClock !== true` and a stored verified timestamp `T`, ignore a wall-clock candidate whose timestamp is `> T + 60`.
- Let `nextIndex` be the schedule index. If `nextIndex < currentIndex`, return `false`.
- If the name is unchanged, return `false`.
- Else store the new snapshot, `rolloverCount += 1`, notify, return `true`.
- `observeVerifiedHeader` records `T = max(T, timestamp)` even when the fork name does not change, then calls `evaluate`.

**Boot** ([`createEthyNode.ts`](../src/core/createEthyNode.ts)):

1. When `!demo`, `ensureDataDirSchema` (Track C) **before** `SnapPivotStore.open`. Pass `fresh: opts.fresh === true`. A thrown `UnsupportedDataDirVersionError` must leave every file byte-identical.
2. `const tracker = new HardforkTracker({ chain })`. Put it on the returned `EthyNode`.
3. Build the shared `Common` with `tracker.currentHardfork()` and the existing `ethyKeccak256`.
4. `PeerBookStore.open({ expectedForkHash: tracker.snapshot().forkHash })`.
5. Pass `tracker` into the block window, economy, sandbox, and (via the coordinator) the streamer. They keep a `hardforkSource: () => tracker.currentHardfork()`.

**Verified head** ([`blockBundle.ts`](../src/sync/blockBundle.ts) `finalizeBlockBundle`, and the historical batch path in [`balBatch.ts`](../src/sync/balBatch.ts)): after `verifyBundleRoots` succeeds, `tracker.observeVerifiedHeader(peeked.number, peeked.timestamp)`.

**Per-block call sites** (fallback string only on peek miss): `verifyBundleRoots.ts`, `formatBlock.ts`, `formatReceipt.ts`, `blockWindowStore.ts`, `economy/decodeBundle.ts`, `economy` header helpers, `balSync.ts` / `applyBlockBal`. [`ethySwarmSync.ts`](../src/sync/ethySwarmSync.ts) stops calling `activeHardfork(chain)` at construction; the serve/verify path that has a header peeks it, and the live path uses `hardforkSource`.

**RPC** ([`rpc/methods.ts`](../src/rpc/methods.ts), [`rpc/server.ts`](../src/rpc/server.ts)): `eth_getBlock*`, `eth_getTransaction*`, `eth_getTransactionReceipt`, `eth_getLogs` build `Common` from the stored block header. `eth_sendRawTransaction` and `eth_call` / `eth_estimateGas` with an empty window use `hardforkSource()`. A window hit uses that block's header.

**Rollover wiring** ([`peerCoordinator.ts`](../src/net/peerCoordinator.ts)), registered once the threaded client exists:

```ts
tracker.onChange((prev, next) => {
  spine.activeHardfork = next.hardfork
  spine.activeForkHash = next.forkHash
  spine.nextHardforkName = next.next?.name
  spine.nextHardforkTimestamp = next.next?.timestamp
  spine.forkRolloverCount = next.rolloverCount
  common.setHardfork(next.hardfork)
  peerBook.updateExpectedForkHash(next.forkHash)
  client.updateForkContext({ hardfork: next.hardfork, timestamp: next.next?.timestamp })
  notices.post({
    key: 'hardfork-rollover',
    level: 'info',
    text: `Hardfork rollover: ${prev.hardfork} → ${next.hardfork} (${next.forkHash})`,
  })
  recordDiagnostic(spine, { subsystem: 'p2p', severity: 'info', message: /* same text */ })
})
```

Wrap each step so a throw in `updateForkContext` still leaves spine, `Common`, and the peer book updated. Start a `12_000` ms timer that does not keep the process alive and calls `tracker.evaluate({ nowSec })`. Clear it on coordinator stop. Initialize the four spine fields at boot (counter `0`) so `/diagnose` is right before the first rollover.

`updateForkContext` is typed with optional `blockNumber` / `timestamp` / `hardfork` ([`ForkContextUpdate`](../../devp2p/src/types.ts)). Pass `hardfork` plus the verified header timestamp when the rollover was caused by a header (`observeVerifiedHeader` should stash that timestamp on the snapshot as `triggeredAt?: bigint`). Passing only `hardfork` is enough for `setHardfork`; include `timestamp` when known so devp2p `setHardforkBy` agrees if `hardfork` is omitted by a future caller. This plan always passes `hardfork`.

**Peer book** ([`peerBook.ts`](../src/persist/peerBook.ts)): `expectedForkHash` stays a public getter. `updateExpectedForkHash(forkHash: string)` no-ops when equal; otherwise rewrites matching rows and `schedulePersist()`.

**Rendezvous** ([`cli/rendezvous.ts`](../src/cli/rendezvous.ts)): `new HardforkTracker({ chain, trustWallClock: true })`. Construct the threaded client with `tracker.currentHardfork()`. Same `onChange` → `client.updateForkContext` and the `12_000` ms timer. No state manager, no peer book, no snap store.

**`cli/main.ts`:** delete the boot-frozen `activeHardfork` local. The node owns the tracker.

**Observability:** [`spine/types.ts`](../src/spine/types.ts) gains optional `activeHardfork`, `activeForkHash`, `nextHardforkName`, `nextHardforkTimestamp`, `forkRolloverCount`. [`tools/diagnose.ts`](../src/tools/diagnose.ts) `ethyOverviewWidget` summary rows: `Hardfork` (`name (hash)`), `Next fork` (`name` + UTC timestamp, or `—`). [`peersTableWidget`](../src/tools/diagnose.ts) debug section `Fork` with the same two lines plus `Rollovers`. Do not edit cockpit row counts.

#### Track B — Ethy CL

**CLI** ([`cli/args.ts`](../src/cli/args.ts)):

- `--cl-checkpoint <0x + 64 hex>`. Reject any other shape at parse time (usage error, same style as other flags).
- `--beacon-url <url>` repeatable, or one flag with comma-separated URLs. Trim, drop empties, require at least a valid URL shape (`https:`, or `http:` only for loopback — `validateBeaconEndpoint` at tracker start, not a new parser).

Thread both into `startConsensusTracker`.

**`ConsensusTrackerOpts`:** `checkpointRootHex?: string`, `beaconEndpoints?: string[]`.

**Runner options from Ethy:**

- `endpoints: beaconEndpoints` when the flag is set (replaces defaults).
- `weakSubjectivityRecovery: beaconEndpoints === undefined || beaconEndpoints.length >= 2 ? 'quorum_bootstrap' : 'strict'`.
- `ensureBootstrapped(checkpointRootHex)`.

**Spine** ([`spine/types.ts`](../src/spine/types.ts)): extend `clStatus` with `'ws_expired' | 'unsupported_fork'`. Add `clBootstrapSource?: 'restored' | 'checkpoint' | 'quorum' | 'single_endpoint'` and `clStatusReason?: string`.

**`startConsensusTracker` catch** (boot and the poll loop):

| Error | Spine | Loop | EL sync |
| --- | --- | --- | --- |
| `WeakSubjectivityExpiredError` | `ws_expired`, `clStatusReason` | stop CL polling | untouched |
| `UnsupportedConsensusForkError` | `unsupported_fork`, `clStatusReason` | stop CL polling | untouched |
| anything else | today's `p2p_only` | stop | untouched |

Notice keys `cl-ws-expired` and `cl-unsupported-fork`, level `warn`. Expired text: `Persisted CL checkpoint expired (>14d). Pass --cl-checkpoint <root> or reconnect >=2 Beacon endpoints to re-bootstrap.` Unknown-fork text includes `error.message` (upgrade Ethy). Do not overwrite `mismatch` with `verified` inside `syncSpineFromClient` when status is `ws_expired` or `unsupported_fork` (same guard `mismatch` already has).

On success, set `spine.clBootstrapSource = runner.bootstrapProvenance()`. If `lastWeakSubjectivityStatus() === 'expiring_soon'`, one info notice (`cl-ws-expiring`); leave `clStatus` as `syncing` / `verified`.

[`tools/clTools.ts`](../src/tools/clTools.ts): show `clStatusReason` and `clBootstrapSource`. `assistantComment` for `ws_expired` and `unsupported_fork` repeats the notice text in one line. [`tui/headerClock.ts`](../src/tui/headerClock.ts) stays bright only for `verified` (the new statuses do not brighten the slot). [`tui/cockpit.ts`](../src/tui/cockpit.ts) `clBadge` already maps `verified` and `p2p_only`; add `CL expired` and `CL upgrade` on that same string so the existing head line shows the failure. Do not add a cockpit row.

#### Track C — `packages/ethy/src/persist/dataDirMeta.ts`

```ts
export const ETHY_DATA_FORMAT_VERSION = 3

export type DataDirSubsystemVersions = {
  snapStore: number
  trieStore: number
  balTail: number
  dirtyOverlay: number
  beaconLight: number
  userConfig: number
}

export type DataDirMeta = {
  schema: 2
  formatVersion: 3
  clientVersion: string
  network: string
  createdAt: string
  updatedAt: string
  subsystems: DataDirSubsystemVersions
}

export class UnsupportedDataDirVersionError extends Error {
  readonly found: number
  readonly supported: number
}

export type EnsureDataDirResult = {
  action: 'created' | 'migrated_legacy' | 'unchanged' | 'rebuilt' | 'fresh_override'
  rebuiltSubsystems: Array<'tries' | 'balTail' | 'dirtyOverlay'>
}

export function ensureDataDirSchema(
  dataDir: string,
  opts: { network: string; clientVersion: string; fresh?: boolean },
): EnsureDataDirResult
```

Baselines written on create: `{ snapStore: 2, trieStore: 2, balTail: 1, dirtyOverlay: 1, beaconLight: 1, userConfig: 1 }`. `clientVersion` from `getEthyClientVersion()`.

| On-disk file | Action |
| --- | --- |
| Missing | Write v3 atomically. `created`. Do not touch other files |
| `{ schema: 1 \| 2 }` and no `formatVersion` | Rewrite to v3, preserve `createdAt` if a string was already there, else set both timestamps. `migrated_legacy`, `rebuiltSubsystems: []`. Leave `node-key.txt`, `config.json`, `peers.json`, `cl/`, `dossiers/`, `networks/` bytes alone |
| `formatVersion === 3` and a derived subsystem `<` baseline | Delete only that cache: `networks/<net>/tries/`, every `bal-tail` directory under `networks/<net>/`, or `networks/<net>/dirty-overlay.jsonl`. Then bump those subsystem numbers. `rebuilt`. Never delete `accounts/`, `code/`, `storage/`, `peers.json`, `cl/`, `dossiers/`, `node-key.txt`, `config.json` |
| `formatVersion > 3` and `fresh !== true` | Throw. No `tmp` file, no other write |
| `formatVersion > 3` and `fresh === true` | Rewrite meta to v3, delete `tries/`, `bal-tail/`, `dirty-overlay.jsonl`, and pivot dirs the way `--fresh` already discards pivots. Keep identity files listed above. `fresh_override` |
| `formatVersion === 3` and subsystems current | `unchanged` (still refresh `updatedAt` only when something else changed — do not rewrite on every boot) |
| `schema` present and not `1` or `2` | Throw `UnsupportedDataDirVersionError` without writing |

**`SnapPivotStore.ensureMeta`:** if `meta.json` exists and `schema` is `1` or `2`, return without writing. If it is missing, write `{ schema: 2 }` only (store-only tests). Never round-trip the rich file through a `{ schema }` type.

**`userConfig.ts`:**

```ts
export const CURRENT_USER_CONFIG_SCHEMA = 1

export type UserConfigLoad =
  | { status: 'absent' }
  | { status: 'malformed' }
  | { status: 'ok'; config: EthyUserConfig }
  | { status: 'legacy_migrated'; config: EthyUserConfig }
  | { status: 'incompatible'; schemaVersion: number }

export function loadUserConfig(dataDir?: string): UserConfigLoad
```

`readUserConfig` stays `EthyUserConfig | undefined` and returns a config only for `ok` and `legacy_migrated`. A valid object with no `schemaVersion` and a parseable `ai` and/or integer `custodyCount` is `legacy_migrated`. Anything else that is not schema `1` is `malformed` (return `undefined`, do not invent an empty config). `schemaVersion > 1` is `incompatible`.

`mergeUserConfig` returns `{ written: boolean; warning?: string }`. On `incompatible`, write nothing and return a warning that names the on-disk version and `CURRENT_USER_CONFIG_SCHEMA`. On `legacy_migrated`, copy to `config.json.bak` when that bak does not already exist, then write schema `1`. Boot calls `mergeUserConfig` / the load helper and `recordDiagnostic` on `warning`. No `console.log`.

**`/diagnose`:** one summary row `Data format` — `v3` plus `migrated` / `rebuilt: tries` / `fresh override` when `ensureDataDirSchema` did not return `unchanged` or `created`. Stash the result on the spine (`dataFormatLabel?: string`) in `createEthyNode`.

#### Track D — spec text (protocols repo, after commit 2)

In [`protocols/devp2p/ETHY-0-SPEC.md`](../../../../protocols/devp2p/ETHY-0-SPEC.md):

- Status row: `v0.4.4`. Say wire `0x00`–`0x0e` is unchanged versus `v0.4.3`.
- New subsection **Hardfork Rollover & Forward Wire Evolution (`ETHY/0` → `ETHY/1`)**:
  - An `ETHY/0` session stays up across an EL timestamp hardfork. Custody roots and BALs follow that block's EL rules. EIP-2124 `forkHash` and the EIP-868 ENR `eth` entry roll on the `ETH` subprotocol, not in an `ETHY` message.
  - A future breaking state or BAL encoding (binary trie / verkle) is advertised as `["ethy", 1]` next to `["ethy", 0]`. RLPx keeps the highest shared version. An `ETHY/0`-only peer still completes `ethy/0`.
  - ENR key `"ethy"` means "speaks ETHY". Empty `0x` is `ETHY/0`. A longer compact value (version bytes) is still capable. Receivers must not disconnect because the value is longer than they parse.

#### Track E — ethy tests

**`packages/ethy/test/hardforkRollover.spec.ts`** (Sepolia chain config, injected `nowSec`, no timers):

| Case | Expect |
| --- | --- |
| `evaluate` at `1761017183` then `1761017184` | `osaka` → `bpo1`, counter `1`, one listener call, fork hash `0x56078a1e` |
| Second `evaluate` at the same second | counter stays `1` |
| `evaluate` backwards after `bpo1` | stays `bpo1` |
| Verified header at osaka timestamp, `nowSec` a day past `amsterdam` | stays `osaka` (lead cap) |
| `trustWallClock: true` at `1791294816` | `amsterdam`, hash `0x6c1d9423` |
| `nextScheduledHardfork` at `1761017183` | `{ name: 'bpo1', timestamp: 1761017184n }` |
| `nextScheduledHardfork` after the last dated fork | `null` |
| `commonForBlock` timestamp `0n` | fallback name, no throw |
| `hardforkForHeaderRlp` on a header peeked from a real RLP fixture one second before and one second after `bpo1` | `osaka` then `bpo1` |
| `verifyBundleRoots` on those two headers in one process | each resolves its own fork (mock or minimal RLP that `peekBlockHeaderRlp` accepts; do not require a full consensus body if the fork choice can be asserted via `hardforkForHeaderRlp` plus one `verifyBundleRoots` call that fails closed on a bad body — the fork assertion is the point) |
| `RpcBlockWindowStore.noteBundle` / `formatRpcBlock` / `formatRpcReceipt` | use the header fork, not a boot string passed as `osaka` while the header timestamp is `amsterdam` |
| `PeerBookStore.updateExpectedForkHash` | rows stamped `0xe2ae4999` become `0x56078a1e`; a row with `0xdead` is left for `pruneOnStart` to drop |
| Rendezvous tracker `trustWallClock` | `onChange` recorded fork matches `amsterdam` when `nowSec` crosses `1791294816` (call the tracker; do not boot the full seed) |

**`packages/ethy/test/clSync.spec.ts`** (existing file if present, else new; mock `fetchImpl`):

- Expired store + no checkpoint + one `--beacon-url` → spine `ws_expired`, reason set, EL phase object untouched (construct the tracker against a temp dir; do not start peer coordinator).
- Expired store + `--cl-checkpoint` → provenance `checkpoint`, not `ws_expired`.
- `UnsupportedConsensusForkError` from the mock (or a Common whose beacon fork list ends in `bogota`, if the tracker builds `Common` from the network config — inject by throwing from `fetchImpl` is not enough; export is the class, so a small test double that rejects `ensureBootstrapped` is the wrong layer). Prefer a temp-dir runner test that uses `beaconEndpoints` pointing at a mock which returns `version: "bogota"` and assert `unsupported_fork`.
- Two mock endpoints, same finality root → `clBootstrapSource === 'quorum'`.
- `expiring_soon` posts one notice and does not set `ws_expired`.

**`packages/ethy/test/dataDirMeta.spec.ts`** (`fs.mkdtempSync`):

- Empty dir → `created`, file has `schema: 2` and `formatVersion: 3`.
- `{ schema: 2 }` plus a sibling `node-key.txt` and `networks/sepolia/peers.json` → `migrated_legacy`, those files unchanged, `tries/` left in place.
- `{ schema: 2, formatVersion: 4 }` → throws, file bytes equal, no `.tmp` left behind.
- Same file with `fresh: true` → `fresh_override`, meta is v3, `node-key.txt` still there.
- v3 with `subsystems.trieStore: 1` and a `networks/sepolia/tries/keep.txt` → directory removed, `peers.json` remains, result lists `tries`.
- `SnapPivotStore.open` on a rich meta does not shrink the file back to `{ schema: 2 }`.
- `config.json` `schemaVersion: 2` → `loadUserConfig` `incompatible`, `mergeUserConfig` `written: false`, file bytes equal.
- `config.json` without `schemaVersion` but with `custodyCount: 2` → `legacy_migrated`, bak written once, second merge does not duplicate the bak.

**Args:** `parseEthyArgs` accepts `--cl-checkpoint 0x` + 64 hex and repeated `--beacon-url`; rejects `0x1234` and an empty `--beacon-url`.

---

### Implementer gates

Per package, in order: `npm run tsc`, `npm test`, Biome, `npm run spellcheck`. After commit 1, `node --test scripts/public-api-snapshot.spec.mjs` (beacon-light snapshot). Ethy tests stay offline (temp dirs, injected clock, mock `fetch`). No new runtime dependency. Do not start a consensus-fixture download.

### Acceptance mapping

| Criterion | Where it is proved |
| --- | --- |
| Track A | `hardforkRollover.spec.ts` + devp2p fork-context spec + peer-book hash rewrite |
| Track B | beacon-light quorum / expiry / `bogota` specs + `clSync.spec.ts` |
| Track C | `dataDirMeta.spec.ts` |
| Track D | ENR + capability specs + `ETHY-0-SPEC.md` `v0.4.4` |
| Track E | the suites above; zero live REST, zero public P2P, zero wall-clock sleeps |

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

- **Commits (dependency order):** `beacon-light` (`65aed4fb6`), `devp2p` (`dcc4fd412`), `ethy` (this branch), `protocols` `ETHY-0-SPEC.md` `v0.4.4`.
- **Track A:** `HardforkTracker` + coordinator rollover (`updateForkContext`, peer-book hash rewrite, economy `setHardfork`, spine fields, 12s wall-clock tick, rendezvous `trustWallClock`). Per-header paths wired in `verifyBundleRoots`, `blockBundle`, `economyDataManager`, `blockWindowStore`. **Gap:** `ethySwarmSync.ts` line ~1225 still resolves boot hardfork; RPC `formatBlock` / `formatReceipt` / txpool not re-audited in this pass (live RPC head uses tracker; historical window uses per-header store path).
- **Track B (Ethy):** `--cl-checkpoint`, `--beacon-url`, `recordConsensusBootstrapFailure`, spine `ws_expired` / `unsupported_fork`, `clTools` + cockpit badges. Library quorum/WS in `beacon-light` (commit 1).
- **Track C:** `dataDirMeta.ts` + `ensureDataDirSchema` at node boot; `userConfig` merge guard for newer `schemaVersion` (full `loadUserConfig` / `config.json.bak` legacy migrate not implemented).
- **Track D:** Spec subsection `4.2.1` + status `v0.4.4` in `protocols` repo.
- **Tests:** `hardforkRollover.spec.ts`, `dataDirMeta.spec.ts`, extended `clSync.spec.ts` + `args.spec.ts`; full `packages/ethy` `npm test` green.
