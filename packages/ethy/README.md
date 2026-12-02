# `@ethereumjs/ethy`

Execution-free, cryptographically verified Ethereum state and intelligence node powered by **Unified Custody `ETHY/0`**, **EIP-7928 Block-Level Access Lists (`eth/71` BALs)**, a **BLS12-381 Consensus Light Client (`@ethereumjs/beacon-light`)**, a default-on **JSON-RPC 2.0 + EVM sandbox (`:8545`)**, an optional **local AI Chain Storyteller**, and a zero-log terminal cockpit.

> **Status:** Active engineering preview — live on **Sepolia (Amsterdam)** with Mainnet-scale storage, load, security, NAT/bootstrap, and wallet-interop hardening actively tracked in [`HOLISTIC-MATRIX.md`](./HOLISTIC-MATRIX.md) (`WP-17`–`WP-25`).

## Core Architecture at a Glance

- **Unified Custody `ETHY/0` (`--custody <1..16>`, default `2`):** Boot live in minutes via rolling `eth/71` BALs, custody `2/16` (`1/8th`) of Ethereum state in the background with live `1/16th` `BinaryPathMPT` subtrees and 512-byte `[h_0..h_f]` root assembly, resolve cold misses in 1 hop from bucket custodians, and serve verified proofs/chunks back to the swarm with **zero `snap/1` dependency** in default mode (opt-in `--full` for `16/16` 100% local privacy).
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
- `--demo` — offline synthetic progression (zero network I/O)
- `--headless` — programmatic / server mode without TUI
- `--no-ai` / `--ai` / `--ollama` — control optional local AI storyteller mode

## Capabilities & Production Readiness

This public snapshot summarizes our 10-domain engineering matrix ([`HOLISTIC-MATRIX.md`](./HOLISTIC-MATRIX.md)), re-verified before every release via [`WP-25`](./work-packages/WP-25-holistic-release-readiness-gate.md):

| Area | Status Today | What Works Now vs. Active Hardening |
| --- | :---: | --- |
| **Cryptographic State & Consensus Verification** | **Strong** | MPT proofs, `BinaryPathMPT` subtrees, EIP-7928 BAL apply, BLS12-381 CL sync-committee verification, and strict false-zero RPC/tx safety are implemented and oracle-tested (`WP-04i`–`WP-16h`). |
| **Custody Swarm, Clocks & Chain Reorg Safety** | **Implemented (`WP-17`)** | Unified `ETHY/0` `v0.4` custody sync, bucket-first activation, bounded guest cap, anti-mask-lie QoS probes, lagged `0x0d`/`0x0e` gossip, majority-first assembly, finality-gated `2G` streaming macro exports, and 2-tier `64`-block reorg rewind + Tier-2 pivot replay are implemented and tested (`WP-17` `DONE`). |
| **Mainnet Binary Storage Engine** | **Implemented (`WP-18`)** | 256-shard binary trie segments (`<= 512` files/bucket, dual-header CRC recovery, background compaction, 32 MiB `GlobalNodeCache`), `O(1)` append-only indexed `ETYS`/`ETY2` storage shards with bounded cold reads, and streaming k-way slab builds + `DiskBackedSlabLeafStore` are implemented and tested (`WP-18` `DONE`). |
| **Mainnet Load, Memory & Scale Assurance** | **Hardening (`WP-19`)** | Core crypto/MPT/BAL/EVM engines exceed Mainnet `12 s` budgets by `10×–1,000×`; durable dirty-overlay eviction, bounded multi-week RAM, `O(1)` witness fold, `0x0b` cold `SLOAD` batching, paginated `v0.4.2` manifests, and 4-tier load/soak gates are scoped in `WP-19`. |
| **Security, Threat Model & Supply Chain** | **Planned (`WP-20`)** | Core crypto boundaries are verified; pinned `SHA-256` verification for managed AI downloads, strict JSON-RPC `Host`/`Origin` defenses, on-chain LLM prompt-injection guards, and P2P `/16` subnet diversity are queued in `WP-20`. |
| **Home-Router NAT & Day-0 Mainnet Bootstrap** | **Planned (`WP-21`)** | Loopback and public-peer `ETHY/0` meshes work today; home-NAT bidirectional serving, optional UPnP/NAT-PMP + reachable `ETHY_PEX`, `--rendezvous` seeds, and EIP-1459 DNS ENR trees are queued in `WP-21`. |
| **Live Hardfork Rollover & Schema Evolution** | **Planned (`WP-22`)** | Current Amsterdam fork works cleanly; live timestamp fork transitions without restart, CL weak-subjectivity recovery + bootstrap quorum, and unified disk schema versioning are queued in `WP-22`. |
| **Wallet / Dapp RPC Interop & Privacy Model** | **Partial (`WP-23`)** | Core HTTP JSON-RPC (`eth_call`, `eth_estimateGas`, `eth_getLogs` 64b, `eth_sendRawTransaction`) works today; `eth_getProof` (EIP-1186), `ws://` `eth_subscribe`, `stateOverride`, deeper receipt history, and formal Closed/Open-World privacy mitigations are queued in `WP-23`. |
| **Data Lifecycle, Crash Recovery & Ops** | **Partial (`WP-24`)** | TUI, `--headless`, and resume coordinator work today; `<dataDir>/ethy.lock`, disk-full watchdog, single-bucket self-healing, `linux-arm64` / Windows packaging, and Docker/systemd `/health` ops are queued in `WP-24`. |

## Docs

- [`HOLISTIC-MATRIX.md`](./HOLISTIC-MATRIX.md) — 10-domain production readiness matrix & recurring release gate history
- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — system architecture, `EthySpine`, TUI, and protocol integration
- [`PROGRESS.md`](./PROGRESS.md) — active roadmap (`WP-17`–`WP-25`), decision log (`D-001`…), and completed foundation (`WP-00`–`WP-16h`)
- [`work-packages/README.md`](./work-packages/README.md) — full work-package dependency graph & handoff rules
- [`AGENTS.md`](./AGENTS.md) — entrypoint for coding agents
