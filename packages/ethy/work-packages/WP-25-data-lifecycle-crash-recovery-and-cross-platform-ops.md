# WP-25: Data Lifecycle, Crash Recovery, Disk Guardrails & Cross-Platform Ops

- **Status:** `DONE` *(Coordinator audit **D-197**; planner **D-198**; implementer **D-199**; Coordinator review **D-200**)*
- **Holistic Domain:** `#10 Data Lifecycle, Packaging, Portability & Ops` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-18` (`DONE`), `WP-19` (`DONE`), `WP-23` (`DONE`), `WP-23a` (`DONE`), `WP-24` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(next)*
- **Implementer:** Composer 2.5 *(pending plan)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Close the final production-readiness domain (**Domain `#10`**) before the first full 10-domain `WP-26` release gate so `npx @ethereumjs/ethy` runs safely and predictably across developer laptops (macOS, Linux, Windows), ARM64 servers, and headless Docker containers under real-world operational faults:

1. **Multi-instance `<dataDir>` process lock (`ethy.lock`):** Prevent silent dual-process corruption and duplicate RLPx NodeIDs when two terminals launch `ethy` (or `--rendezvous`) against the same data directory.
2. **Disk-space watchdog & automatic pruning (`fs.statfs`):** Enforce a configurable free-space floor (`--min-disk-gb`, default `2 GiB`), proactively reclaim stale pivots / orphaned temp files / old logs under warning pressure, and gracefully pause non-essential disk writes before out-of-space errors crash or truncate state.
3. **Crash-recovery durability, single-bucket self-healing & open-world reorg eviction:** Route every metadata writer through one durable `write(.tmp) → fsync → rename` helper, quarantine and auto-resync a single corrupted bucket without forcing `--fresh` on the whole node, and evict PR #4488 `frame.unresolved` open-world keys from `FlatStateManager` after shallow reorg rewinds.
4. **Cross-platform packaging & standalone `npx` execution:** Fix the release-blocking CommonJS `bin/ethy.cjs` + `import.meta.url` crash uncovered in audit, fix `packages/ethy/tsconfig.prod.*.json` workspace references, verify standalone `npm pack` / ESM binary + worker resolution outside the monorepo, audit Windows extraction / paths / TTY teardown, and address `linux-arm64` AI binary support honestly without fabricating checksums.
5. **Headless / Docker / origin-seeder operations:** Unify TUI, headless, and `--rendezvous` teardown into one bounded `< 5 s` `gracefulShutdown()` path, add `GET /health` and opt-in `GET /metrics` (Prometheus text format) on the existing loopback HTTP server (plus `--health-port` for `--no-rpc` / `--rendezvous`), and ship a minimal non-root `Dockerfile` + `docker-compose.seeder.yml` example.

### Architectural Boundaries & Zero-Dependency Decisions

- **Zero new npm dependencies** (`dependencies.mdc`). Everything uses Node 22 built-ins (`node:fs`, `node:os`, `node:path`, `node:http`, `node:process`, `node:url`, `node:child_process`) and existing workspace packages.
- **Minimal upstream touch (`@ethereumjs/statemanager`, separate D-008 commit):**
  - Add one small backwards-compatible cache-eviction helper on `FlatStateManager` (`forgetUnresolvedKeys(accounts, storage)` — removes cached account/storage entries **without** writing tombstones or mutating parent overlays) so `ReorgUndoLog.rewindTo()` can honor PR #4488's `frame.unresolved` contract cleanly.
  - All other changes live strictly inside `packages/ethy/`.
- **No weakening of security posture:**
  - `GET /health` and `GET /metrics` keep the existing `Host` allowlist check (DNS-rebinding protection) and loopback default bind. JSON-RPC `POST` + `Origin` + `Content-Type: application/json` enforcement is untouched.
  - `linux-arm64` binary downloads MUST NEVER ship an unverified or placeholder SHA-256 hash (`WP-21` supply-chain rule).

---

### Track A — Multi-Instance `<dataDir>` Process Lock (`ethy.lock`)

**Codebase finding:** Nothing currently guards `<dataDir>`. Launching `ethy` twice shares `active.json`, `buckets.json`, `peers.json`, `bal-tail/`, `tries/`, and `node-key.txt` simultaneously.

1. **Exclusive PID lock module (`packages/ethy/src/persist/dataDirLock.ts`):**
   - `acquireDataDirLock(dataDir, opts: { network: string; mode?: string }): DataDirLockHandle` using exclusive create (`fs.openSync(lockPath, 'wx', 0o600)`).
   - Lock payload JSON at `<dataDir>/ethy.lock`: `{ pid, startedAt, network, mode, hostname }`.
   - **Stale lock recovery:** When the lock file already exists, parse the existing file:
     - Check process liveness with `process.kill(pid, 0)`: a missing-process error means the process is gone (stale); a permission-denied error means the process is alive under another user (treat as **locked**, never steal!).
     - If the file is unreadable / corrupt JSON and older than a short grace window (e.g. `2_000 ms`, guarding against another starter mid-write), treat as stale.
     - On stale lock: `unlinkSync(lockPath)` and retry `'wx'` up to `2` times so two concurrent boots never both succeed.
   - Throw a typed `DataDirLockedError` (`{ lockPath, pid, network, startedAt }`) with an actionable message:
     - e.g. `Data directory <dir> is already in use by Ethy (PID <pid>, network <net>). Stop that process or pass --data-dir <other-path>.`
   - `handle.release()` is idempotent and deletes `<dataDir>/ethy.lock` **only if the file still carries this process's `pid`** (never deleting a successor's lock).
2. **CLI & SDK wiring (`packages/ethy/src/cli/main.ts`, `rendezvous.ts`, `core/createEthyNode.ts`):**
   - Acquire the lock in `cli/main.ts` before `ensureDataDirSchema` / `createEthyNode` (for live TUI, `--headless`, `--dev`, and `--genesis`; skip for `--demo` because `--demo` performs no disk writes).
   - Acquire the lock in `cli/rendezvous.ts` for the rendezvous data directory.
   - Register a best-effort synchronous `process.once('exit', () => lock.release())` fallback in addition to explicit release in `gracefulShutdown()`.
   - Keep `createEthyNode()` lock-free by default for parallel unit tests, with an optional `acquireLock?: boolean` opt-in for programmatic SDK users.

---

### Track B — Disk-Space Watchdog, Free-Space Floor & Auto-Pruning

**Codebase finding:** Only `src/ai/modelStore.ts` checks free disk space (`512 MiB` via `probeHardware` / `fs.statfsSync`). `SnapPivotStore`, `balTailArchive`, `BucketSegmentEngine`, `DirtyOverlayStore`, and `EthyFlightRecorder` write until the disk fills up. Stale pivot directories outside `{activeStateRoot, previousStateRoot}` are only cleaned asynchronously on pivot switch (`snapStore.ts:725-739`), never on boot or under low disk.

1. **CLI flag (`packages/ethy/src/cli/args.ts`):**
   - Add `--min-disk-gb <number>` (default `2`, parsed as finite non-negative number; `0` disables the watchdog for tiny test/container volumes; reject `NaN` / negative values with `EthereumJSErrorWithoutCode`).
2. **Disk watchdog module (`packages/ethy/src/persist/diskWatchdog.ts`):**
   - Injectable `statfsFn` (defaults to `fs.statfsSync`) and `nowFn` for deterministic offline tests.
   - Runs once at boot and every `60_000 ms` (with an unreferenced timer so it does not keep the event loop alive).
   - **Two-tier state machine with hysteresis:**
     - `ok`: `freeBytes >= minBytes * 1.5` (default `>= 3 GiB`) — normal writes.
     - `warn`: `minBytes <= freeBytes < minBytes * 1.5` — post `NoticeBoard` warning, emit `disk` diagnostic, and run `pruneReclaimableDiskSpace()` (safe cleanup only, never deleting active state):
       1. Remove stale pivot directories under `networks/<net>/pivots/` outside `{activeStateRoot, previousStateRoot}`.
       2. Remove orphaned `*.tmp` files (older than `10 min`) across `<dataDir>/networks/<net>/` and `<dataDir>/`.
       3. Remove orphaned `models/*.part` files older than `10 min` when no AI model download is active.
       4. Trim rotated `flight-recorder` log backups beyond the active file.
       5. Trim `bal-tail/seg-*.bin` segments older than the minimum RPC/finality floor (`latest - 256n`, updating `manifest.bin` atomically) if still below warn threshold.
     - `paused`: `freeBytes < minBytes` (default `< 2 GiB`) — run `pruneReclaimableDiskSpace()` first; if still `< minBytes`, transition to `paused` and **remain paused until `freeBytes >= minBytes * 1.15`** (15% hysteresis prevents thrashing).
   - **Spine & runtime wiring (`spine/types.ts`, `peerCoordinator.ts`, `cli/main.ts`):**
     - Record `spine.diskPressure = { state: 'ok' | 'warn' | 'paused', freeBytes, minBytes, reclaimedBytes, lastCheckedAt }`.
     - While `paused`: suspend new SNAP/ETHY sync disk ingestion, shadow pivot refreshes, AI downloads, and flight-recorder appends; keep JSON-RPC reads, TUI inspection, and `/health` responsive; surface a persistent `NoticeBoard` alert explaining how much space to free or how to adjust `--min-disk-gb`.
     - Resume automatically when free space clears the hysteresis threshold.

---

### Track C — Durable Atomic Metadata, Single-Bucket Self-Healing & Open-World Reorg Eviction

**Codebase findings:**
- `peerBook.ts:665`, `nodeKey.ts:27`, and `llamaServerBin.ts:309` write directly via `fs.writeFileSync(target)` (non-atomic — power loss mid-write truncates/corrupts the file).
- `snapStore.ts:155`, `dataDirMeta.ts:61`, `userConfig.ts:172`, `balTailArchive.ts:53`, `dirtyOverlayStore.ts:208`, `storageShardEty2.ts:218`, `sharedCodeStore.ts:44`, and `rendezvous.ts:32` use `writeFileSync(tmp) + renameSync(tmp, target)` **without `fsyncSync(fd)`** before closing/renaming.
- Single-bucket disk corruption (corrupt dual-header CRC in `tries/b{N}/` or corrupt account journal magic) currently has no targeted per-bucket recovery path — users must run `--fresh` and lose all 16 buckets.
- After PR #4488, `ReorgUndoLog.rewindTo()` calls `revertBalUndo(frame, stateManager)`, which preserves `frame.unresolved` open-world keys without zeroing them, but Ethy does not yet evict those unresolved keys from `FlatStateManager` cache.

1. **Shared durable atomic writer (`packages/ethy/src/persist/atomicFile.ts`):**
   - Export `writeFileAtomicDurable(filePath: string, data: string | Uint8Array, opts?: { mode?: number; fsync?: boolean }): void`:
     - Ensures parent directory exists.
     - Writes to a unique sibling temp path `${filePath}.${process.pid}.${++seq}.tmp`.
     - Opens fd → writes full payload → `fs.fsyncSync(fd)` (default `true`; opt-out only for unit micro-benches if needed) → closes fd → `fs.renameSync(tmp, filePath)` with bounded Windows permission/busy retry (3 attempts) → cleans up `tmp` in `catch`.
   - Export `writeJsonAtomicDurable(filePath, value, opts)` convenience wrapper.
   - Migrate **all** metadata writers listed above (`dataDirMeta.ts`, `snapStore.ts`, `peerBook.ts`, `userConfig.ts`, `nodeKey.ts`, `balTailArchive.ts`, `dirtyOverlayStore.ts`, `storageShardEty2.ts`, `sharedCodeStore.ts`, `llamaServerBin.ts`, `rendezvous.ts`) to `writeFileAtomicDurable` / `writeJsonAtomicDurable`.
   - Sweep stale `*.tmp` files inside the network directory on clean startup (after lock acquisition).
2. **Single-bucket integrity check & self-healing (`packages/ethy/src/persist/bucketHealth.ts`, `snapStore.ts`, `subtreeCustodyRegistry.ts`, `peerCoordinator.ts`):**
   - On startup (for each custody bucket `b`), run `verifyBucketDiskIntegrity(dataDir, snapStore, b)`:
     - Check `tries/b{b}/` shards when present: verify dual-header CRC via `pickValidHeader` on every `.seg` file and verify each `.idx` file has valid magic and aligned `48`-byte record size.
     - Check `accounts/` slab files for bucket `b` when present: verify `BINARY_ACCOUNT_JOURNAL_MAGIC`; if only a trailing partial record exists (crash mid-append), truncate cleanly to the last complete `136`-byte record boundary and log a recovery notice; if the header magic is corrupt or unreadable, mark the bucket corrupt.
   - On corruption of bucket `b`, execute `quarantineAndResetBucket(dataDir, snapStore, b, reason)`:
     - Remove ONLY bucket `b`'s corrupted trie dir (`tries/b{b}/`) and account/storage files for bucket `b` (never touching any other bucket!).
     - Reset bucket `b` to `'pending'` in `buckets.json` and `{ accounts: false, code: false, storage: false }` in `active.json` (`custodyPlanes`), clearing bit `b` from advertised bitmasks.
     - Post a clear `NoticeBoard` alert and diagnostic (`Bucket 0x<hex> failed integrity check (<reason>); reset for automatic re-sync while keeping remaining buckets intact`).
     - Normal custody sync (ETHY/0 or SNAP gap-fill) automatically re-syncs only bucket `b`.
3. **Open-world reorg `frame.unresolved` eviction (`packages/statemanager` + `packages/ethy`):**
   - **Upstream (`packages/statemanager`, separate D-008 commit):** Add `forgetUnresolvedKeys(unresolved: BalUnresolvedUndo): void` (or `evictUnresolvedKeys`) on `FlatStateManager` that deletes matching account/storage entries from resident shards and overlays **without** inserting tombstones or proven-empty markers, and clears `originalStorageCache` for those keys so subsequent reads treat them as unknown open-world misses again. Update `config/public-api-snapshots/statemanager.json` and unit-test in `packages/statemanager/test/balUndo.spec.ts` / `flatStateManager.spec.ts`.
   - **Ethy (`packages/ethy/src/sync/reorgCoordinator.ts`):** In `ReorgUndoLog.rewindTo()`, right after `await revertBalUndo(frame, stateManager)`, call `stateManager.forgetUnresolvedKeys(frame.unresolved)` when `frame.unresolved !== undefined`. Add a targeted regression test proving a reorged-out open-world account/slot does not retain its stale post-reorged-block value and triggers a miss instead of returning stale data or a false zero.

---

### Track D — Cross-Platform Packaging, Standalone `npx` Execution & `linux-arm64` / Windows Portability

**Codebase findings (real release blockers!):**
- `packages/ethy/bin/ethy.cjs` executes `require('../dist/cjs/cli/main.js')`, while `src/net/workerModuleUrl.ts`, `src/sync/snapVerifyWorker.ts`, and `src/custody/parallelSubtreeBuild.ts` all contain bare `import.meta.url` suppressed with `// @ts-ignore TS1343`. Under Node CommonJS (`dist/cjs/`), `import.meta.url` throws **`SyntaxError: Cannot use 'import.meta' outside a module`**!
- `packages/ethy/tsconfig.prod.cjs.json` and `tsconfig.prod.esm.json` only list `../common` in `references`, omitting the other 11 workspace dependencies (`beacon-light`, `block`, `devp2p`, `evm`, `genesis`, `mpt`, `rlp`, `statemanager`, `tx`, `util`, `vm`).
- `packages/ethy/src/ai/llamaServerBin.ts` has no `'linux-arm64'` entry in `RELEASE_ASSETS`, and Windows zip extraction (`tar -xf`) does not inspect archive links with `-tvf` before extraction.

1. **Fix standalone CLI & dual ESM/CJS worker resolution:**
   - Switch `packages/ethy/package.json` `"bin": { "ethy": "bin/ethy.mjs" }` (using `git mv` or replacing `bin/ethy.cjs` with `#!/usr/bin/env node\nimport '../dist/esm/cli/main.js'\n`) so `npx @ethereumjs/ethy` runs natively on the ESM build with zero CommonJS wrapper friction.
   - Make `src/net/workerModuleUrl.ts`, `src/sync/snapVerifyWorker.ts`, and `src/custody/parallelSubtreeBuild.ts` safe under **both** ESM and CJS builds (never emitting raw `import.meta.url` inside `dist/cjs/` — e.g. resolve via a small module-URL helper that falls back cleanly to `__filename` in CJS or avoids bare `import.meta` syntax errors when `require('@ethereumjs/ethy')` is loaded in CommonJS consumers!).
   - Complete `references` in `packages/ethy/tsconfig.prod.esm.json` and `packages/ethy/tsconfig.prod.cjs.json` so `npm run build` in `packages/ethy` succeeds cleanly.
   - Verify worker entry resolution in compiled `dist/esm/`: confirm `devp2p` worker, `snapVerifyWorkerEntry.js`, and `subtreeBuildWorkerEntry.js` all resolve to existing `.js` files (zero runtime dependency on `tsx`!).
   - Add an automated standalone build/pack verification test (`test/packSmoke.spec.ts` or script invoked by tests when `dist/esm/cli/main.js` exists, plus `npm run pack:smoke` script) that spawns `node bin/ethy.mjs --help` and `node bin/ethy.mjs --demo --headless` (and tests `npm pack --dry-run` file inclusion of `bin/`, `dist/`, `LICENSE`, `NOTICE`, and worker entry `.js` files).
2. **`linux-arm64` AI binary support (`packages/ethy/src/ai/llamaServerBin.ts`):**
   - Check the official `ggml-org/llama.cpp` release page for tag `b13098` (or confirm whether a verified official `linux-arm64` / `ubuntu-arm64` tarball exists):
     - If an official verified `linux-arm64` tarball exists for `b13098` (with real verified byte count and SHA-256), add `'linux-arm64'` to `RELEASE_ASSETS`.
     - If `b13098` does **not** publish a `linux-arm64` binary, do **not** invent a placeholder hash — either keep `b13098` pinned and emit a crisp, platform-specific message on `linux-arm64` pointing operators to `ETHY_LLAMA_SERVER_BIN`, `--ai local` (Ollama / OpenAI-compatible loopback), or `--ai off`, OR (if verified) bump all 5 platform pins together to a verified `llama.cpp` release that ships official `linux-arm64` binaries. Planner locks whichever path is verifiable offline/cleanly.
3. **Windows portability audit (`llamaServerBin.ts`, `curlDownload.ts`, `tui/session.ts`, `persist/*`):**
   - `llamaServerBin.ts`: run `tar -tvf` + `validateTarVerboseLinks` before `tar -xf` on Windows zip extraction too; ensure `where llama-server` / `where curl` cleanly handles multi-line CRLF output and spaces in paths (`execFileSync` / `spawn` without `shell: true`).
   - `curlDownload.ts`: on `win32`, resolve `curl.exe` explicitly (`where curl.exe` fallback to `curl`) so PowerShell aliases never interfere.
   - `tui/session.ts`: handle Windows Ctrl-Break console signals alongside `SIGINT`/`SIGTERM`, guard `setRawMode(false)` in `try/catch` during abnormal TTY close, and guarantee cursor-show + alt-screen-off sequences flush before exit.
   - `persist/*`: audit any hardcoded POSIX `'/'` path joins or splits so Windows drive paths (`C:\...`) work identically to POSIX paths (add unit tests exercising Windows-style path validation in `validateArchiveEntryPaths` and `atomicFile`).

---

### Track E — Headless / Docker / Origin-Seeder Operations (`SIGTERM`, `/health`, `/metrics`, Container Runbook)

**Codebase findings:**
- `cli/main.ts` has two divergent shutdown functions (`shutdown` for headless vs `shutdownAndWait` for TUI): headless does fire-and-forget `void rpcHandle?.stop()` and `void node.aiRuntime?.stop()`, while TUI skips `dirtyOverlay.flushJournal()` and `runtimeTelemetry.stop()`. Neither flushes `SubtreeCustodyRegistry` / `BucketSegmentEngine` or releases a lockfile.
- `rpc/security.ts` rejects all non-`POST` requests with `405 POST required`, so no `/health` or `/metrics` endpoint exists.

1. **Unified bounded graceful shutdown (`packages/ethy/src/cli/shutdown.ts`, `main.ts`, `headlessSoak.ts`, `rendezvous.ts`):**
   - Extract one idempotent `runGracefulShutdown(deps, opts?: { timeoutMs?: number })` (default `timeoutMs = 5_000`) used by TUI exit, headless `SIGINT`/`SIGTERM`/Windows console-break, and `--rendezvous`:
     1. Stop HTTP/WS RPC server (`rpcHandle.stop()`), health server (if separate), and AI runtime (`aiRuntime.stop()`).
     2. Stop `PeerCoordinator` (flushing `snapStore` buckets & `peerBook`, stopping `txPool`, `hardforkClockTimer`, and `devp2p` worker) and `ConsensusTracker`.
     3. Flush `dirtyOverlay.flushJournal()`, drain in-flight `SubtreeCustodyRegistry` / `BucketSegmentEngine` writes (`flush()` / `close()`), and stop `flightRecorder`, `diskWatchdog`, and `runtimeTelemetry`.
     4. Release `<dataDir>/ethy.lock`.
   - Enforce a hard `5_000 ms` unreferenced deadline timer so Docker `SIGTERM` → `SIGKILL` (`10 s` default) always completes cleanly with exit code `0`. A second `SIGINT`/`SIGTERM` forces immediate lock release + `process.exit(130)`.
   - Make `runHeadlessUntilSignal` await `onShutdown(): Promise<void>` instead of calling a fire-and-forget sync callback!
2. **Operator `/health` & opt-in `/metrics` endpoints (`packages/ethy/src/rpc/opsEndpoints.ts`, `rpc/server.ts`, `cli/args.ts`, `cli/main.ts`, `cli/rendezvous.ts`):**
   - Route `GET /health` (and opt-in `GET /metrics` when `--metrics` is passed) inside `rpc/server.ts` **after** `hostAllowed()` (preserving DNS-rebinding protection) and **before** the JSON-RPC `POST`-only gate:
     - **`GET /health`:** Always enabled when HTTP RPC is on, and also available standalone via `--health-port <port>` (loopback default, respects `--rpc-host` / `--rpc-allow-remote`) when `--no-rpc` or `--rendezvous` is used.
       - JSON body: `{ status: 'ok' | 'degraded' | 'starting', network, mode, phase, headBlock, verifiedBlock, clStatus, peers, custodyBucketsReady, custodyBucketsTotal, diskPressure, uptimeSec, rssMb }`.
       - HTTP status: `200` when `ok` or `degraded` (live/serving, or `--demo`), `503` when `starting` (bootstrapping with `0` peers and no verified block) or `diskPressure === 'paused'`.
     - **`GET /metrics`** (opt-in via `--metrics`, default `false`):
       - Zero-dependency Prometheus text exposition (`text/plain; version=0.0.4; charset=utf-8`) emitting standard gauges/counters: `ethy_up`, `ethy_head_block`, `ethy_verified_block`, `ethy_peers_connected`, `ethy_custody_buckets_ready`, `ethy_custody_buckets_total`, `ethy_rpc_requests_total`, `ethy_rpc_errors_total`, `ethy_rpc_ws_subscriptions`, `ethy_process_rss_bytes`, `ethy_disk_free_bytes`, `ethy_disk_paused`, `ethy_event_loop_lag_p99_ms`, `ethy_uptime_seconds`.
       - Never leaks secrets, peer IPs, or local user paths.
3. **Minimal Container & Origin-Seeder Packaging:**
   - Add **`packages/ethy/Dockerfile`** (multi-stage `node:22-slim`, non-root `node` user, `SIGTERM` stop signal, `VOLUME /data`, container health check probing `GET /health`, default entrypoint running `node /app/packages/ethy/bin/ethy.mjs --headless --data-dir /data`).
   - Add **`packages/ethy/docker-compose.seeder.yml`** example showing a `--full --headless --public --metrics` origin seeder + a `--rendezvous --health-port 8546` seed node.
   - Document the new flags (`--min-disk-gb`, `--metrics`, `--health-port`), `ethy.lock` behavior, and Docker seeder quick-start concisely in `packages/ethy/README.md` and `cli/args.ts` usage text.

---

### Verification & CI Gates

All tests must remain **100% offline, deterministic, and fast** (no live network, no real multi-GB downloads, no root privileges):

1. **`packages/statemanager` (separate D-008 commit):**
   - Unit tests for `forgetUnresolvedKeys()` proving cached account/storage entries are evicted cleanly without creating tombstones or proven-empty markers, and subsequent open-world reads trigger a miss.
   - `npm run tsc`, `npm test`, public API snapshot check (`statemanager.json`), `npm run lint:diff`, `npm run spellcheck`.
2. **`packages/ethy`:**
   - `test/dataLifecycleOps.spec.ts` covering:
     - `dataDirLock`: exclusive lock acquire/release, live-PID contention throws `DataDirLockedError`, stale dead-PID lock is reclaimed cleanly, corrupt recent vs old lock handling, idempotent release never deletes another PID's lock.
     - `diskWatchdog`: `ok` → `warn` (triggers stale-pivot / `.tmp` / old log / excess `bal-tail` pruning) → `paused` → hysteresis recovery back to `ok` via injected `statfsFn`.
     - `atomicFile`: durable write + `fsync` + rename leaves zero `.tmp` leftovers on success or error; migrated writers (`peerBook`, `nodeKey`, `userConfig`, `dataDirMeta`, `balTailArchive`, `snapStore`) survive reload cleanly.
     - `bucketHealth`: corrupting bucket `0x3`'s `.seg` dual-headers or account slab magic quarantines and resets **only** bucket `0x3` while buckets `0x0..0x2` remain `'done'` and readable; trailing partial 136B record truncates cleanly without resetting the bucket.
     - `reorgCoordinator`: open-world `frame.unresolved` account & storage keys are evicted on `ReorgUndoLog.rewindTo()` (neither stale post-block value nor false zero).
     - `gracefulShutdown`: awaits async RPC/AI stop, flushes `dirtyOverlay`/`snapStore`/`peerBook`, releases `ethy.lock`, respects `timeoutMs` bound even if a subsystem hangs, and is idempotent on double signal.
     - `opsEndpoints`: `GET /health` returns `503` while starting or disk-paused and `200` when ready, enforces `Host` allowlist (`403` on evil Host), and does not weaken JSON-RPC `POST`/`415`/`Origin` rules; `GET /metrics` returns `404` unless `--metrics` enabled and valid Prometheus exposition text when enabled.
     - Cross-platform & packaging: `bin/ethy.mjs --help` + `--demo --headless` smoke test against built `dist/esm/`, CJS import safety check (`workerModuleUrl` / worker modules), `linux-arm64` asset/fallback check, and Windows zip/path validation tests.
   - Full `packages/ethy` suite green, `npm run build` clean in `packages/ethy`, `npm run tsc --workspaces`, `npm run lint:diff`, `npx @biomejs/biome check`, and `npm run spellcheck`.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

### Design Refinements (D-198)

Inspected `cli/main.ts` (two shutdowns; headless `onShutdown` is sync), `cli/rendezvous.ts` (own data dir, atomic rename without `fsync`), `cli/headlessSoak.ts`, `rpc/security.ts` (`405` before any `GET`), `persist/*` writers, `custody/segmentFrame.ts` (`pickValidHeader`, `INDEX_RECORD_BYTES = 48`), `persist/snapStore.ts` account journals (`accounts/<nibble>.bin` / `<nibble>.*.seg`, magic + `136`-byte records), `custody/bucketSegmentEngine.ts` (`tries/<nibble>/shards` under `snapStore.dataRoot()` which is `networks/<net>`), `FlatStateManager.assignRootAccountShard` (a `undefined` write inserts a tombstone), `balUndo.ts` (`revertBalUndo` leaves `frame.unresolved` in place), `reorgCoordinator.ts` `rewindTo`, `bin/ethy.cjs`, `clientMeta.ts` (the `Function` trick that already keeps `import.meta` inside a string), `llamaServerBin.ts` `RELEASE_ASSETS` (four platforms, tag `b13098`), and `tsconfig.prod.*.json` (only `common`).

1. **One lock per data directory.** `<dataDir>/ethy.lock` covers every network under that root because they share `node-key.txt`. `--rendezvous` locks its own directory (`--datadir`, else `~/.ethy/rendezvous/<network>`). `--demo` does not lock and does not start the watchdog: `createEthyNode` already skips `ensureDataDirSchema` when `demo` is set.
2. **The lock is written through the exclusive descriptor.** `openSync(path, 'wx', 0o600)`, write the JSON, `fsyncSync`, `closeSync`. A later `writeFileSync` on the path is a race.
3. **Unknown liveness errors stay locked.** A missing-process error means the recorded process is gone. A permission-denied error means it is alive under another user — never steal. Any other `process.kill(pid, 0)` error is treated as alive. A lock file that is not valid JSON is stale only when its mtime is older than `2_000` ms; a younger corrupt file is another starter mid-write.
4. **`createEthyNode` stays lock-free unless asked.** Parallel tests keep today's behavior. SDK callers pass `acquireLock: true`. The CLI acquires the lock itself and does not set that flag (a second acquire would deadlock on our own file).
5. **Free space is available blocks times block size.** Use the stat field for space a non-root process can use, not the field that includes root-only blocks. One GiB is `1024 ** 3` bytes. `--min-disk-gb 0` disables the watchdog. `NaN`, `Infinity`, and negatives throw `EthereumJSErrorWithoutCode`.
6. **Paused is a write gate, not a process exit.** JSON-RPC reads, the TUI, and `/health` stay up. New snap ingestion, ETHY chunk writes, shadow pivots, AI downloads, and flight-recorder appends wait. In-flight `fsync` may finish. `resourceWatchdog` is unchanged.
7. **Do not tombstone an open-world miss.** `deleteAccount` / `putAccount(undefined)` inserts `_tombstones` and the next read looks like a real empty account. `forgetUnresolvedKeys` drops the cache entry and clears tombstone and proven-empty marks. It does not flush the dirty hook (that would persist the reorged-out value).
8. **Quarantine is per bucket, not per shared shard.** Delete `networks/<net>/tries/<nibble>/` and that nibble's account journal files only. Do not delete `storage/shard-*.bin` files that mix nibbles.
9. **Keep llama.cpp `b13098`.** Do not add a `linux-arm64` row and do not bump the other four pins. This pass did not verify an official arm64 archive byte count and digest, and WP-21 forbids a placeholder hash. Missing platforms get a fixed hint toward `ETHY_LLAMA_SERVER_BIN`, `--ai local`, or `--ai off`.
10. **CommonJS must not parse `import.meta`.** Follow `clientMeta.ts`: the token lives only inside a `Function` body string. `@ts-ignore` on a bare `import.meta.url` still emits a `SyntaxError` in `dist/cjs`.

### Design locks

| Lock | Value |
| --- | --- |
| Commits | **1** `@ethereumjs/statemanager` (`forgetUnresolvedKeys` + snapshot + tests). **2** `packages/ethy` Tracks A–E. No other packages. Zero new dependencies |
| Lock path | `<dataDir>/ethy.lock`, mode `0o600` |
| Lock JSON | `{ pid, startedAt, network, mode, hostname }`. `mode` is `tui`, `headless`, `dev`, `genesis`, or `rendezvous` |
| Stale grace | `2_000` ms, and only for unreadable or corrupt JSON |
| Steal retries | `2` exclusive-create retries after a stale unlink |
| Release | Unlink only when the file's `pid` is still `process.pid`. Idempotent |
| `--min-disk-gb` | Default `2`. `0` disables. Finite and `>= 0` |
| Warn band | `minBytes <= free < minBytes * 1.5` |
| Pause | `free < minBytes` after one reclaim attempt |
| Resume | Stay paused until `free >= minBytes * 1.15`, then reclassify with the `1.5` line |
| Tick | Boot once, then every `60_000` ms. The timer must not keep the process alive |
| Temp age while running | `10 * 60_000` ms. Startup sweep after the lock uses age `0` (this process holds the directory) |
| BAL prune floor | Only if still under the warn line after the cheaper deletes. Keep segments that contain `latest - 256n` or newer. If `latest < 256n`, keep the tail |
| Atomic temp name | Same directory, `${basename}.${pid}.${seq}.tmp` |
| Windows rename | `3` attempts on permission-denied, busy, or access-denied, `20` ms `Atomics.wait` between them |
| Shutdown budget | `5_000` ms. Second `SIGINT` / `SIGTERM` / Windows break: release the lock and `process.exit(130)` |
| Health HTTP | `200` for `ok` and `degraded`. `503` for `starting` or `diskPressure === 'paused'` |
| Metrics | Off unless `--metrics`. `404` otherwise. No paths, peer addresses, or secrets |

### Implementation order

1. **Commit boundary 1 — `statemanager`.** `forgetUnresolvedKeys` and its tests. Public API snapshot updates. Do this before the Ethy reorg test, which imports the method.
2. **Track C writer + Track A lock**, then startup sweep. Later tracks call `writeFileAtomicDurable` and `acquireDataDirLock`.
3. **Track B watchdog**, then the five write gates.
4. **Track C bucket health**, called from `main.ts` after the lock and before `startPeerCoordinator`.
5. **Track E shutdown**, then `/health` and `/metrics` (shutdown must stop the health server).
6. **Track D packaging** last, so `bin/ethy.mjs --help` and `--demo --headless` exercise the flags and the lock skip.
7. One spec file `test/dataLifecycleOps.spec.ts` with a `describe` per track, plus `test/packSmoke.spec.ts` which skips unless `ETHY_PACK_SMOKE=1`.

### Track A — `<dataDir>/ethy.lock`

#### New [`src/persist/dataDirLock.ts`](../src/persist/dataDirLock.ts)

```ts
export class DataDirLockedError extends Error {
  readonly lockPath: string
  readonly pid?: number
  readonly network?: string
  readonly startedAt?: string
}

export type DataDirLockHandle = {
  readonly lockPath: string
  release(): void
}

export function acquireDataDirLock(
  dataDir: string,
  opts: { network: string; mode: 'tui' | 'headless' | 'dev' | 'genesis' | 'rendezvous' },
): DataDirLockHandle
```

`mkdir` the data directory first (`recursive`). Payload is one JSON object plus a trailing newline. `hostname` is `os.hostname()`. `startedAt` is `new Date().toISOString()`.

Algorithm:

1. Try `openSync(lockPath, 'wx', 0o600)`. On success, write, `fsync`, close, return a handle whose `release` is safe to call twice.
2. If the file already exists, read it.
3. Valid JSON and `process.kill(pid, 0)` succeeds, or fails with anything other than a missing-process error: throw `DataDirLockedError` with message `Data directory <dir> is already in use by Ethy (PID <pid>, network <net>). Stop that process or pass --datadir <other-path>.` Use the on-disk `network` when present.
4. Valid JSON and the process is gone: unlink and retry the exclusive create. After `2` failed retries, throw `DataDirLockedError` (two starters raced and the other won).
5. Unreadable or invalid JSON: if `Date.now() - mtimeMs >= 2_000`, treat as stale (step 4). Otherwise throw `DataDirLockedError` with no pid.
6. `release()` reads the file, parses `pid`, unlinks only on a match, and ignores a missing file. Never unlink a different pid.

`process.once('exit', () => handle.release())` is registered by the caller, not inside `acquire`, so unit tests can skip it. The CLI and rendezvous register it.

#### Wiring

- [`src/cli/main.ts`](../src/cli/main.ts): after network resolution and **before** `loadUserConfig` / `createEthyNode` (those write `config.json` and `meta.json`). Skip when `cli.demo`. `mode` is `dev` if `--dev`, else `genesis` if `--genesis`, else `headless` if `--headless`, else `tui`. On `DataDirLockedError`, write the message to stderr and `process.exit(1)`.
- [`src/cli/rendezvous.ts`](../src/cli/rendezvous.ts): acquire with `mode: 'rendezvous'` immediately after `dataDir` is chosen, before `readOrCreateNodeKey`.
- [`src/core/createEthyNode.ts`](../src/core/createEthyNode.ts): add `acquireLock?: boolean` to `CreateEthyNodeOptions`. When true and not `demo`, acquire (`mode` from `headless`) and stash `node.dataDirLock`. Default `false`.

### Track B — Disk watchdog

#### Flag — [`src/cli/args.ts`](../src/cli/args.ts)

`--min-disk-gb <number>` on `EthyCliArgs` as `minDiskGb: number`, default `2`. Parse with `Number`. Reject missing, `NaN`, non-finite, and `< 0` via `EthereumJSErrorWithoutCode`. `0` is legal. Document it in `printEthyUsage` on the datadir line.

#### New [`src/persist/diskWatchdog.ts`](../src/persist/diskWatchdog.ts)

```ts
export type DiskPressureState = 'ok' | 'warn' | 'paused'

export type DiskPressure = {
  state: DiskPressureState
  freeBytes: number
  minBytes: number
  reclaimedBytes: number
  lastCheckedAt: number
}

export function diskWritesPaused(spine: { diskPressure?: DiskPressure }): boolean

export function startDiskWatchdog(opts: {
  dataDir: string
  network: string
  minDiskGb: number
  spine: EthySpine
  notices?: NoticeBoard
  statfsFn?: (path: string) => { availableBlocks: number; blockSize: number }
  nowFn?: () => number
  intervalMs?: number
}): { checkNow(): DiskPressure; stop(): void }
```

`minDiskGb === 0`: set `spine.diskPressure` to `{ state: 'ok', freeBytes: 0, minBytes: 0, reclaimedBytes: 0, lastCheckedAt }`, do not arm a timer, `checkNow` stays `ok`.

Otherwise `minBytes = minDiskGb * 1024 ** 3`. `freeBytes` is available blocks times block size (the non-root field on `fs.statfs`). Multiply with `BigInt` and convert with `Number` when the product is a safe integer, else use `Number.MAX_SAFE_INTEGER`. The injected `statfsFn` returns `{ availableBlocks, blockSize }` so tests never call the real disk. Map those two fields from Node's stat result in the default implementation. Stat the network directory when it exists, else `dataDir`, else `path.dirname(dataDir)`.

Transitions (evaluate on boot and each tick):

| Current | Free space | Action |
| --- | --- | --- |
| `ok` or `warn` | `>= 1.5 * min` | `ok`. `notices.clear('disk-warn')` and `clear('disk-paused')` |
| `ok` or `warn` | warn band | `warn`. Run `pruneReclaimableDiskSpace` (10 min temp age). Post notice key `disk-warn`, level `warn`, no expiry. Diagnostic subsystem `disk` |
| `ok` or `warn` | `< min` | Prune once, stat again. Still `< min` → `paused` and notice key `disk-paused`, level `alert`, text includes the free GiB, the floor, and `--min-disk-gb`. Else fall through to `warn` or `ok` |
| `paused` | `< 1.15 * min` | Stay `paused`. Do not prune again |
| `paused` | `>= 1.15 * min` | Leave `paused`. Classify with the `1.5` line. Clear `disk-paused` |

`reclaimedBytes` is the byte sum of unlinked files on that tick (directory sizes via `stat` of files only; a pivot directory sums its files). `stop()` clears the timer and is idempotent.

`pruneReclaimableDiskSpace(dataDir, network, opts)` is exported for tests. Order, stopping early once a re-stat is back in `ok` is **not** required; run the list, then the caller re-stats:

1. Stale pivot directories under `networks/<net>/pivots/` whose folder name is not the active `stateRoot` and not `previousStateRoot` from `active.json`. If `active.json` is missing or has no `stateRoot`, delete nothing in `pivots/`.
2. `*.tmp` under `dataDir` and `networks/<net>` older than the age cutoff. Do not follow symlinks whose resolved path leaves `dataDir`.
3. `models/*.part` older than the cutoff only when `opts.modelDownloadActive !== true`. The running watchdog passes `true` while `spine.managedAi?.phase === 'downloading'`.
4. Rotated flight-recorder backups: `logs/*.1.log` and `logs/*.1.jsonl`. Keep the live `ethy.log`, `errors.log`, and `events.jsonl`.
5. Only if steps 1–4 ran and the caller says `stillBelowWarn`: `bal-tail/seg-*.bin` under the **active** pivot whose segment start is `< latest - 256n`, then rewrite `manifest.bin` through `writeFileAtomicDurable` (Track C) so `earliest` matches the oldest remaining segment. Never delete the segment that contains `latest`. Use `segmentStart` / `BAL_SEGMENT_BLOCKS` from `balRetentionPolicy.ts`. A missing tail is a no-op.

#### Spine and gates

Add `diskPressure?: DiskPressure` to `EthySpine` in [`src/spine/types.ts`](../src/spine/types.ts).

Call `diskWritesPaused(spine)` at the start of the function that **begins a new disk batch** (not every `writeFile` inside it):

- Snap account scheduling in [`src/sync/accountSync.ts`](../src/sync/accountSync.ts) (`schedule`).
- ETHY chunk persist in [`src/sync/ethySwarmSync.ts`](../src/sync/ethySwarmSync.ts) (the method that writes a proven chunk).
- [`src/sync/shadowRefresh.ts`](../src/sync/shadowRefresh.ts): a paused spine is ineligible, same as a low `freeBytes` result. Pass the spine in from `swarmRuntime.ts` (that file already calls `statfsSync` for shadow free space; leave that check, and add the pause flag).
- Managed model download start in [`src/ai/modelStore.ts`](../src/ai/modelStore.ts) (or the caller that starts it): do not begin a download while paused. The `512 MiB` `hardwareCheck.ts` probe stays as the AI-install preflight; it is not the node watchdog.
- [`src/persist/flightRecorder.ts`](../src/persist/flightRecorder.ts): `append` returns immediately when paused. The constructor takes an optional `writesPaused?: () => boolean`.

[`src/cli/main.ts`](../src/cli/main.ts) starts the watchdog after `createEthyNode` when not `demo`, and `stop()`s it inside Track E shutdown. Store the handle on a local, not a new public field, unless shutdown needs it — a local closed over by `runGracefulShutdown` is enough.

### Track C — Durable metadata, one bucket, open-world eviction

#### New [`src/persist/atomicFile.ts`](../src/persist/atomicFile.ts)

```ts
export function writeFileAtomicDurable(
  filePath: string,
  data: string | Uint8Array,
  opts?: { mode?: number; fsync?: boolean },
): void

export function writeJsonAtomicDurable(
  filePath: string,
  value: unknown,
  opts?: { mode?: number },
): void
```

`writeJsonAtomicDurable` writes `JSON.stringify(value)` plus a newline (match today's pretty printers: if the existing caller passed `JSON.stringify(value, null, 2)`, keep that indent at the call site by passing the string into `writeFileAtomicDurable` instead). Default `fsync: true`. `mode` defaults to `0o666` masked by the process umask, except callers that pass `0o600` (`node-key.txt`).

Steps: `mkdir` parent; open `${filePath}.${pid}.${seq}.tmp` with `wx`; write the full buffer; `fsync` unless `fsync: false`; close; `rename` onto `filePath`. On Windows permission-denied, busy, or access-denied, wait `20` ms (`Atomics.wait` on a 4-byte `SharedArrayBuffer`) and retry up to `3` times. On failure, unlink the temp in `finally` if it is still there. After a successful rename, best-effort `fsync` the parent directory and ignore invalid-argument, is-a-directory, and permission-denied (Windows).

Export `sweepStaleTempFiles(dataDir, opts: { maxAgeMs: number; modelParts: boolean }): number` for the startup sweep and for tests. Startup (`main.ts` and `rendezvous.ts`, right after a successful lock): `maxAgeMs: 0`, `modelParts: true`. Do not delete anything under `bin/`.

#### Migrate these writers

Replace the in-place `writeFileSync(target)` and the `writeFile` + `rename` pairs. Do not send bulk segment appends (`bulkShardWriter`, `BucketSegmentEngine` shard payloads, journal appends) through this helper.

| File | What changes |
| --- | --- |
| [`dataDirMeta.ts`](../src/persist/dataDirMeta.ts) | `writeAtomicDoc` becomes `writeFileAtomicDurable` |
| [`snapStore.ts`](../src/persist/snapStore.ts) | The local `writeAtomicDoc` (~line 155) and the whole-file `writeFileSync` of a BAL blob (~line 3168) if that call replaces the file rather than appending |
| [`peerBook.ts`](../src/persist/peerBook.ts) | The direct `writeFileSync(this._path, …)` (~line 665) |
| [`userConfig.ts`](../src/persist/userConfig.ts) | Temp + rename (~line 172) |
| [`nodeKey.ts`](../src/persist/nodeKey.ts) | Direct write (~line 27), pass `mode: 0o600` |
| [`balTailArchive.ts`](../src/persist/balTailArchive.ts) | `writeManifest` temp + rename |
| [`dirtyOverlayStore.ts`](../src/persist/dirtyOverlayStore.ts) | Journal temp + rename |
| [`storageShardEty2.ts`](../src/persist/storageShardEty2.ts) | Index temp + rename |
| [`sharedCodeStore.ts`](../src/persist/sharedCodeStore.ts) | Code temp + rename |
| [`ai/llamaServerBin.ts`](../src/ai/llamaServerBin.ts) | `writeVerifiedManifest` |
| [`cli/rendezvous.ts`](../src/cli/rendezvous.ts) | `writeExportAtomic` |
| [`staty/statyStore.ts`](../src/staty/statyStore.ts) | Three temp + rename sites (same crash hole, missed by the audit list) |
| [`custody/parallelSubtreeBuild.ts`](../src/custody/parallelSubtreeBuild.ts) | Checkpoint JSON temp + rename |

#### New [`src/persist/bucketHealth.ts`](../src/persist/bucketHealth.ts)

```ts
export type BucketHealth = { ok: true; truncatedRecords?: number } | { ok: false; reason: string }

export function verifyBucketDiskIntegrity(
  networkDir: string,
  snapStore: SnapPivotStore | undefined,
  bucket: number,
): BucketHealth

export function quarantineAndResetBucket(
  networkDir: string,
  snapStore: SnapPivotStore,
  bucket: number,
  reason: string,
): void
```

`verifyBucketDiskIntegrity` (headers and sizes only):

- Trie shards: `BucketSegmentEngine.shardsDirForBucket(networkDir, bucket)`. For each `*.seg`, read `128` bytes and require `pickValidHeader` to return a header. For each `*.idx`, first `12` bytes are the index header already used by the engine, and `(size - 12) % 48 === 0`. A missing shards directory is healthy.
- Account journals for the active pivot: `accounts/<nibble>.bin` and `accounts/<nibble>.*.seg`. Magic must equal `BINARY_ACCOUNT_JOURNAL_MAGIC`. If the magic matches and `(size - magicLen) % 136 !== 0`, truncate the file to the last full record, count it in `truncatedRecords`, leave the bucket healthy. If the magic does not match, `{ ok: false, reason }`. A missing journal is healthy.

`quarantineAndResetBucket`:

- `rm` `networkDir/tries/<nibble>` recursively. `BucketSegmentEngine.invalidateBucketCache(networkDir, bucket)`.
- Unlink only `accounts/<nibble>.bin` and `accounts/<nibble>.*.seg` on the active pivot. Do not touch other nibbles. Do not touch shared `storage/shard-*.bin`.
- On `buckets.json` for the active pivot, set that `SerializedBucket` to `status: 'pending'`, `accountsLoaded: 0`, empty `currentLastHash`, drop `subRanges`. Other indexes stay as they are.
- On `active.json`, set `custodyPlanes[<nibble hex>]` to `{ accounts: false, code: false, storage: false }`, clear bit `bucket` on `ethyBucketsBitmask`, delete `custodyBucketSource[<nibble>]`. Do not flip `baseSyncComplete` off for the whole node.
- Add `SnapPivotStore.resetBucketForResync(bucket)` that performs those two JSON updates and the file deletes under the pivot, so tests do not hand-edit private paths. `quarantineAndResetBucket` calls it plus the trie delete.

[`src/cli/main.ts`](../src/cli/main.ts) runs buckets `0..15` after the node exists (so `snapStore` is open) and before `startPeerCoordinator`. On `ok: false`, quarantine, `notices.post` key `bucket-health-<n>`, level `alert`, text `Bucket 0x<hex> failed integrity check (<reason>); reset for automatic re-sync while keeping remaining buckets intact`, and `recordDiagnostic` subsystem `persist`. On `truncatedRecords`, diagnostic level `info` only. Sync already treats `pending` plus a cleared plane as work; do not add a second scheduler.

#### Open-world eviction — `@ethereumjs/statemanager` first

[`packages/statemanager/src/flatStateManager.ts`](../../statemanager/src/flatStateManager.ts):

```ts
forgetUnresolvedKeys(unresolved: BalUnresolvedUndo | undefined): void
```

`undefined` or empty lists return immediately. Account key is `bytesToUnprefixedHex(this.keccak(address.bytes))` via the existing private hasher (`accountHashHex`). Storage key is `` `${accountHashHex}:${bytesToUnprefixedHex(keccak(setLengthLeft(slot, 32)))}` `` (same as `storageKey` / `slotHashHex`).

For each account key, private `dropCachedAccountKey`:

- Release the arena slot and delete the shard entry. Adjust `_residentCount` / `_logicalAccountCount` only when a slot was actually removed (same arithmetic as the `binary === undefined` branch, **without** `_tombstones.add`).
- `_tombstones.delete`, `clearProvenEmptyAccount`, `_pinnedKeys.delete`, drop from the unpinned queue, `_dirtyAccounts.delete`. Do **not** call `flushDirtyAccountBeforeEvict` or `onEvictDirtyAccount`.
- Overlay (`_parent !== undefined`): `overlayShard.delete` and `_localAccountKeys.delete`. Do not `set(key, undefined)`.

For each storage key: delete the resident slot entry and `originalStorageCache` entry for that pair. `_provenEmptyStorage.delete`. Do not `putStorage` of zeros.

Update [`config/public-api-snapshots/statemanager.json`](../../../config/public-api-snapshots/statemanager.json) so the new method is the only snapshot diff.

Tests in [`packages/statemanager/test/flatStateManager.spec.ts`](../../statemanager/test/flatStateManager.spec.ts) (and a short case in `balUndo.spec.ts` only if the frame fixture is already there):

- Put an account and a non-zero slot, call `forgetUnresolvedKeys` with those keys. `getAccount` does not return the old account. The tombstone set and proven-empty set do not contain the key (assert through behavior: a following `getAccount` on a `local-only` manager throws `StateMissUnavailableError` rather than returning `undefined` from a tombstone, and `getStorage` throws rather than returning 32 zero bytes).
- A sibling account that was not listed is still readable.
- Calling `deleteAccount` still tombstones (no regression).

#### Ethy call site

[`src/sync/reorgCoordinator.ts`](../src/sync/reorgCoordinator.ts) `rewindTo`: immediately after `await revertBalUndo(frame, stateManager)`, call `stateManager.forgetUnresolvedKeys(frame.unresolved)`.

Regression in `dataLifecycleOps.spec.ts`: build a frame whose pre-read throws `StateMissUnavailableError` (so the key is `unresolved`, not `accounts[].prev`). Apply a post-block account and slot. `revertBalUndo` leaves them. `rewindTo` then drops them. A later read is a miss, not the post-block value and not a zero slot. `StatyWriteIndex.restoreKeys` still runs.

### Track D — Packaging and portability

#### ESM binary

Add [`bin/ethy.mjs`](../bin/ethy.mjs):

```js
#!/usr/bin/env node
import '../dist/esm/cli/main.js'
```

Remove [`bin/ethy.cjs`](../bin/ethy.cjs). `package.json` `"bin": { "ethy": "bin/ethy.mjs" }`.

#### Module URL without a CJS syntax error

New helper in [`src/net/workerModuleUrl.ts`](../src/net/workerModuleUrl.ts) (do not add a second module if this file can hold it):

```ts
export function readCallerModuleUrl(): string | undefined
```

Implement with the same `Function` string `clientMeta.ts` uses for `import.meta.url`, and a second `Function` for `__filename` → `pathToFileURL`. No bare `import.meta` token outside a string.

`ethyCallerModuleUrl()` returns `readCallerModuleUrl()` or throws `EthereumJSErrorWithoutCode` with a one-line message. [`src/sync/snapVerifyWorker.ts`](../src/sync/snapVerifyWorker.ts) and [`src/custody/parallelSubtreeBuild.ts`](../src/custody/parallelSubtreeBuild.ts) stop assigning `import.meta.url` at top level. Their `*_MODULE_URL` constants become `readCallerModuleUrl() ?? ''`, and the worker spawn path already falls back to `snapVerifyWorkerEntry.js` / `subtreeBuildWorkerEntry.js` beside the compiled file. Keep that fallback. When the URL is empty, `workerExecArgv` must not throw at import time (only when a worker is actually spawned without a resolvable entry).

#### Project references

[`tsconfig.prod.esm.json`](../tsconfig.prod.esm.json) and [`tsconfig.prod.cjs.json`](../tsconfig.prod.cjs.json) `references`, alphabetical, both flavors:

`beacon-light`, `block`, `common`, `devp2p`, `evm`, `genesis`, `mpt`, `rlp`, `statemanager`, `tx`, `util`, `vm`.

Each path is `../<name>/tsconfig.prod.<flavor>.json`. Those twelve files exist. `@noble/*` and `@awasm/noble` are not project references.

#### `linux-arm64`

Leave `RELEASE_ASSETS` and `LLAMA_CPP_RELEASE_TAG` as they are. Add:

```ts
export function unsupportedLlamaPlatformHint(platform: string, arch: string): string
```

Used when `llamaServerAssetForPlatform` returns `undefined` and a managed install was requested. The string names the `platform-arch` pair, `ETHY_LLAMA_SERVER_BIN`, `--ai local`, and `--ai off`. No URL, no hash.

#### Windows

- [`llamaServerBin.ts`](../src/ai/llamaServerBin.ts) `extractArchive` for `zip` on `win32`: run `tar -tvf` and `validateTarVerboseLinks` **before** `tar -xf`, same as `tar.gz`. `listArchiveEntries` / `where` output splits on `/\r?\n/`. `execFileSync` / `spawn` stay `shell: false`.
- [`src/ai/curlDownload.ts`](../src/ai/curlDownload.ts): on `win32`, resolve `curl.exe` via `where.exe` (not `where`, which can hit a PowerShell alias). Fall back to `curl.exe` on `PATH`. Take the first non-empty line, trim CR.
- [`src/tui/session.ts`](../src/tui/session.ts): also listen for the Windows console-break signal on the same path as `SIGINT` / `SIGTERM`. `setRawMode(false)` inside `try/catch`. Write `CURSOR_SHOW` and `ALT_SCREEN_OFF` inside `try/catch` so a dead TTY still reaches process shutdown.
- Path joins in the new `atomicFile` / `bucketHealth` / `dataDirLock` modules use `node:path` only. Extend `validateArchiveEntryPaths` tests with a `C:\...` entry (already rejected) and a same-volume relative entry that must pass on the logic, not on a real Windows host. The unit test feeds path strings; it does not need `win32`.

#### Smoke

[`package.json`](../package.json) script `pack:smoke`: build the package (`npm run build`), then `ETHY_PACK_SMOKE=1 npx vitest run test/packSmoke.spec.ts -c ../../config/vitest.config.mts`.

[`test/packSmoke.spec.ts`](../test/packSmoke.spec.ts): when `ETHY_PACK_SMOKE` is unset, `it.skip` the body so `npm test` stays offline and does not require `dist/`. When set:

- `node bin/ethy.mjs --help` exits `0` and stdout contains `Usage:`.
- `node bin/ethy.mjs --demo --headless` prints one `ethy_discovery_soak` JSON line. Send `SIGTERM` after the first line (or let the test's existing short lifetime end). Exit `0`. `--demo` must not create `ethy.lock`.
- `npm pack --dry-run --json` file list includes `bin/ethy.mjs`, `dist/esm/cli/main.js`, `dist/esm/sync/snapVerifyWorkerEntry.js`, `dist/esm/custody/subtreeBuildWorkerEntry.js`, `LICENSE`, `NOTICE`. It must not be the only way the worker paths are checked: also `existsSync` those three files.
- A CJS safety check reads `dist/cjs/net/workerModuleUrl.js`, `dist/cjs/sync/snapVerifyWorker.js`, and `dist/cjs/custody/parallelSubtreeBuild.js`, strips quoted strings, and asserts the remainder has no `import.meta`.

`npm run build` in `packages/ethy` must succeed with the completed references. Default `npm test` does not run the pack smoke.

### Track E — Shutdown, health, containers

#### New [`src/cli/shutdown.ts`](../src/cli/shutdown.ts)

```ts
export type GracefulShutdownDeps = {
  stopRpc?: () => Promise<void>
  stopHealth?: () => Promise<void>
  stopAi?: () => Promise<void>
  stopCoordinator?: () => void | Promise<void>
  stopConsensus?: () => void
  flushDirty?: () => void | Promise<void>
  flushSubtree?: () => Promise<void>
  stopFlightRecorder?: () => void
  stopDiskWatchdog?: () => void
  stopTelemetry?: () => void
  releaseLock?: () => void
}

export function runGracefulShutdown(
  deps: GracefulShutdownDeps,
  opts?: { timeoutMs?: number },
): Promise<void>
```

Default `timeoutMs` is `5_000`. Idempotent: a second call returns the same promise. Order:

1. `stopRpc`, `stopHealth`, `stopAi` (each `.catch(() => {})`).
2. `stopCoordinator` (today this already `flushBuckets` + `peerBook.flush` + `txPool.stop` + hardfork timer + `client.stop`) and `stopConsensus`.
3. `flushDirty` (`dirtyOverlay.flushJournal`), `flushSubtree` (`BucketSegmentEngine.flushBackground` for open buckets — expose it from the coordinator stop **or** call `subtreeRegistry` if a public `flush()` is added; prefer extending the existing coordinator `stop()` so main.ts does not reach into private fields). Then `stopFlightRecorder`, `stopDiskWatchdog`, `stopTelemetry`.
4. `releaseLock` in a `finally`, including when the timeout wins.

Race the work against a timer that does not keep the process alive. On timeout, release the lock and resolve (exit `0` from the CLI). Do not `process.exit` inside this function except through the signal helper below.

`installShutdownSignals(run: () => Promise<void>): void` listens for `SIGINT`, `SIGTERM`, and the Windows console-break signal. The first signal starts `run`. A second signal calls `releaseLock` (pass it in) and `process.exit(130)`.

Delete the local `shutdown` and `shutdownAndWait` in `main.ts`. Headless and TUI `finally` both `await runGracefulShutdown(...)`. [`headlessSoak.ts`](../src/cli/headlessSoak.ts): `onShutdown: () => Promise<void>`, and `await opts.onShutdown()` before `resolve`. Also listen for the Windows console-break signal. [`rendezvous.ts`](../src/cli/rendezvous.ts) uses the same helper (stop the devp2p client, release the lock). `aiRuntime.stop` may run from both TUI `cleanup` and this helper; swallow a second call.

Coordinator `stop()` gains the subtree / segment `flushBackground` await. If `stop` must stay sync for current callers, return that promise from an async `stopAsync` used only by shutdown. Prefer one async `stop(): Promise<void>` if every caller can await it; the signal path already will. Grep callers and await them. The shutdown path must wait for the flush.

#### Health and metrics

New [`src/rpc/opsEndpoints.ts`](../src/rpc/opsEndpoints.ts):

```ts
export type HealthBody = {
  status: 'ok' | 'degraded' | 'starting'
  network: string
  mode: string
  phase: string
  headBlock: string | null
  verifiedBlock: string | null
  clStatus: string | null
  peers: number
  custodyBucketsReady: number
  custodyBucketsTotal: number
  diskPressure: DiskPressureState | 'off'
  uptimeSec: number
  rssMb: number
}

export function healthSnapshot(spine: EthySpine, opts: { mode: string; startedAtMs: number; demo: boolean }): {
  httpStatus: 200 | 503
  body: HealthBody
}

export function renderPrometheus(spine: EthySpine, opts: { startedAtMs: number }): string
```

Status rules, first match:

| Condition | `status` | HTTP |
| --- | --- | --- |
| `diskPressure.state === 'paused'` | `degraded` | `503` |
| not demo, `peers === 0`, and `lastVerifiedBlockNumber === undefined` | `starting` | `503` |
| demo, or phase `HEAD_FOLLOWING` | `ok` | `200` |
| otherwise (syncing, have peers or a verified block) | `degraded` | `200` |

`custodyBucketsReady` is the count of set bits in `closedBucketsMask ?? ethyBucketsBitmask ?? 0`. `custodyBucketsTotal` is `custodyDialCount ?? 16`. Block numbers are decimal strings or `null`. `diskPressure` is `off` when the watchdog is disabled. `rssMb` is `process.memoryUsage().rss / (1024 * 1024)` rounded to one decimal.

Prometheus text (`text/plain; version=0.0.4; charset=utf-8`), one gauge or counter per line, `# TYPE` lines included, no labels that carry paths or addresses:

`ethy_up` (`1` when HTTP status would be `200`, else `0`), `ethy_head_block`, `ethy_verified_block`, `ethy_peers_connected`, `ethy_custody_buckets_ready`, `ethy_custody_buckets_total`, `ethy_rpc_requests_total`, `ethy_rpc_errors_total`, `ethy_rpc_ws_subscriptions`, `ethy_process_rss_bytes`, `ethy_disk_free_bytes`, `ethy_disk_paused` (`0`/`1`), `ethy_event_loop_lag_p99_ms` (from `runtimeHealth.eventLoopP99Ms`, else `0`), `ethy_uptime_seconds`.

#### Server routing — [`src/rpc/server.ts`](../src/rpc/server.ts) and [`src/rpc/security.ts`](../src/rpc/security.ts)

In the HTTP callback, **before** `applyRpcRequestPreflight`:

1. `hostAllowed` — on failure, the existing `403` JSON-RPC error (`Host header not allowed`). Ops routes do not skip this.
2. If `Origin` is present and not `corsOriginAllowed`, `403` the same way. A missing `Origin` is allowed (curl, Docker).
3. `GET` or `HEAD` on `/health` → JSON body, the status from `healthSnapshot`. `HEAD` sends no body.
4. `GET` or `HEAD` on `/metrics` → `404` `text/plain` `metrics disabled\n` unless the server was started with `metrics: true`. When enabled, the Prometheus body.
5. Anything else falls through to today's preflight (`POST` only, `415`, `OPTIONS`).

Add `metrics?: boolean` to `StartJsonRpcOpts`. `--metrics` sets it. Default false.

`--health-port <0..65535>` on the CLI. `0` binds an ephemeral port (tests). The bind host is `--rpc-host` (default loopback). A non-loopback host still requires `--rpc-allow-remote`. When RPC is on, `/health` is on the RPC port; `--health-port` is an **extra** server that serves only `/health` and `/metrics` (no JSON-RPC). When `--no-rpc` or `--rendezvous`, `--health-port` is the only listener. Unset means no extra port. Share one `createOpsServer` helper so the security checks are not copied by hand.

#### Containers and docs

[`Dockerfile`](../Dockerfile) at the package, build context = monorepo root (state that in a one-line comment):

- Stage `build`, `node:22-slim`, `npm ci`, `npm run build -w @ethereumjs/ethy`.
- Stage `run`, `node:22-slim`, copy the repo install from the build stage, `USER node`, `VOLUME /data`, `EXPOSE 8545`, stop signal `SIGTERM`.
- The image health check uses `node -e` and `fetch('http://127.0.0.1:8545/health')` (slim has no curl). Success is HTTP `200`.
- `ENTRYPOINT ["node", "/app/packages/ethy/bin/ethy.mjs"]`.
- `CMD ["--headless", "--data-dir", "/data"]`.

[`docker-compose.seeder.yml`](../docker-compose.seeder.yml):

- `seeder`: command `--full --headless --public --metrics --min-disk-gb 2 --data-dir /data`, ports `8545` and `30303` (`30303` udp+tcp).
- `rendezvous`: command `--rendezvous --health-port 8546 --data-dir /rendezvous`, port `8546`.

Both use the image's `node` user. This file is an example; do not wire it into CI.

[`README.md`](../README.md) capability row for data lifecycle stays **Partial** until the implementer lands the code. Add a short "Ops" paragraph: `--min-disk-gb`, `--metrics`, `--health-port`, what `ethy.lock` means, and the two docker commands. Usage text in `args.ts` gains the three flags.

[`THREAT-MODEL.md`](../THREAT-MODEL.md) one sentence under the existing WP-25 pointer: `/health` and `/metrics` use the same Host allowlist and loopback default as JSON-RPC, and metrics omit paths and peer addresses. Do not invent a disclosure contact.

### Tests — [`test/dataLifecycleOps.spec.ts`](../test/dataLifecycleOps.spec.ts)

All offline. Use `fs.mkdtempSync` under `os.tmpdir()` and delete in `afterEach`. Inject `statfsFn` / `nowFn`. Do not spawn a live devp2p node.

| Describe | Cases |
| --- | --- |
| `dataDirLock` | Second acquire throws `DataDirLockedError` while the first handle is open. Release lets a new acquire succeed. A lock whose pid is not a live process is replaced. A corrupt lock with mtime `now` throws. A corrupt lock with mtime `now - 5_000` is replaced. `release` after swapping the file's pid to `pid + 1` leaves that file in place. Double `release` does not throw |
| `diskWatchdog` | Injected free bytes walk `ok` → `warn` (stale pivot, old `.tmp`, `*.1.log`, and an old `seg-0.bin` with `latest` high enough go away; active and previous pivots stay) → `paused` (scheduler helper `diskWritesPaused` is true) → free space at `1.2 * min` returns to `warn` or `ok` and paused is false. `minDiskGb: 0` never pauses. Negative CLI parse throws |
| `atomicFile` | Successful write leaves no `.tmp`. A rename that throws (pass a directory as the destination parent that is a file, or a mock is unnecessary: point `filePath` at a missing parent and confirm the helper creates it, then a second case unlinks a read-only temp by making the destination a directory so rename throws) leaves no temp. `peerBook`, `nodeKey` (`mode` `0o600`), `userConfig`, `dataDirMeta`, and a manifest round-trip through the migrated helpers load the same bytes back |
| `bucketHealth` | Three bucket journals with valid magic. Corrupt bucket `3` `.seg` dual-header (write `128` zero bytes) or a bad account magic: only nibble `3` is reset to `pending` and its trie dir is gone; nibbles `0..2` stay `done` and readable. A valid magic plus `100` extra trailing bytes truncates to the record boundary and does not reset the bucket |
| `reorgCoordinator` | The unresolved-key case in Track C |
| `gracefulShutdown` | A dep that returns a promise resolves before the function resolves. A dep that never resolves still finishes before `timeoutMs + 250` and still calls `releaseLock`. Two overlapping calls share one run (`releaseLock` count is `1`) |
| `opsEndpoints` | `starting` and `paused` are `503`. A spine with a verified block is `200`. Evil `Host` on a tiny `createOpsServer` (or `startJsonRpcServer`) is `403`. `POST` with a wrong content type is still `415`. `GET /metrics` is `404` until `metrics: true`, then the body contains `ethy_up` and does not contain the temp directory path |

`linux-arm64`: `llamaServerAssetForPlatform('linux', 'arm64')` is `undefined`, and `unsupportedLlamaPlatformHint('linux', 'arm64')` contains `ETHY_LLAMA_SERVER_BIN` and `--ai off`. `validateTarVerboseLinks` rejects a zip-style line whose link target is `C:\Windows\system.ini` and accepts a sibling `llama.dll -> llama.0.dll` style relative target. `validateArchiveEntryPaths` rejects `C:/escape` and `..\..`.

### Explicit non-goals

- No new npm dependency.
- No llama.cpp tag bump and no invented arm64 digest.
- No change to JSON-RPC method behavior, CORS defaults, or the `POST` / `415` rules.
- No deletion of shared storage shards and no `--fresh` of healthy buckets.
- No Docker build in unit CI.
- No edit to `devp2p`, `vm`, or `util` in this package.

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
