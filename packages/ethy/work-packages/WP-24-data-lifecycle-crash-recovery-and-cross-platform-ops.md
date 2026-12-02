# WP-24: Data Lifecycle, Crash Recovery, Disk Guardrails & Cross-Platform Ops

- **Status:** `SKETCH` *(Requires dedicated Coordinator audit round to promote `SKETCH` → `SCOPING` → `READY_FOR_PLANNING` before Planner handoff)*
- **Holistic Domain:** `#10 Data Lifecycle, Packaging, Portability & Ops` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-18`, `WP-19`, `WP-22`
- **Coordinator:** Gemini 4 Neon
- **Planner:** *(unassigned until scoping closes)*
- **Implementer:** *(unassigned)*

---

## 1. Initial Sketch & Observed Gaps (To Be Expanded in Dedicated Audit Round)

### Why This Package Exists
Before `npx @ethereumjs/ethy` is used by hundreds of developers across macOS, Linux, Windows, Raspberry Pi / ARM64 servers, and Docker containers, operational edge cases — disk full, accidental double-launch, unclean power loss, and headless server monitoring — must fail safely instead of corrupting state.

### Observed Gaps to Audit & Close
1. **Multi-Instance `<dataDir>` Process Lock:**
   - Opening two terminals and running `ethy` twice currently shares `<dataDir>` silently — both processes race on `active.json`, `buckets.json`, `bal-tail/`, `peers.json`, and `node-key.txt` (duplicating NodeIDs and risking corruption).
   - **Target:** Acquire an exclusive `<dataDir>/ethy.lock` PID lockfile on boot (with stale-PID detection and a crisp user-facing message suggesting `--data-dir`).
2. **Disk-Space Watchdog (Disk-Full Safety & Auto-Pruning):**
   - Only `modelStore.ts` currently checks free disk space (`512 MB` buffer); `SnapPivotStore`, `balTailArchive`, and `DiskPathNodeStore` have no free-space floor.
   - **Target:** Periodic free-disk check (`fs.statfs`), configurable minimum disk reserve (e.g. `2 GiB`), graceful pause + `NoticeBoard` warning before disk-full errors, and automated cleanup of stale pivot generations / expired temp files.
3. **Crash-Recovery & Single-Bucket Self-Healing:**
   - Audit every metadata writer (`active.json`, `buckets.json`, `peers.json`, `config.json`, `bal-tail/manifest.bin`) for strict atomic `write(.tmp) → fsync → rename` discipline.
   - Add targeted single-bucket quarantine & re-sync if a disk checksum fails on startup, rather than forcing `--fresh` on the entire node.
4. **Cross-Platform Packaging & Portability (macOS / Linux ARM64 / Windows):**
   - Add missing **`linux-arm64`** prebuilt asset entry in `packages/ethy/src/ai/llamaServerBin.ts` (for AWS Graviton, Apple Silicon Docker containers, and Raspberry Pi 5).
   - Audit Windows compatibility: PowerShell/`tar`/`unzip`/`curl` fallbacks, path separators, raw TTY/ANSI rendering in Windows Terminal, and signal teardown.
   - Verify standalone `npx @ethereumjs/ethy` packaging (`files`, `bin/ethy.cjs`, worker entry resolution outside the monorepo workspace!).
5. **Headless / Docker / Origin-Seeder Operations:**
   - Clean `SIGTERM`/`SIGINT` graceful shutdown flushing dirty overlays, trie batches, and peer book cleanly within `< 5 s`.
   - Lightweight `/health` and optional Prometheus/JSON metrics endpoint for operators running headless `--full` seeders or `--rendezvous` nodes.

### Open Questions for the Dedicated Scoping Round
- Should Ethy ship an official minimal `Dockerfile` / Compose example for `--full` seeders and `--rendezvous` nodes?
- What is the cleanest CI test for verifying `npm pack` tarball execution outside the monorepo (`npx` smoke test)?

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Blocked until Coordinator promotes status from `SKETCH` → `SCOPING` → `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
