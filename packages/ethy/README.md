# `@ethereumjs/ethy`

Execution-free, cryptographically verified Ethereum state and intelligence node powered by **Unified Custody `ETHY/0`**, **EIP-7928 Block-Level Access Lists (`eth/71` BALs)**, a **BLS12-381 Consensus Light Client (`@ethereumjs/beacon-light`)**, a default-on **JSON-RPC 2.0 + EVM sandbox (`:8545`)**, an optional **local AI Chain Storyteller**, and a zero-log terminal cockpit.

> **Status:** Active engineering preview — live on **Sepolia (Amsterdam)** with Mainnet-scale storage, load, custody gap-fill, security, NAT/bootstrap, and wallet-interop hardening actively tracked in [`HOLISTIC-MATRIX.md`](./HOLISTIC-MATRIX.md) (`WP-17`–`WP-26`).

## Core Architecture at a Glance

- **Unified Custody `ETHY/0` (`--custody <1..16>`, default `2`):** Boot live in minutes via rolling `eth/71` BALs, custody `2/16` (`1/8th`) of Ethereum state in the background with live `1/16th` interior-only `BinaryPathMPT` subtrees and 512-byte `[h_0..h_f]` root assembly, resolve cold misses in 1 hop from bucket custodians, and serve verified proofs/chunks back to the swarm. By default, automatic per-bucket `SNAP/1` gap-fill closes any missing custody buckets on bootstrap and immediately unmounts `snap/1` (never used for cold misses); use `--ethy-only` for strict zero-`snap/1` operation or `--full` for `16/16` 100% local privacy. See the [`ETHY/0` specification](https://github.com/ethereumjs/protocols/blob/main/devp2p/ETHY-0-SPEC.md) — including [how `ETHY/0` compares to `SNAP/1` and could inform future unified state-sync protocols](https://github.com/ethereumjs/protocols/blob/main/devp2p/ETHY-0-SPEC.md#11-relationship-to-snap1--ecosystem-state-sync-evolution).
- **Cryptographic Verification End-to-End:** Merkle inclusion/exclusion/range proofs (`@ethereumjs/mpt`), EIP-7928 BAL hash verification, BLS12-381 Sync Committee verification (`@ethereumjs/beacon-light`), and strict false-zero safety (unresolved Open-World misses return JSON-RPC `-32000`, never a fake `0x0` balance or nonce).
- **Local JSON-RPC + EVM Sandbox:** Default-on `http://127.0.0.1:8545` serving head state, 64-block history, fee oracle, on-demand `@ethereumjs/evm` simulation (`eth_call`, `eth_estimateGas`, `eth_createAccessList`), and P2P transaction broadcast (`eth_sendRawTransaction`).
- **Optional Local Chain Intelligence:** Zero-dep Layer 1 signal/anomaly engine + contract fingerprinting/ENS resolution + optional local LLM (`Qwen3.5-2B` or local Ollama/OpenAI endpoint, cleanly disabled in `No AI` full-width mode).

## Quick Start

From the monorepo root (after `npm install`):

```bash
npm run build --workspace=@ethereumjs/devp2p   # required for live P2P (worker thread)
npx tsx packages/ethy/src/cli/main.ts sepolia --demo
```

Live Sepolia (opens real `devp2p` sockets; omit `--demo`):

```bash
npm run build --workspace=@ethereumjs/devp2p
npx tsx packages/ethy/src/cli/main.ts sepolia
```

Or via the built CLI:

```bash
npx ethy sepolia --demo
```

Common flags:

- `--custody <1..16>` — custody bucket count (default `2`; `--full` = `16`)
- `--ethy-only` / `--snap-bootstrap` — strictly disable transient `snap/1` gap-fill, or opt in to Day-0 `--full` origin seeding via `snap/1`
- `--datadir <path>` / `--fresh` — choose a custom state directory or start with a clean local state
- `--connect <enode://...>` — dial a specific `ETHY/0` peer directly on startup
- `--demo` — offline synthetic progression (zero network I/O)
- `--headless` — programmatic / server mode without TUI
- `--no-rpc` / `--rpc-port <port>` — disable or relocate the local JSON-RPC server (default `127.0.0.1:8545`)
- `--no-ai` / `--ai` / `--ollama` — control optional local AI storyteller mode

## Capabilities & Production Readiness

This public snapshot summarizes our 10-domain engineering matrix ([`HOLISTIC-MATRIX.md`](./HOLISTIC-MATRIX.md)), re-verified before every release via [`WP-26`](./work-packages/WP-26-holistic-release-readiness-gate.md):

| Area | Status Today | What Works Now vs. Active Hardening |
| --- | :---: | --- |
| **Cryptographic State & Consensus Verification** | **Strong** | MPT proofs, `BinaryPathMPT` subtrees, EIP-7928 BAL apply, BLS12-381 CL sync-committee verification, and strict false-zero RPC/tx safety are implemented and oracle-tested (`WP-04i`–`WP-16h`). |
| **Custody Swarm, Clocks & Chain Reorg Safety** | **Implemented (`WP-17` / `WP-20` / `WP-20a`)** | Unified `ETHY/0` `v0.4.2` custody sync, bucket-first activation, bounded guest cap, anti-mask-lie QoS probes, lagged `0x0d`/`0x0e` gossip, majority-first assembly, finality-gated `2G` streaming macro exports, 2-tier `64`-block reorg rewind + Tier-2 pivot replay (`WP-17` `DONE`), self-terminating per-bucket `SNAP/1` custody gap-fill with `5%` `ETHY/0` preemption, unified `--ethy-only` / `--snap-bootstrap` policy, `npm run ethy:dev-swarm` ring tooling (`WP-20` `DONE`), and 23 real-world lifecycle/swarm/reorg scenarios + `npm run ethy:live-smoke` (`WP-20a` `DONE`). |
| **Mainnet Binary Storage Engine** | **Implemented (`WP-18+`)** | 256-shard binary trie segments (`<= 512` files/bucket, dual-header CRC recovery, background compaction, 32 MiB `GlobalNodeCache`, bounded on-disk binary-search shard index), parallel `worker_threads` 256-shard bulk trie builder with per-shard checkpoint resume, opt-in interior-only `BinaryPathMPT` (`omitLeafNodes`, ~4× smaller trie disk footprint via slab prefix lookup), `O(1)` append-only indexed `ETYS`/`ETY2` storage shards with bounded cold reads, and streaming k-way slab builds + `DiskBackedSlabLeafStore`. |
| **Mainnet Load, Memory & Scale Assurance** | **Implemented (`WP-19+`)** | Durable dirty-overlay eviction (`FlatStateManager` + `DirtyOverlayStore`), bounded LRU sub-maps, non-blocking background slab-to-trie builds with live cockpit progress, spilled/worker-verified `EthyCodeStorageSynchronizer`, `O(1)` `foldWitnessToHead` + batched `0x0b` cold `SLOAD`s, paginated `v0.4.2` manifests (`<= 2,048`/page) + `ServeGovernor`, RPC hot-path fixes, runtime telemetry in `/diagnose`, and `perf:scale`/`perf:soak` gates. |
| **Security, Threat Model & Supply Chain** | **Planned (`WP-21`)** | Core crypto boundaries are verified; pinned `SHA-256` verification for managed AI downloads, strict JSON-RPC `Host`/`Origin` defenses, on-chain LLM prompt-injection guards, and P2P `/16` subnet diversity are queued in `WP-21`. |
| **Home-Router NAT & Day-0 Mainnet Bootstrap** | **Partial (`WP-20` Done / `WP-22` Planned)** | Loopback, public-peer `ETHY/0` meshes, per-bucket `SNAP/1` custody gap-fill, and `npm run ethy:dev-swarm` (`Ring 1` + `Ring 2` anchor runbook) are implemented and tested (`WP-20` `DONE`); home-NAT bidirectional serving, optional UPnP/NAT-PMP + reachable `ETHY_PEX`, `--rendezvous` seeds, and EIP-1459 DNS ENR trees are queued in `WP-22`. |
| **Live Hardfork Rollover & Schema Evolution** | **Planned (`WP-23`)** | Current Amsterdam fork works cleanly; live timestamp fork transitions without restart, CL weak-subjectivity recovery + bootstrap quorum, and unified disk schema versioning are queued in `WP-23`. |
| **Wallet / Dapp RPC Interop & Privacy Model** | **Partial (`WP-24`)** | Core HTTP JSON-RPC (`eth_call`, `eth_estimateGas`, `eth_getLogs` 64b, `eth_sendRawTransaction`) works today; `eth_getProof` (EIP-1186), `ws://` `eth_subscribe`, `stateOverride`, deeper receipt history, and formal Closed/Open-World privacy mitigations are queued in `WP-24`. |
| **Data Lifecycle, Crash Recovery & Ops** | **Partial (`WP-25`)** | TUI, `--headless`, and resume coordinator work today; `<dataDir>/ethy.lock`, disk-full watchdog, single-bucket self-healing, `linux-arm64` / Windows packaging, and Docker/systemd `/health` ops are queued in `WP-25`. |

## Docs

- [`ETHY/0` Wire Specification (`ethereumjs/protocols`)](https://github.com/ethereumjs/protocols/blob/main/devp2p/ETHY-0-SPEC.md) — protocol wire format, verification invariants, and [`SNAP/1` comparison & ecosystem state-sync evolution](https://github.com/ethereumjs/protocols/blob/main/devp2p/ETHY-0-SPEC.md#11-relationship-to-snap1--ecosystem-state-sync-evolution)
- [`HOLISTIC-MATRIX.md`](./HOLISTIC-MATRIX.md) — 10-domain production readiness matrix & recurring release gate history
- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — system architecture, `EthySpine`, TUI, and protocol integration
- [`PROGRESS.md`](./PROGRESS.md) — active roadmap (`WP-17`–`WP-26`), decision log (`D-001`…), and completed foundation (`WP-00`–`WP-16h`)
- [`work-packages/README.md`](./work-packages/README.md) — full work-package dependency graph & handoff rules
- [`AGENTS.md`](./AGENTS.md) — entrypoint for coding agents

## License

Copyright (c) 2026 Holger Drewes.

`@ethereumjs/ethy` is licensed under the **GNU Affero General Public License v3.0 only (`AGPL-3.0-only`)** — see [`LICENSE`](./LICENSE) and [`NOTICE`](./NOTICE).

- **Open-source & community use:** Free to run, inspect, modify, and share under `AGPL-3.0-only` (including local JSON-RPC, EVM simulation, custody swarm participation, and local AI).
- **Commercial licensing:** If you want to embed Ethy in a closed-source wallet/application or operate a proprietary hosted service without `AGPL-3.0` obligations, contact **Holger Drewes** (`holger.drewes@gmail.com`) for a commercial license.
- **Contributions:** External pull requests to `packages/ethy` require a brief Contributor License Agreement (CLA) so dual-licensing remains clean.
- **Libraries & protocol spec:** This license applies solely to `packages/ethy`. Underlying `@ethereumjs/*` workspace packages remain under their respective `MPL-2.0` / `MIT` licenses, and the `ETHY/0` protocol specification stays permissively licensed for independent client implementations.
