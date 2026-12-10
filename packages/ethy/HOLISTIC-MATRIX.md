# Ethy Holistic Production Readiness Matrix (`HOLISTIC-MATRIX.md`)

Permanent engineering source of truth mapping **all 10 domains** required for a production-grade Ethereum client, P2P custody protocol, and local-AI desktop application.

> **How this matrix is used:**
> 1. Every new hardening track or audit round maps explicitly to one or more domains below so nothing slips into blind spots.
> 2. Before every public release (`v0.1`, `v0.2`, `v1.0`, and future major releases), the recurring meta-package **[`WP-26`](./work-packages/WP-26-holistic-release-readiness-gate.md)** re-evaluates all 10 domains, records a dated sign-off row in **§ 3**, and refreshes the public-facing summary in [`README.md`](./README.md).
> 3. Detailed per-package implementation tracking stays in [`PROGRESS.md`](./PROGRESS.md); this file owns the cross-cutting maturity view and release gate criteria.

---

## 1. The 10-Domain Production Client Taxonomy

| Layer | # | Domain | Delimiter / Invariants Checked | Maturity | Primary WP(s) |
| :--- | :-: | :--- | :--- | :---: | :--- |
| **I. Protocol & Consensus** | **1** | **Cryptographic Correctness & Verification** | MPT inclusion/exclusion/range proofs, EIP-7928 BAL hash & apply parity, BLS12-381 Sync Committee verification, strict false-zero safety, `BinaryPathMPT` oracle parity against classic `MerklePatriciaTrie` & `MerkleStateManager`. | **Strong** | `WP-04i`, `WP-05a/b`, `WP-16b/e/f/h` (`DONE`) |
| | **2** | **Swarm Game Theory, Clocks & Reorg Safety** | 16-bucket custody balance (`--custody 2` default), reciprocity & anti-mask-lie probes, `R = 4` / `K = 32` / `F = 64` / `E = 256` / `G = 1,024` / `D = 4,096` clocks, `O(1)` majority-first `0x0e` root assembly, 2-tier reorg rewind (`64`-block `ReorgUndoLog` + finalized-pivot fallback), finality-gated macro exports, and per-bucket `SNAP/1` custody gap-fill + sync-mode unification. | **Implemented** | [`WP-17`](./work-packages/WP-17-custody-protocol-balance-fast-activation-and-swarm-resilience.md) (`DONE`), [`WP-20`](./work-packages/WP-20-per-bucket-snap-gap-fill-sync-unification-and-dev-swarm.md) (`DONE`, **D-166 / D-168**) |
| | **3** | **Protocol Evolution & Live Hardforks** | Dynamic per-block hardfork rollover (Osaka → Amsterdam → future forks) without restart, live EIP-2124 `forkHash` updates, CL weak-subjectivity expiry recovery & multi-endpoint bootstrap quorum, post-Amsterdam CL `proofLayout` guards, unified `<dataDir>/meta.json` disk schema versioning & non-destructive upgrades; plus dynamic `Common` preset-chain discovery, Geth `--genesis` arbitrary networks, standalone `Genesis → BAL` sync (Amsterdam+), Hoodi readiness & local `--dev` BAL producer. | **Implemented (`WP-23` + `WP-23a`)** | [`WP-23`](./work-packages/WP-23-live-hardforks-cl-weak-subjectivity-and-schema-evolution.md) (`DONE`, **D-189 / D-192**), [`WP-23a`](./work-packages/WP-23a-arbitrary-networks-genesis-bal-and-local-devnet.md) (`DONE`, **D-191 / D-193**) |
| **II. Engine & Scale** | **4** | **Storage Engine & Disk Architecture** | 256-shard binary segment `DiskPathNodeStore` v2 + compaction + `GlobalNodeCache`, `O(1)` append-only indexed `EthyStorageStore` & `SnapPivotStore` storage shards (zero `O(N^2)` rewrites, zero `500 MB` sync shard reads), streaming k-way slab build + disk-backed `ExternalLeafStore`. | **Implemented** | [`WP-18`](./work-packages/WP-18-mainnet-binary-storage-engine.md) (`DONE`, **D-161 / D-162**) |
| | **5** | **Mainnet Performance, Load & Memory Stability** | Durable dirty-overlay flush on `FlatStateManager` eviction (zero silent post-pivot BAL rewinds), bounded LRU sub-maps & multi-week flat RSS (`<= 1.5 GB`), pipelined/spilled/worker-verified code/storage sync, `O(1)` `foldWitnessToHead` (`<= 3` BAL reads) + batched `0x0b` cold `SLOAD`s, `ETHY-0-SPEC` `v0.4.2` paginated `0x01`/`0x02` manifests, RPC hot-path fixes, and 4-Tier Performance & Load Assurance Pyramid. | **Implemented** | [`WP-19`](./work-packages/WP-19-mainnet-load-memory-stability-and-scale-assurance.md) (`DONE`, **D-164 / D-165**) |
| **III. Network & Security** | **6** | **Security, Threat Model & Supply Chain** | Pinned `SHA-256` checksum verification & safe extraction for downloaded `llama-server` executables and GGUF models; strict JSON-RPC `Host` / `Origin` / `Content-Type` / DNS-rebinding defenses; on-chain LLM prompt-injection framing, URL filtering & read-only tool allowlist; TUI OSC/CSI/bidirectional escape-sequence sanitization; pre-allocation Snappy decompression-bomb bounds & `/16` IPv4 / `/32` IPv6 P2P Eclipse subnet diversity; Beacon CL REST body-size bounds & authoritative `THREAT-MODEL.md`. | **Implemented** | [`WP-21`](./work-packages/WP-21-security-threat-model-and-supply-chain.md) (`DONE`, **D-175**) |
| | **7** | **Real-World Network Topology, NAT & Day-0 Bootstrap** | Per-bucket `SNAP/1` custody gap-fill + local live-Sepolia multi-node dev-swarm (`WP-20`); home-NAT / carrier-grade NAT inbound asymmetry (~80–90% of laptops), bidirectional outbound-serving reciprocity, public-node inbound-slot scaling (`maxInbound: 32`), Discv4 `PONG` external-IP reflection + optional UPnP / NAT-PMP + IPv6 ENR, reachability-aware `ETHY_PEX`, stateless `--rendezvous` seed & signed EIP-1459 DNS ENR tree (promoted from `WP-09`), `N = 3 → 50 → 1,000+` Mainnet origin-seeder graduation (`WP-22`). | **Done (`WP-20` + `WP-22`)** | [`WP-20`](./work-packages/WP-20-per-bucket-snap-gap-fill-sync-unification-and-dev-swarm.md) (`DONE`), [`WP-22`](./work-packages/WP-22-nat-topology-home-routers-and-day0-bootstrap.md) (`DONE`) |
| | **8** | **Privacy & Information-Leakage Boundaries** | Honest Closed-World (`100%` local privacy on custody buckets) vs. Open-World (`0x0b` cold-miss query visibility to custodians) model, strict `nodeId`-verified bucket assignment (preventing user-wallet nibble leakage in `STATUS`), multi-custodian `0x0b` rotation across redundant peers, `sqrt(N)` `ETH_TX` broadcast fan-out, CL REST privacy posture + credential redaction (`--beacon-url`/`--cl-url`), and `THREAT-MODEL.md` §6. | **Implemented (`WP-24`)** | [`WP-24`](./work-packages/WP-24-wallet-dapp-rpc-ecosystem-and-privacy-boundaries.md) (`DONE`, **D-194 / D-196**) |
| **IV. Ecosystem & Ops** | **9** | **Wallet, Dapp & Developer RPC Ecosystem** | Verified interop with MetaMask, browser wallets, Foundry (`cast`/`forge`), and ethers.js / TypeScript RPC clients; block-wide `logIndex` & per-receipt `logsBloom`, `N + 1` `eth_feeHistory` + percentiles, fixed `eth_getLogs` `-32005` + case-insensitive topics, null-tolerant `eth_call`/`accessList`/`stateOverride`, honest EIP-1186 `eth_getProof`, single-port RFC 6455 `ws://` `eth_subscribe` (origin-guarded) & HTTP filters, `256`-block (`32 MiB`) window, and pending-tx tracking/RBF/rebroadcast. | **Implemented (`WP-24`)** | [`WP-24`](./work-packages/WP-24-wallet-dapp-rpc-ecosystem-and-privacy-boundaries.md) (`DONE`, **D-194 / D-196**) |
| | **10** | **Data Lifecycle, Packaging, Portability & Ops** | `<dataDir>/ethy.lock` multi-instance guard, disk-full free-space floor & auto-pruning (`--min-disk-gb`), durable `fsync` atomic metadata & single-bucket self-healing, PR #4488 `frame.unresolved` reorg eviction, standalone ESM `npx` packaging + `linux-arm64` / Windows compatibility, unified `< 5 s` `SIGTERM` flush, `/health` + `/metrics`, and non-root Docker seeder. | **Implemented (`WP-25`)** | [`WP-25`](./work-packages/WP-25-data-lifecycle-crash-recovery-and-cross-platform-ops.md) (`DONE`, **D-197 / D-198 / D-200**) |

*Maturity scale: `Gap (Sketch)` → `Partial (Sketch)` → `Scoped` → `Planned` → `Implemented` → `Strong` (verified by automated gates + live network check).*

---

## 2. Repeatable Pre-Release Re-Check Protocol (`WP-26`)

Before cutting any public release (or milestone preview), the Coordinator runs **`WP-26`** across every row of **§ 1**:

1. **Automated Gates:**
   - Full `npm run tsc`, `npm test`, Biome, and `npm run spellcheck` green across `@ethereumjs/ethy` and all touched `@ethereumjs/*` workspace packages.
   - Tier 1 CI complexity & memory invariants (`test/perfInvariants.spec.ts`) green.
   - Tier 2 constrained-heap scale suite (`npm run perf:scale` under `--max-old-space-size=1024`) and Tier 3 multi-node loopback soak (`npm run perf:soak`) executed and green for major/beta releases.
2. **Domain-by-Domain Audit (`#1`–`#10`):**
   - Each domain receives an explicit verdict: **`PASS`**, **`WAIVED (documented scope limit)`**, or **`BLOCKER (must resolve before release)`**.
   - Any waived gap (e.g., an experimental preview release shipping before Mainnet DNS bootstrap) MUST be stated plainly in the release notes and in [`README.md`](./README.md).
3. **Public Matrix Sync:**
   - Update the public **"Capabilities & Production Readiness"** table in [`README.md`](./README.md) so external users always see an honest, up-to-date snapshot of what works today vs. what is in active hardening.
4. **Log the Release Snapshot:**
   - Append a dated row to **§ 3** below and record an ADR entry in [`PROGRESS.md`](./PROGRESS.md) if any domain verdict changed.

---

## 3. Release Gate History

| Release / Milestone | Date | Verdict | #1 Crypto | #2 Swarm/Reorg | #3 Hardforks | #4 Storage | #5 Perf/RAM | #6 Security | #7 NAT/Boot | #8 Privacy | #9 RPC/Wallets | #10 Ops/Data | Notes |
| --- | --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| **Post-`WP-16h` Baseline** | 2026-12-02 | `INTERNAL` | Strong | Scoped (`WP-17`) | Sketch (`WP-22`) | Implemented (`WP-18`) | Scoped (`WP-19`) | Sketch (`WP-20`) | Sketch (`WP-21`) | Sketch (`WP-23`) | Sketch (`WP-23`) | Sketch (`WP-24`) | Initial 10-domain holistic baseline established (**D-158**). Sepolia live; Mainnet hardening & pre-beta domains queued cleanly in `WP-17`–`WP-25`. |
