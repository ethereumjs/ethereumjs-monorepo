# WP-25: Data Lifecycle, Crash Recovery, Disk Guardrails & Cross-Platform Ops

- **Status:** `READY_FOR_PLANNING` *(Coordinator audit & scoping complete — **D-197**; ready for Planner Grok 4.7)*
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

*(Ready for Grok 4.7 planning pass.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
