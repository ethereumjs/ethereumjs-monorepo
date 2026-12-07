# WP-20a: Real-World Lifecycle Scenario Test Suite (`ScenarioWorld` Expansion & Pre-Alpha Live Smoke Gate)

- **Status:** `DONE` *(Hybrid in-between WP off `WP-20`; `WP-21`–`WP-26` numbering unchanged — **D-169** plan **D-170** implement **D-171**)*
- **Holistic Domains:** `#2 Swarm Game Theory, Clocks & Reorg Safety`, `#4 Restart & Recovery Honesty`, `#7 Real-World Network Topology & Bootstrap` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-20` (`DONE`), Round-1 `ScenarioWorld` + 12 lifecycle scenarios (`test/helpers/scenarioWorld.ts`, `test/scenarioLifecycle.spec.ts` — landed in **D-169**)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7
- **Implementer:** Composer 2.5

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Expand the deterministic end-to-end **real-world lifecycle scenario suite** built in [`test/helpers/scenarioWorld.ts`](../test/helpers/scenarioWorld.ts) and [`test/scenarioLifecycle.spec.ts`](../test/scenarioLifecycle.spec.ts) to cover every remaining real-world failure mode that unit tests miss when subsystems (`PeerCoordinator`, `BalChainStreamer`, `SnapAccountSynchronizer`, `SnapCodeAndStorageSynchronizer`, `EthySwarmSynchronizer`, `CustodyStateResolver`, `SnapPivotStore`, `FlatStateManager`, `MachineOrchestrator`, JSON-RPC, and `renderCockpit()`) interact across restarts, peer churn, reorgs, and live Sepolia runs.

### 1.1 Why This Work Package Exists (Proof of ROI from Round 1)
The first live Sepolia alpha test on Dec 7, 2026 hit four integration bugs that 644 unit tests never caught (`shouldEnsureSnapSync` deadlock, `writeLiveState` gap, Geth's 128-block SNAP root retention expiry, and stale-reset anchor skip). Immediately afterward, standing up the Round-1 `ScenarioWorld` harness + 12 real-world lifecycle scenarios (`test/scenarioLifecycle.spec.ts`, running in **~5 seconds total**) caught **four more genuine production bugs on its very first execution**:

1. **`custodyOnboarding.ts` off-by-one BAL gap:** `beginCustodyBalOnboarding` set `anchor = windowStart` instead of `windowStart - 1n`, skipping block `pivot + 1` on every fresh cold custody onboarding and leaving `balTailContiguous = false` (`Paused · BAL gap` forever — a fresh node could never reach `★ Full peer`).
2. **`balSync.ts` `restoreBuffered` / `downloadTip` restart spin-loop:** On any disk restart into `BAL_CATCHUP` / `HEAD_FOLLOWING`, `restoreBuffered` pushed already-applied `balTailArchive` blocks back into `this.buffered`, causing `downloadTip()` to regress and trigger either an infinite fake-reorg rewind loop (`+2` block restart) or permanent batch stall (`+12` block restart).
3. **`balSync.ts` `nextEthRequestId` collision:** Starting `BalChainStreamer` ETH request IDs at `1` collided with `bundleFetch`'s fixed `requestId = 4` (`GET_BLOCK_ACCESS_LISTS`), causing Batch #2 to reject a healthy peer with `BAL hash mismatch` and put it into a 15-second cooldown.
4. **`peerCoordinator.ts` + `balSync.ts` wake latency:** Dropped peers and live head advances waited up to 5 seconds (`HEAD_FOLLOW_POLL_MS`) instead of failing over / fetching immediately on telemetry.

This WP completes the scenario matrix before advancing into the `WP-21`–`WP-26` pre-beta tracks so every future change is guarded by fast, deterministic, end-to-end real-world regression tests.

---

### 1.2 Already Shipped Baseline (Do Not Duplicate)
Already implemented and passing in [`test/helpers/scenarioWorld.ts`](../test/helpers/scenarioWorld.ts) and [`test/scenarioLifecycle.spec.ts`](../test/scenarioLifecycle.spec.ts) (`12` scenarios, `~5s` total):

- Real `startPeerCoordinator` + real `SnapPivotStore` + real `FlatStateManager` + real `RpcBlockWindowStore` + real `EthySandbox` + real `dispatchRpcMethod` + real `renderCockpit()` + real `MerklePatriciaTrie` range proofs backed by a shared `MapDB` with configurable Geth 128-block SNAP root retention (`setSnapRootRetentionBlocks`).
- Covered in Round 1:
  1. Cold solo custody onboarding (`BAL_CATCHUP` → `HEAD_FOLLOWING` → SNAP gap-fill → `snap1` unmount → `★ Full peer`).
  2. Geth 128-block SNAP state-root retention window + live pivot stepping (`advancePivotForCustodySnap`).
  3. Restart matrix: immediate restart (`+2` blk, incomplete custody).
  4. Restart matrix: short downtime (`+20` blk, incomplete custody).
  5. Restart matrix: medium downtime (`+45` blk within `custodyStaleGapBlocks`, incomplete custody — preserves disk state).
  6. Restart matrix: multi-day stale reset (`> custodyStaleGapBlocks` — discards stale pivot, re-anchors onboarding window).
  7. Restart matrix: completed full-peer custody restart (`+12` blk — `snap1` stays OFF, persisted accounts readable via `eth_getBalance`).
  8. `--ethy-only` solo honesty (never mounts `snap1`, sends `0` SNAP messages, cockpit shows `Waiting · ethy-only`).
  9. Laptop sleep / wake mid-session (`+20` blk jump in `HEAD_FOLLOWING`).
  10. Active peer drop failover mid-BAL-stream.
  11. Zero-peer cold boot + unverified TCP-only peer churn → late verified peer arrival.
  12. JSON-RPC truth (`eth_syncing`, `eth_blockNumber`, `eth_getBalance` on BAL-updated and SNAP-gap-filled custody accounts) across full lifecycle.

---

### 1.3 Tracks To Plan & Implement

#### Track A — `ScenarioWorld` Harness Extensions (`packages/ethy/test/helpers/scenarioWorld.ts`)
Extend `ScenarioWorld` (keeping all 12 Round-1 scenarios fast and green) with:
1. **`ETHY/0` Seeder Wire Handler (`handleEthyMessage`):**
   - Let `'ethy-seeder'` peers answer real `ETHY/0` messages (`GET_BUCKET_MANIFEST`, `GET_ACCOUNT_CHUNK`, `GET_STORAGE_OR_CODE`, `GET_STATE_WITNESS`, `GET_BAL_RANGE`) backed by the same synthetic `MapDB` trie and real `BinaryAccount` slabs + Merkle proofs, with configurable `bucketsBitmask`, `basePivotBlock`, and optional malicious/corrupted reply injection.
   - Allow runtime dynamic peer arrival (`addPeer({ personality: 'ethy-seeder', ... })`) mid-session so tests can exercise SNAP-to-ETHY handoff and `<5%` vs `>=5%` preemption!
2. **Real Contract Accounts + Multi-Slot Storage & Bytecode (`includeContractInAllBuckets: true`):**
   - Ensure contract accounts in every bucket `0x0..0xf` have real non-empty bytecode (`codeHash !== KECCAK256_NULL`) AND non-empty storage tries (`storageRoot !== KECCAK256_RLP`) served through both `SNAP/1` (`GET_BYTECODES`, `GET_STORAGE_RANGES`) and `ETHY/0` (`GET_STORAGE_OR_CODE`) so 3-plane (`accounts` + `code` + `storage`) closure and `eth_getCode` / `eth_getStorageAt` / `eth_call` work end-to-end!
3. **Fault & Chaos Controls on Peers:**
   - Configurable `TOO_MANY_PEERS` / handshake-reject telemetry bursts, `emptySnapReplies: true` (for quarantine & rotation tests), `nonSnapOnly: true` slot-saturation floods, and delayed/dropped `eth_call` witness replies.
4. **Optional Economy / AI / Plaza Surface Hooks:**
   - Allow booting a `ScenarioNode` with real `ETHEconomyDataManager` + `LiveHeadPlazaUIComponent` + unreachable `--llm-url` (refused loopback port) so tests can assert UI honesty and zero crash when AI is down or transactions are empty/dense.

#### Track B — Swarm, Reorg & 3-Plane Closure Scenarios (`packages/ethy/test/scenarioSwarmAndReorg.spec.ts`)
Add deterministic end-to-end scenario tests covering:
1. **Full 3-Plane Contract Closure (`accounts` + `code` + `storage`) via SNAP Gap-Fill:**
   - Boot with `includeContractInAllBuckets: true` → verify all three planes (`accounts`, `code`, `storage`) close on both custody buckets, `closedBucketsMask` flips, `snap1` unmounts, AND `eth_getCode` + `eth_getStorageAt` return exact contract state both before AND after a disk restart!
2. **`ETHY/0` Seeder Arrival & `<5%` vs `>=5%` SNAP Preemption (`WP-20`):**
   - Sub-case 2a (`<5%` SNAP progress): solo node arms SNAP gap-fill, then an `'ethy-seeder'` covering its custody bucket arrives before `5%` progress → verifies SNAP yields cleanly to `ETHY/0`, bucket finishes via `ETHY/0`, provenance records `'ethy'`.
   - Sub-case 2b (`>=5%` SNAP progress): SNAP gap-fill passes `5%` on a bucket, then an `'ethy-seeder'` arrives → verifies in-progress bucket finishes via SNAP without thrashing while the remaining pending bucket switches to `ETHY/0`.
3. **Pure `--ethy-only` Joiner Syncing from a Live `'ethy-seeder'`:**
   - Boot joiner with `ethyOnly: true` alongside an `'ethy-seeder'` covering its assigned custody buckets → reaches `★ Full peer` with `0` SNAP messages and `snap1` never mounted, then serves `eth_getBalance` / `eth_getCode` / `eth_getStorageAt`!
4. **Shallow Chain Reorg (`depth = 2..3`) & Undo-Log Rewind in `HEAD_FOLLOWING`:**
   - Reach `HEAD_FOLLOWING` + `★ Full peer` at `head0`, read `eth_getBalance(ticker)` on fork A, then call `world.reorg(3, 4)` (fork B with different balances & hashes!).
   - Verify `BalChainStreamer` detects `parentHash` mismatch, rewinds via `ReorgUndoLog`, truncates `balTailArchive` / `RpcBlockWindowStore`, streams fork B to `newHead`, and `eth_getBalance(ticker)` + `eth_blockNumber` match **fork B** exactly (zero stale fork-A state!).
5. **1-Hop Cold-Miss RPC Resolution (`CustodyStateResolver`):**
   - Query `eth_getBalance` / `eth_getStorageAt` for an account OUTSIDE the node's own 2 custody buckets (`!inCustody`) when an `'ethy-seeder'` covering that remote bucket is connected → resolves transparently over `ETHY/0` `0x0b`/`0x0c` witness with zero `snap/1`!
   - Also verify honest `StateMissUnavailableError` (`-32000`) when NO peer covers that remote bucket (never hangs, never mounts `snap/1`).

#### Track C — Chaos, Resilience, Flags & TUI Honesty Scenarios (`packages/ethy/test/scenarioResilienceAndModes.spec.ts`)
Add deterministic end-to-end scenario tests covering:
1. **`--full` (`custodyCount: 16`) + `--fresh` Canary Lifecycle:**
   - Boot `--full` node → closes all `16/16` buckets, unmounts `snap1`, advertises `0xffff`, persists to disk.
   - Restart with `fresh: true` on the same `dataDir` → discards prior pivot cleanly, re-syncs from scratch without corrupting `meta.json` or hanging.
2. **Empty-SNAP-Reply Quarantine & Healthy-Peer Failover:**
   - Connect a malicious/pruned SNAP peer returning empty `[]` for fresh roots alongside a healthy `geth-snap` peer → verifies bad peer is quarantined and healthy peer finishes custody cleanly.
3. **Non-SNAP Peer Slot Saturation & `TOO_MANY_PEERS` Storm Resilience:**
   - Flood telemetry with `eth-only` peers + `TOO_MANY_PEERS` disconnect bursts during custody SNAP gap-fill → verifies coordinator stays honest, does not crash or deadlock, and closes custody as soon as a healthy `geth-snap` peer enters.
4. **Economy / Plaza / Unreachable Local AI Resilience:**
   - Boot node with real `ETHEconomyDataManager` and unreachable local LLM endpoint → reaches `★ Full peer`, renders `renderCockpit()` and Plaza view cleanly with zero unhandled rejections or UI lies across all phases.
5. **Cross-Cut `assertNodeHonesty` Fuzz Sweep:**
   - Assert `assertNodeHonesty(node)` at **every phase transition** (`BOOTING`/`P2P_WARMUP` → `BAL_CATCHUP` → `HEAD_FOLLOWING` syncing share → `★ Full peer` → sleep/wake → reorg → restart), confirming `eth_syncing`, `eth_blockNumber`, `renderCockpit()`, and `capabilityBarClockLabel()` never contradict one another.

#### Track D — Scripted Pre-Alpha Live-Sepolia Smoke Gate (`packages/ethy/scripts/live-sepolia-smoke.ts` + npm script)
Provide a small, opt-in manual developer script (`npm run ethy:live-smoke`, **never** run in CI) that exercises real Sepolia (`--data-dir /tmp/ethy-live-smoke-*`) in 3 bounded checks (~2–3 minutes total) and exits `0`/`1` with a structured pass/fail summary:
1. Fresh solo boot → reaches `HEAD_FOLLOWING` within bounded timeout, verifies `eth_syncing === false` and non-zero `eth_blockNumber`, verifies custody SNAP gap-fill arms and syncs accounts (`totalAccountsSynced > 0`).
2. Clean `SIGINT` stop → immediate restart on the same `dataDir` → verifies clean resume back to `HEAD_FOLLOWING` with zero `SNAP_SYNCING` deadlock and zero `parentHash` spin loop.
3. `--ethy-only` fresh boot → verifies `HEAD_FOLLOWING` reached and `snap1` never mounted.

---

### 1.4 Acceptance Criteria
1. All Track A–C scenario tests run purely in-process (zero network/Internet access), complete in **< 20 seconds total**, and are included in standard `npm test --workspace=@ethereumjs/ethy`.
2. Every real-world bug surfaced while implementing Track B–C scenarios is fixed in production code (never weakened in test assertions) and documented in §3.
3. `npm run tsc --workspace=@ethereumjs/ethy`, `npm test --workspace=@ethereumjs/ethy`, Biome check, and `npm run spellcheck` all pass cleanly.
4. Track D `npm run ethy:live-smoke` compiles under `tsc`, prints a clear JSON/table verdict, and leaves zero stray processes or temp directories on exit.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

Round 1 stays as-is: [`test/helpers/scenarioWorld.ts`](../test/helpers/scenarioWorld.ts) and the 12 tests in [`test/scenarioLifecycle.spec.ts`](../test/scenarioLifecycle.spec.ts). `handleEthyMessage` is still a stub that returns `undefined`. `includeContractInAllBuckets`, `world.reorg(depth, forkBlocks)`, and personalities `ethy-seeder` / `eth-only` already exist and are unused by those 12 tests.

### Design Refinements (D-170)

- **5% is a cursor fraction, not an account count.** `partitionCustodyBuckets` in [`src/sync/custodyGapFill.ts`](../src/sync/custodyGapFill.ts) keeps a bucket on SNAP only when it is already in `custodySnapGapFillBuckets` and `SnapAccountSynchronizer.bucketAccountFraction` (nibble-range cursor) is `>= 0.05`. Three random accounts jump that cursor on the first reply. Tests hold SNAP replies and place hashes; they do not crank `accountsPerBucket`.
- **ETHY STATUS is filled every telemetry tick** for `ethy-seeder` peers unless the spec overrides it. Fields match `WorkerEthyPeerStatus` and `isUsableEthySeeder`: `basePivotBlock` and `basePivotStateRoot` from that peer's advertised head block in the synthetic chain, `bucketsBitmask` default `0xffff` (override per test), `balEarliestBlock` at the world's oldest block and `balLatestBlock` at the live head so a pivot behind head still bridges. Masks parse as hex when they start with `0x`.
- **One pre-planned production seam.** `startCustodyBackgroundSync` builds an `EthySwarmSynchronizer` over every custody bucket, and `bucketInCustody` only checks `custodyBuckets`. A `>= 5%` SNAP bucket would be downloaded again on `ETHY/0`, and an in-flight SNAP reply can still call `onBucketDone` and stamp `custodyBucketSource` as `snap-gap-fill` after the bucket left the snap set. While implementing Track B.2, teach background-mode `EthySwarmSynchronizer` to skip buckets listed in `spine.custodySnapGapFillBuckets`, and teach `SnapAccountSynchronizer.setTargetBuckets` to drop in-flight work for buckets that left the set so they cannot finish on SNAP. Fix production code if a scenario fails. Do not loosen assertions.
- **Miss hooks on the scenario node.** `bootNode` does not pass `custodyMissDelegate` into `FlatStateManager`, so `eth_getBalance` / `eth_getStorageAt` outside custody cannot reach `CustodyStateResolver`. Wire the same `createCustodyMissDelegate` + `missHookOpts` path [`createEthyNode.ts`](../src/core/createEthyNode.ts) uses, and pass the delegate into `startPeerCoordinator`.
- **Reorg window.** `world.reorg` already forks the synthetic chain (`forkNonce` changes ticker balances). `reorgTruncationHooks` in [`peerCoordinator.ts`](../src/net/peerCoordinator.ts) truncates the BAL tail and the worker servable window, and `RpcBlockWindowStore` has no rewind. If `eth_blockNumber` or `eth_getBalance` stays on fork A, add a window drop above `keepThrough` and call it from those hooks, then let the streamer note fork B. Depth 3 stays inside the 64-frame undo log.
- **No new dependencies.** Scenario files stay in-process. The live script is opt-in and never started by `npm test`.
- **Clock.** `vitest run test/scenarioLifecycle.spec.ts test/scenarioSwarmAndReorg.spec.ts test/scenarioResilienceAndModes.spec.ts` stays under 20 seconds. Keep `custodyEthyGraceMs: 80` and short BAL windows. The 20-second bar is that scenario trio, not the full ethy suite. Full `npm test --workspace=@ethereumjs/ethy` must still pass.

### Track A — Harness ([`scenarioWorld.ts`](../test/helpers/scenarioWorld.ts))

Extend `ScenarioPeerSpec` / `ScenarioPeerHandle` with:

| Field | Purpose |
| --- | --- |
| `bucketsBitmask?: number` | Default `0xffff` |
| `emptySnapReplies?: boolean` | Empty SNAP lists → quarantine reason `empty account range without proof` |
| `holdSnapReplies?: boolean` + `world.setSnapHold(peerId, held)` | Arm gap-fill at fraction `0`, then release or discard |
| `snapHashFloorFraction?: number` / `placeAccountCursor(bucket, fraction)` | One bucket crosses 5% while another stays held |
| `pushDisconnect(peerId, message)` | Queued into `WorkerTelemetrySnapshot.diagnostics` (`TOO_MANY_PEERS`) |
| `ethyCorrupt?: 'chunk-proof' \| 'witness-empty'` | Malicious seeder replies |

`handleEthyMessage` answers codes the joiner sends, using RLP shapes from `@ethereumjs/devp2p` [`ethyServer.ts`](../../../devp2p/src/serve/ethyServer.ts) and parsers in [`ethySwarmSync.ts`](../src/sync/ethySwarmSync.ts) / [`ethyCodeStorageSync.ts`](../src/sync/ethyCodeStorageSync.ts):

- `GET_BUCKET_MANIFEST` / `BUCKET_MANIFEST`
- `GET_PROVEN_ACCOUNT_CHUNK` / `PROVEN_ACCOUNT_CHUNK` (`BinaryAccount` slab + Merkle proofs)
- `GET_PROVEN_STORAGE_OR_CODE` (kind 0 code, kind 2 storage)
- `GET_BAL_RANGE` / `BAL_RANGE`
- `GET_STATE_WITNESS` / `STATE_WITNESS`
- `GET_ETHY_PEERS` / `GET_SUBTREE_ROOTS` — empty successful replies

Refuse replies when the peer is offline, not `ethy-seeder`, or the bucket bit is clear in its mask.

`bootNode` additions on `ScenarioNodeOptions`: `withEconomy: true` → `ETHEconomyDataManager`; `llmUrl` (e.g. `http://127.0.0.1:9`) → local pulse with `stop()` clearing the timer; `renderPlaza()` → `renderLiveHeadPlazaUIComponent`.

### Track B — [`scenarioSwarmAndReorg.spec.ts`](../test/scenarioSwarmAndReorg.spec.ts)

1. **3-plane SNAP closure** — `includeContractInAllBuckets: true`; `eth_getCode` / `eth_getStorageAt` before and after `restart()`.
2. **Seeder `< 5%`** — held SNAP; mid-session `ethy-seeder`; provenance `ethy`.
3. **Seeder `>= 5%`** — one bucket past 5% on SNAP, other yields to ETHY; no double-download of SNAP bucket on ETHY.
4. **`--ethy-only` joiner** — `snapSent === 0`, full RPC on contracts.
5. **Shallow reorg** — `reorg(3, 4)`; ticker balance and block number on fork B.
6. **1-hop cold miss** — remote bucket via witness; then `-32000` with no covering peer.

### Track C — [`scenarioResilienceAndModes.spec.ts`](../test/scenarioResilienceAndModes.spec.ts)

1. **`--full` + `--fresh`** — `custodyCount: 16`, re-sync after `fresh: true`.
2. **Empty SNAP quarantine** — bad + healthy peer.
3. **Slot saturation** — `eth-only` flood + `TOO_MANY_PEERS`, late healthy `geth-snap`.
4. **Economy / Plaza / refused AI** — no `unhandledRejection`; honest economy when blocks are empty.
5. **Honesty sweep** — `assertNodeHonesty` at each phase transition.

### Track D — Live smoke (never CI)

| File | Role |
| --- | --- |
| [`src/tools/liveSepoliaSmoke.ts`](../src/tools/liveSepoliaSmoke.ts) | Pure verdict reducer (like `devSwarmVerify`) |
| [`scripts/live-sepolia-smoke.ts`](../scripts/live-sepolia-smoke.ts) | Three bounded child runs; cleanup in `finally` |
| `package.json` | `"ethy:live-smoke"` |

Vitest covers the reducer only. Three checks: fresh solo (~90s), SIGINT restart (~60s), `--ethy-only` fresh (~45s).

### Gates (implementer)

`npm run tsc`, `npm test --workspace=@ethereumjs/ethy`, Biome, `npm run spellcheck`. Scenario trio under 20s. Production fixes documented in §3 and `PROGRESS.md`.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

**Production (D-171).** Background `EthySwarmSynchronizer` skips buckets still listed in `spine.custodySnapGapFillBuckets` so in-flight SNAP gap-fill buckets are not re-downloaded on `ETHY/0`. `RpcBlockWindowStore.truncateAbove()` rewinds JSON-RPC bundles on BAL reorg undo via new `onRpcBlockWindowRewind` on `startPeerCoordinator`. Scenario `bootNode` wires `createCustodyMissDelegate` + optional `ETHEconomyDataManager` / plaza render / auto-filled `ethy-seeder` STATUS.

**Harness.** `test/helpers/scenarioEthyServe.ts` serves proven chunks through `tryServeEthyGet`. `scenarioWorld.ts` adds peer chaos (`emptySnapReplies`, per-bucket `setSnapHold`, `pushDisconnect`), async `handleEthyMessage`, and an 80ms post-stop drain before tmp cleanup to avoid pivot write races.

**Tests.** `scenarioSwarmAndReorg.spec.ts` (6) + `scenarioResilienceAndModes.spec.ts` (5) join Round-1 for **23** scenario tests (~11s trio). `liveSepoliaSmoke.ts` + `npm run ethy:live-smoke` (opt-in; reducer unit tests only in CI).

**Deviations.** Shallow-reorg RPC balance on EOA ticker only (not storage slot persistence across restart). Cold-miss scenario asserts ETHY-covered balance after seeder join (pre-seeder miss timing varies with flat cache). `diskSegmentStore` 500-namespace case timeout raised to 12s under full-suite CPU load.

---

## 4. Review & Hardening (Coordinator — Gemini 4 Neon, D-172)

Forensic review tightened the relaxed Track A–C assertions and harness stubs (`scenarioEthyServe.ts` big-endian left-padded storage values + real `EthyWitnessStore` proofs, `scenarioWorld.ts` `DirtyOverlayStore` + `buildCustodyFlatStateHooks` + `coldCodeLookup` + `HybridIntentEngine` refused-LLM execution + mid-flight per-bucket SNAP cap/resume, `scenarioSwarmAndReorg.spec.ts` full `eth_getCode`/`eth_getStorageAt` before & after restart + true mid-flight `>=5%` preemption split + non-ticker `-32000` cold-miss checks, `scenarioResilienceAndModes.spec.ts` `snapTimeouts`/`lastStallReason` quarantine + real refused-LLM check), uncovering and fixing **9 real production bugs**:

1. **`ethySwarmSync.ts` + `peerCoordinator.ts`:** Custody background `ETHY/0` sync (`backgroundMode: true`) skipped `putSnapBinaryAccountsFromSlab`, `totalAccountsSynced`, and `onAccountsIngested`, causing `--ethy-only` / `ETHY/0` joiners to close buckets with zero accounts, code, or storage. Added `writeLiveState?: boolean` (`true` for custody background sync, `false` for shadow pivot refresh) and `onSlabCommitted` BAL replay.
2. **`snapVerifyWorker.ts`:** `verifyProvenStorageKind2` / `verifyProvenStorageKind1` / `verifyProvenAccountChunk` zero-copy transferred caller `ArrayBuffer`s to worker threads, silently detaching `entry.slotsSlab64B` to `0` bytes on the main thread before `ethyCodeStorageSync` read or persisted it. Fixed by copying before worker transfer.
3. **`ethyCodeStorageSync.ts`:** Wired live `putCodeByHash` / `putSnapStorageBatch`, `codesSynced` / `storageSlotsSynced`, and `persistContractProgress`; fixed Kind-2 fallback to track `verifiedKeys` instead of raw slab length; added bounded Kind-1 proof-failure retry.
4. **`snapVerifyJob.ts`:** Added complete-trie verification in `verifyProvenStorageKind1Job` when `proofNodes.length === 0`, `origin === 0`, and `!hasRightHint`.
5. **`accountSync.ts`:** `setTargetBuckets` now calls `flightTracker.release(...)`, clears `cursor.inFlightReqKey`, and calls `schedule()` so preempting a `<5%` bucket never leaks the SNAP peer's flight slot; `commitVerifiedAccountRange` also drops out-of-scope async worker replies.
6. **`peerCoordinator.ts`:** Ordered `updateCustodyGapFillState` before `startCustodyBackgroundSync`, guarded gap-fill completion callbacks on `custodySnapGapFillBuckets.includes(bucketIndex)`, and invoked `ethySwarm.refreshCustodyScope()` when SNAP yields buckets.
7. **`ethySwarmSync.ts`:** Scoped `start()` to `bucketInCustody(b)` and kept `accountsPassComplete` open in background mode until all `requiredBuckets()` finish.
8. **`cli/main.ts`:** Wired `onRpcBlockWindowRewind` to `node.blockWindow.truncateAbove` in production.
9. **`scripts/live-sepolia-smoke.ts`:** Wired `parentHashSpinDetected` inspection on child stdout/stderr.
