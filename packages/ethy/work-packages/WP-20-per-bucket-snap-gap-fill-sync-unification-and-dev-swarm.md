# WP-20: Per-Bucket `SNAP/1` Custody Gap-Fill, Sync-Mode Unification & Local Live-Sepolia Dev-Swarm Runner

- **Status:** `DONE` *(Planner §2 + **D-166** — Grok 4.7; Implementer Composer 2.5; Review-hardened & closed **D-168** — Gemini 4 Neon)*
- **Holistic Domains:** `#2 Swarm Game Theory, Clocks & Reorg Safety` & `#7 Real-World Network Topology, NAT & Day-0 Bootstrap` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-16c`–`WP-16h` (`DONE`), `WP-17` (`DONE`), `WP-18` (`DONE`), `WP-19` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7
- **Implementer:** Composer 2.5

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Unify Ethy's `ETHY/0 ↔ SNAP/1` interaction under the Unified Custody (`--custody 1..16`, default `2`) architecture and give developers a repeatable, low-friction **live testing harness** against real Sepolia:

1. **Per-Bucket `SNAP/1` Custody Gap-Fill (Positive-Sum, Self-Terminating):** Allow a `--custody N` node whose assigned buckets have no available `ETHY/0` seeders yet to pull **only its missing assigned bucket(s)** (`1/16th` each) via `SNAP/1`, build standard `ETHY/0` slabs + live `BucketSubtreeTrie`s, immediately advertise and serve them over `ETHY/0`, and **permanently unmount `snap/1`** once assigned buckets close. This lets `~8` independent `--custody 2` nodes organically bootstrap a self-sustaining `16/16` `ETHY/0` swarm — and lets v0.1 ship with transitional gap-fill on by default before tightening to pure `ETHY/0`-only via a single constant flip in a later release.
2. **Zero Permanent Cold-Miss `SNAP/1` Leeching:** Keep Open-World ad-hoc cold-miss reads (`CustodyStateResolver`) strictly zero-`snap/1` by default (never keeping `snap/1` mounted indefinitely just to serve random `eth_call` misses) and remove dead/ambiguous no-op fallback branches.
3. **Sync-Mode & CLI Unification:** Retire the confusing overlap between pre-`WP-16` `--sync-mode auto|ethy|snap` full-sync modes and `WP-16d` `--custody` / `--full` / `--snap-bootstrap`, keeping backwards-compatible aliases while making the operating model crystal clear in CLI help, `The Machine`, `/ethy`, and `/diagnose`.
4. **Repeatable Local Live-Sepolia Multi-Node Dev-Swarm (`Ring 1` Live Testing):** Provide a first-class 1-command local Sepolia anchor + fresh `--ethy-only` joiner (and optional 2nd-hop peer) workflow plus an automated JSON-RPC verification check and a documented persistent VPS anchor runbook (`Ring 2`).

---

### 1.1 Background Audit (Observed Gaps in Current Code)
Direct inspection of the post-`WP-18` codebase identified three concrete gaps on the `ETHY/0 ↔ SNAP/1` boundary:

1. **`SnapAccountSynchronizer` & `SnapCodeAndStorageSynchronizer` are still 16-bucket all-or-nothing (`accountSync.ts`, `codeAndStorageSync.ts`, `peerCoordinator.ts:498-503, 1188-1265`):**
   - `GetAccountRange(stateRoot, origin, limit, bytes)` is natively range-scoped in `SNAP/1` (bucket `b` is strictly `[0x{b}000..00, 0x{b}fff..ff]`, with independent Merkle boundary proofs against `header.stateRoot`).
   - Today, however, passing `--snap-bootstrap` disables `custodyFastOnboard` and drops into legacy 16-bucket `SNAP_SYNCING`, ignoring `spine.custodyBuckets` completely.
2. **Dead `SNAP/1` fallback branches in `CustodyStateResolver` (`packages/ethy/src/custody/custodyStateResolver.ts:297, 314, 318, 337`):**
   - All four branches read `return this.deps.snapBootstrapEnabled && policy === 'full' ? undefined : undefined` — dead no-ops left over from the `STATY/0 → ETHY/0` transition that obscure the actual policy.
3. **Overlapping Sync Policies (`cli/args.ts`, `syncSourceSelector.ts`, `machineOrchestrator.ts`):**
   - Legacy `auto|ethy|snap` flags and shadow-mint heuristics coexist alongside `custody-bal-warmup` / `custody-sync` / `custody-live-calm` / `full-backfill`, making it hard to tell when `snap/1` is mounted or why.
4. **Outdated Live Swarm Smoke Script (`packages/ethy/scripts/ethy-swarm-smoke.ts`):**
   - Still seeds a synthetic demo pivot and prints legacy `--sync-mode snap` / `--sync-mode ethy` commands instead of supporting real live-Sepolia anchor + `--custody 2 --ethy-only` joiner testing.

---

### 1.2 Tracks

#### Track A — Per-Bucket `SNAP/1` Custody Gap-Fill (`@ethereumjs/ethy`)
1. **Bucket-Scoped `SnapAccountSynchronizer` (`packages/ethy/src/sync/accountSync.ts`):**
   - Add optional `targetBuckets?: readonly number[]` (defaulting to all `0..15` when omitted so existing callers and tests keep exact behavior).
   - Restrict `schedule()`, `hasPendingCursors()`, cursor bisection, progress fraction calculation, and completion checks (`allBucketsDone`) strictly to `targetBuckets` (ignoring non-target buckets cleanly instead of marking them done falsely).
   - Respect bucket-first activation ordering (**D-154** / `WP-17` `orderCustodyBuckets`) so Bucket #1 closes and flips to `ETHY/0` serving before Bucket #2..N consumes primary concurrency.
2. **Bucket-Scoped `SnapCodeAndStorageSynchronizer` (`packages/ethy/src/sync/codeAndStorageSync.ts`):**
   - Accept optional `targetBuckets?: readonly number[]` (filtering `noteAccounts` to `accountHash[0] >> 4` in `targetBuckets` when set) and emit per-bucket completion callbacks (`onCodeBucketDone(bucketIndex)`, `onStorageBucketDone(bucketIndex)`) as each bucket's accounts + code + storage finish.
   - Persist synced storage slots into both `SnapPivotStore` (`ETY2` shards from `WP-18`) and `EthyStorageStore` chunk files so a SNAP-gap-filled bucket is **immediately 100% servable** over `ETHY/0` (`0x03`/`0x04` account chunks, `0x05`/`0x06` `kind = 0/1/2`, and `0x0b`/`0x0c` live witnesses once `BucketSubtreeTrie` builds from slabs).
3. **Custody Gap-Fill Lifecycle in `PeerCoordinator` (`packages/ethy/src/net/peerCoordinator.ts`):**
   - **Minute 0–3 (Always `ETHY/0`-First, Zero `snap/1` at Boot):** Every default node boots with `custodyFastOnboard = true` and **zero `snap/1`** in `HELLO`, syncing rolling `eth/71` BALs (`4,096` blocks) to reach live `HEAD_FOLLOWING` quickly.
   - **Background Custody Sync — `ETHY/0` First, Per-Bucket `SNAP/1` Gap-Fill Fallback:**
     - Once live, start `EthySwarmSynchronizer` + `EthyCodeStorageSynchronizer` for all assigned buckets `spine.custodyBuckets` and run `ETHY_PEX` (`0x09`) targeting `desiredCustodyBucketsMask` for a bounded discovery grace window (e.g. `CUSTODY_ETHY_GRACE_MS = 30_000`, skipped immediately when `--snap-bootstrap` is explicitly passed).
     - Partition incomplete assigned buckets into:
       - **`ethyCoveredBuckets`:** buckets advertised by at least one usable `ETHY/0` seeder → synced 100% over `ETHY/0`.
       - **`snapGapFillBuckets`:** incomplete assigned buckets with **zero** usable `ETHY/0` seeders after the grace window (only when `snapGapFillEnabled === true`).
     - If `snapGapFillBuckets.length > 0`, signal `The Machine` (`custodySnapGapFillActive = true`) to temporarily mount `snap/1` in `NetworkProfile.capabilities` and run `SnapAccountSynchronizer` + `SnapCodeAndStorageSynchronizer` **strictly for `snapGapFillBuckets`** at the node's canonical pivot anchor (with normal BAL bridging/replay so post-pivot writes are never lost).
     - **Live `ETHY/0` Preemption:** If a fresh usable `ETHY/0` seeder covering bucket `b` connects while bucket `b` is still early (`< 5%`) in SNAP gap-fill, hand bucket `b` cleanly over to `EthySwarmSynchronizer`.
     - **Atomic Bucket Closure & `SNAP/1` Unmount:** As each gap-filled bucket completes all 3 planes (`accounts` + `code` + `storage`), invoke `SubtreeCustodyRegistry.scheduleBuildFromSlabs(b)` + `noteCustodyPlaneComplete(...)` → bucket `b` flips Closed-World and is immediately advertised in `ETHY/0 STATUS`. The instant `snapGapFillBuckets` empties (all assigned buckets closed or covered by `ETHY/0`), stop the gap-fill synchronizers, set `custodySnapGapFillActive = false`, and **permanently unmount `snap/1` from `HELLO`** (`snapDormancyReason: 'custody-gap-fill-complete'`).
4. **Clean Up Dead Cold-Miss `SNAP/1` Branches (`packages/ethy/src/custody/custodyStateResolver.ts`):**
   - Remove the four no-op `this.deps.snapBootstrapEnabled && policy === 'full' ? undefined : undefined` stubs.
   - Keep `CustodyStateResolver` strictly zero-`snap/1` (local flat DB → proven-empty tombstone → `0x0b` live witness → `0x03`/`0x05` targeted chunk + local BAL fold → honest `StateMissUnavailableError` / `-32000`), ensuring `snap/1` is **never** kept mounted for ad-hoc cold reads.

#### Track B — Sync-Mode & CLI Flag Unification + Honest TUI Telemetry (`@ethereumjs/ethy`)
1. **Single Clear Policy Model (`packages/ethy/src/cli/args.ts`, `machineOrchestrator.ts`, `syncSourceSelector.ts`):**
   - Introduce one explicit, easy-to-flip launch constant:
     - `DEFAULT_SNAP_GAP_FILL = true` *(v0.1 early-swarm default so any Day-0 user on Sepolia/Hoodi/Mainnet can close their assigned custody buckets and grow the `ETHY/0` swarm; flip to `false` in a future release once public `ETHY/0` swarms have steady `16/16` redundancy).*
   - Clean CLI flags:
     - Default (`ethy sepolia`): `--custody 2`, `ETHY/0`-first, transitional per-bucket `SNAP/1` gap-fill after grace window, auto-unmounts `snap/1` once assigned buckets close.
     - **`--ethy-only`**: strictly forbids mounting `snap/1` under all circumstances (`snapGapFill = false`, `snapBootstrap = false`). Ideal for strict zero-SNAP users and live `ETHY/0` testing.
     - **`--snap-bootstrap`**: enables immediate per-bucket `SNAP/1` gap-fill without waiting for the `ETHY/0` grace window (pairs naturally with `--full` for Day-0 `16/16` origin seeders, or with `--custody N` for fast local anchor seeding).
     - Backwards-compatible `--sync-mode` aliases: `--sync-mode ethy` → `--ethy-only`; `--sync-mode snap` → `--snap-bootstrap`; `--sync-mode auto` → default custody policy.
2. **`The Machine` Integration (`packages/ethy/src/sync/machineOrchestrator.ts`):**
   - Add `custodySnapGapFillActive?: boolean` to `MachineObservation`.
   - In `custody-sync` / `full-backfill`, allow `snap` plane `'active'` **only** while `custodySnapGapFillActive === true` (and `assignedBuckets` not yet closed), transitioning immediately to `snap: 'off'` (`snapDormancyReason: 'custody-gap-fill-complete'` or `'ethy-only'`) once closed.
   - Keep `custody-bal-warmup` and `custody-live-calm` strictly `snap: 'off'`.
3. **Honest Per-Bucket Provenance & TUI Visibility (`spine/types.ts`, `/ethy`, `/machine`, `/diagnose`):**
   - Track `custodyBucketSource?: Partial<Record<number, 'ethy' | 'snap-gap-fill' | 'disk'>>` on `EthySpine` (persisted in `active.json` custody metadata so restarts show provenance accurately).
   - Surface gap-fill state cleanly in `/ethy` (e.g. `b2: closed (snap→ethy)`, `b10: syncing (ethy)`), `/machine` (`snap: active (gap-fill b2,b10)` → `off (custody closed)`), and `/diagnose`.

#### Track C — Cross-Repo Spec Alignment (`ethereumjs/protocols/devp2p/ETHY-0-SPEC.md` §9)
- Update `ETHY-0-SPEC.md` §9.1 ("Day-0 → Steady-State Swarm Lifecycle") in the sibling `protocols` repo (kept as its own separate repo change) to document **both** Day-0 bootstrap paths cleanly:
  1. Single `--full --snap-bootstrap` origin seeder (`16/16`), AND
  2. Organic distributed bootstrap where early `--custody 2` nodes temporarily gap-fill **only** uncovered assigned buckets via `SNAP/1`, immediately serve them on `ETHY/0`, and drop `snap/1` from `HELLO` permanently upon bucket closure (converging to `0` `snap/1` once `~8` nodes cover all 16 buckets).

#### Track D — Repeatable Local Live-Sepolia Dev-Swarm Runner & Runbook (`Ring 1` + `Ring 2` Live Testing)
1. **New `npm run ethy:dev-swarm` Runner (`packages/ethy/scripts/dev-swarm.ts`):**
   - Subcommand `anchor` (`npm run ethy:dev-swarm -- anchor [--custody 4 | --full] [--port 30310] [--data-dir ~/.ethy-dev-anchor]`):
     - Runs a persistent headless (or TUI) Sepolia anchor node with `--snap-bootstrap` so it syncs its buckets **once** from live Sepolia and resumes in seconds via BALs on every future dev iteration.
     - Prints its exact `enode://` URL, JSON-RPC URL (`http://127.0.0.1:8545`), and periodic compact status line (`head`, `closedBucketsMask`, `trieBucketsBitmask`, `peers`).
   - Subcommand `joiner` (`npm run ethy:dev-swarm -- joiner --connect <enode> [--custody 2] [--port 30311] [--rpc-port 8546] [--verify]`):
     - Launches a clean `--fresh --custody 2 --ethy-only --connect <enode>` joiner node (strictly **zero `snap/1`**) against the local anchor.
     - With `--verify`, polls the joiner's JSON-RPC endpoint and outputs a structured PASS/FAIL JSON report verifying:
       1. `snap/1` was never mounted (`0` snap requests / `snap` plane `'off'`).
       2. `ETHY/0` peer connected and rolling BAL onboarding reached `HEAD_FOLLOWING`.
       3. At least 1 assigned bucket closed over pure `ETHY/0` (`0x01`/`0x02`/`0x03`/`0x04`/`0x05`/`0x06`) and flipped `closedBucketsMask` + `trieBucketsBitmask`.
       4. Live JSON-RPC checks (`eth_blockNumber`, `ethy_custodyStatus`, and a cold-miss `eth_getBalance` / `eth_call` served via `ETHY/0` `0x0b`/`0x0c` witness or `0x03` chunk with zero false-zeros).
   - Subcommand `hop2` (`npm run ethy:dev-swarm -- hop2 --connect <joiner-enode>`):
     - Optional 3rd node connecting to the joiner to verify **ETHY → ETHY re-seeding**, `ETHY_PEX`, and reciprocity in live Sepolia traffic.
2. **Refresh `scripts/ethy-swarm-smoke.ts` & Document `Ring 1` / `Ring 2` in `packages/ethy/work-packages/P2P-LIVE.md`:**
   - Update `ethy-swarm-smoke.ts` to use modern `--custody` / `--ethy-only` / `--snap-bootstrap` flags instead of legacy `--sync-mode`.
   - Add a concise **"Live ETHY/0 Testing Ladder (Ring 1 Local Anchor, Ring 2 Persistent Sepolia VPS Anchor, Ring 3 `perf:scale`/`perf:soak`)"** section to `P2P-LIVE.md`, including a ready-to-use `systemd` service snippet for deploying 1 always-on Sepolia `--full --snap-bootstrap --headless` anchor node right after `WP-19` + `WP-20`.

---

### 1.3 Preliminary Acceptance Criteria
1. **Per-Bucket `SNAP/1` Scope Verified:** `SnapAccountSynchronizer` and `SnapCodeAndStorageSynchronizer` configured with `targetBuckets: [2, 10]` request and commit **only** buckets `0x2` and `0xa` (zero requests for the other 14 buckets), emit per-bucket completion callbacks, write `ETY2` + `EthyStorageStore` artifacts servable over `ETHY/0`, and trigger `BucketSubtreeTrie` + Closed-World flip.
2. **Self-Terminating Gap-Fill & `ETHY/0` Priority:** Unit + loopback tests prove:
   - Default `--custody 2` boots with zero `snap/1` in `HELLO`.
   - When an `ETHY/0` seeder covers bucket `b`, bucket `b` syncs purely via `ETHY/0` (`0` `snap/1` requests).
   - When bucket `b` has no `ETHY/0` peer after the grace window (and gap-fill is enabled), `snap/1` mounts strictly for bucket `b`, closes `b`, advertises `b` on `ETHY/0`, and **unmounts `snap/1` immediately** once assigned buckets close.
   - Under `--ethy-only` (or `--sync-mode ethy`), `snap/1` is **never** mounted even with `0` `ETHY/0` peers.
   - `CustodyStateResolver` has zero dead `snapBootstrap` stubs and never dials `snap/1` for ad-hoc cold misses.
3. **Unified CLI, Machine & Honest TUI:** `parseEthyArgs`, `evaluateMachinePlan`, `/ethy`, `/machine`, and `/diagnose` cleanly reflect `--ethy-only`, `--snap-bootstrap`, `--custody`, `--full`, backwards-compatible `--sync-mode` aliases, and per-bucket `ethy` vs `snap-gap-fill` provenance.
4. **Live Dev-Swarm Tooling Ready:** `packages/ethy/scripts/dev-swarm.ts` (`npm run ethy:dev-swarm`) compiles cleanly, passes CLI/verification unit tests, `ethy-swarm-smoke.ts` uses modern flags, and `P2P-LIVE.md` documents the Ring 1 / Ring 2 / Ring 3 live testing runbook.
5. **All Gates Green:** `npm run tsc`, `npm test`, Biome, and `npm run spellcheck` pass in `@ethereumjs/ethy` (and any touched packages) with zero new runtime dependencies.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

### Design Refinements (D-166)

- **Fast onboard stays on:** `--snap-bootstrap` no longer disables `custodyFastPathEnabled`. Fresh nodes boot with zero `snap/1`, BAL-onboard to `HEAD_FOLLOWING`, then gap-fill. Disk `baseSyncComplete` still skips a full snap pass.
- **`EthySnapPolicy`:** `{ gapFill: boolean; immediate: boolean }` from [`src/sync/custodyGapFill.ts`](../../src/sync/custodyGapFill.ts) + [`parseEthySnapPolicy`](../../src/cli/args.ts). `DEFAULT_SNAP_GAP_FILL = true`. `--ethy-only` / `--sync-mode ethy` → `{ false, false }`. `--snap-bootstrap` / `--sync-mode snap` → `{ true, true }`. Conflicting flags throw.
- **`targetBuckets`:** Optional on `SnapAccountSynchronizer` / `SnapCodeAndStorageSynchronizer`; omitted = legacy 16-bucket. Non-target buckets never marked `done`.
- **Primary bucket:** `orderCustodyBuckets`; snap code/storage `setActiveBucket` until primary closes all planes.
- **Preemption:** ETHY seeder for bucket `b` while account fraction `< 5%` → drop `b` from snap set, abort cursors (no ETHY cursor migration in WP-20).
- **Servable storage:** Extend `StorageRangeVerifyResult` with `proofNodes` + slab; `appendStorageSlots` + `appendProvenStorageChunk` on verified SNAP replies.
- **`SubtreeCustodyRegistry.snapBootstrap`:** `true` only for `--full`, not partial custody gap-fill.
- **Unmount:** Bypass `MIN_PLANE_DWELL_SNAP_MS` when gap-fill bucket set empties (`custodySnapGapFillActive` false).

### Track A — Gap-fill engine

| File | Change |
| --- | --- |
| `src/sync/custodyGapFill.ts` | **New:** constants, `partitionCustodyBuckets`, policy helpers |
| `src/sync/accountSync.ts` | `targetBuckets`, `setTargetBuckets`, scoped schedule/progress |
| `src/sync/codeAndStorageSync.ts` | `targetBuckets`, per-bucket done callbacks, active bucket gate |
| `src/sync/snapVerifyJob.ts` | `StorageRangeVerifyResult` proof nodes + slab |
| `src/net/peerCoordinator.ts` | Gap-fill lifecycle, grace, machine flag, resolver `snapBootstrapEnabled: false` |
| `src/custody/custodyOnboarding.ts` | Remove `snapBootstrap` from fast-path gate |
| `src/custody/custodyStateResolver.ts` | Remove four no-op stubs |

### Track B — CLI, Machine, telemetry

| File | Change |
| --- | --- |
| `src/cli/args.ts` | `--ethy-only`, `snapPolicy`, usage text |
| `src/cli/main.ts` | Wire policy into coordinator |
| `src/sync/machineOrchestrator.ts` | `custodySnapGapFillActive`, gap-fill snap plane, dormancy reasons, boot snap-off |
| `src/spine/types.ts` | `custodyBucketSource`, extended `SnapDormancyReason` |
| `src/persist/snapStore.ts` | Persist `custodyBucketSource` in `active.json` |
| `src/tools/diagnose.ts`, `src/tui/cockpit.ts`, `src/tools/machineTools.ts` | Provenance + gap-fill snap row |

### Track C — Spec (sibling `protocols` repo)

Update `ETHY-0-SPEC.md` §9.1 organic bootstrap, §7.1 no cold-miss `snap/1`, §2 transitional gap-fill wording.

### Track D — Dev swarm

| File | Change |
| --- | --- |
| `scripts/dev-swarm.ts` | **New:** `anchor` / `joiner` / `hop2` + verify evaluator module |
| `scripts/ethy-swarm-smoke.ts` | Modern flags + `ethy:dev-swarm` hints |
| `package.json` | `"ethy:dev-swarm"` |
| `work-packages/P2P-LIVE.md` | Ring 1–3 ladder + systemd snippet |

### Tests

`custodyGapFill.spec.ts`, extended `accountSync.spec.ts`, code/storage gap-fill tests, `machineOrchestrator.spec.ts`, `args.spec.ts`, `custodyStateResolver.spec.ts`, `devSwarmVerify.spec.ts`, fix `startupStateMachine.spec.ts`.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5 & Coordinator Review — Gemini 4 Neon)

- **Initial landing (2026-12-03, `c8b7529ae`):** `custodyGapFill.ts`, `EthySnapPolicy` / CLI (`--ethy-only`, sync-mode aliases), boot HELLO snap-off, `targetBuckets` on snap account/code sync, coordinator gap-fill partition + grace, `appendProvenStorageChunk`, cold-miss resolver stubs removed, `ethy:dev-swarm`, `devSwarmVerify`, `P2P-LIVE.md` Ring ladder, `ETHY-0-SPEC.md` §2/§7.1/§9.1, `custodyBucketSource` on spine + `active.json`.
- **Coordinator Review & Hardening (**D-168**):** Fixed 10 runtime, proof, state-machine, CLI, and spec issues before closing `WP-20` → **`DONE`**:
  1. **`codeAndStorageSync.ts` scoped deadlock:** `schedule()` returned early whenever any of the 16 buckets was unfinished — now gates on scoped finished buckets so per-bucket gap-fill code/storage actually executes.
  2. **Per-bucket 3-plane closure (`codeAndStorageSync.ts` + `peerCoordinator.ts`):** Added `bucketsByCodeHash`, `markAccountsFinished`, `onCodeBucketDone`, `onStorageBucketDone`, `setActiveBucket`, and wired `noteCustodyPlaneComplete` across `accounts`/`code`/`storage` so gap-filled buckets flip Closed-World, build `BucketSubtreeTrie`, advertise on `ETHY/0`, and unmount `snap/1`.
  3. **Multi-account storage proof integrity (`codeAndStorageSync.ts`):** Non-last / complete accounts now call `appendProvenStorageComplete` (`kind = 2` / `kind = 1` servable) instead of attaching the last account's `proofNodes` to earlier accounts.
  4. **`custodyBalOnboarding` sticky warmup deadlock (`peerCoordinator.ts` + `machineOrchestrator.ts`):** Cleared `spine.custodyBalOnboarding` on reaching `HEAD_FOLLOWING` and guarded `classifyMode` so fresh nodes transition into `custody-sync` / `full-backfill` instead of staying stuck in `custody-bal-warmup`.
  5. **Inverted dwell bypass & `snapDormancyReason` (`machineOrchestrator.ts`):** Fixed `gapFillComplete` (`dwell.snap?.status === 'active' && !gapFillSnap && desiredSnap === 'off'`) for instant `snap/1` unmount, and added `ethyOnly` + `custodyGapFillCompleted` so `--ethy-only` and default gap-fill completion report exact dormancy reasons.
  6. **5% `ETHY/0` preemption & bucket-first ordering (`custodyGapFill.ts`, `accountSync.ts`, `peerCoordinator.ts`):** Wired `orderCustodyBuckets` + `bucketAccountFraction` + `SNAP_GAP_FILL_PREEMPT_FRACTION = 0.05` so `< 5%` SNAP buckets yield to new `ETHY/0` seeders while `>= 5%` buckets finish cleanly.
  7. **Restart provenance restore (`peerCoordinator.ts`) + `/machine` visibility (`machineTools.ts`):** Hydrated `spine.custodyBucketSource` from `active.json` and displayed active `(gap-fill bX,bY)` buckets on `/machine`.
  8. **Live `ethy:dev-swarm --verify` & `P2P-LIVE.md` Ring 2 unit:** Implemented JSON-RPC polling + `buildDevSwarmVerifyInput` + `PASS`/`FAIL` JSON report in `scripts/dev-swarm.ts` and added the Ring 2 `systemd` anchor unit in `P2P-LIVE.md`.
  9. **Cross-repo `ETHY-0-SPEC.md` consistency (`protocols`):** Aligned header table, §2 ASCII diagram, §2.1 table, and §9.1 preemption wording with transitional per-bucket gap-fill and zero cold-miss `snap/1`.
- **Gates:** `npm run tsc`, `npm test` (**112 files / 633 tests**), `npm run spellcheck`, and Biome green in `@ethereumjs/ethy`.
