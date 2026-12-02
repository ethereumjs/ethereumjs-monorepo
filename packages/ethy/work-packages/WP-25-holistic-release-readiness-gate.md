# WP-25: Holistic Release Readiness Gate (Recurring Pre-Release Meta-Package)

- **Status:** `RECURRING_GATE` *(Re-executed before `v0.1` / `v1.0` and repeated before every major release; never permanently closed)*
- **Holistic Domains:** **All 10 Domains (`#1`–`#10`)** ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** Target release milestone packages (`WP-17`–`WP-24` for Mainnet/v1 readiness; scoped subset allowed with explicit waivers for early preview releases)
- **Coordinator:** Gemini 4 Neon
- **Planner / Implementer:** *(Invoked only if a gate check uncovers a release blocker)*

---

## 1. Purpose & Execution Procedure

`WP-25` is Ethy's permanent **pre-release safety net**. Instead of relying on memory before shipping a new release, every release candidate runs this exact checklist against [`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md) so regressions, unexamined blind spots, or stale public documentation are caught systematically.

### Step 1 — Automated Code, Security & Scale Gates
1. **Standard Monorepo Gates:**
   - `npm run tsc`, `npm test`, Biome, ESLint, and `npm run spellcheck` green in `@ethereumjs/ethy` and all touched `@ethereumjs/*` workspace packages.
   - `npm audit --omit=dev --audit-level=high` clean; zero unapproved runtime dependencies (`dependencies.mdc` + `security.mdc` S3 zero-WASM-in-library invariant verified).
2. **4-Tier Performance & Load Gates (`WP-19`):**
   - **Tier 1:** `packages/ethy/test/perfInvariants.spec.ts` green in CI (`< 2 s`).
   - **Tier 2:** `NODE_OPTIONS="--max-old-space-size=1024" npm run perf:scale` green (streaming trie build, mega-contract ingest/lookup, 7,200-block BAL soak with flat heap slope, concurrent RPC/witness burst).
   - **Tier 3:** `npm run perf:soak` multi-node loopback soak green (`0` unexpected disconnects, `0` `SUBPROTOCOL_ERROR`s, `p99` event-loop lag `< 50 ms`).
   - **Tier 4:** `/diagnose` runtime telemetry confirms bounded RSS & event-loop lag during live smoke runs.

### Step 2 — 10-Domain Holistic Matrix Walkthrough
Evaluate every domain (`#1` through `#10`) in [`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md) and assign **`PASS`**, **`WAIVED (documented)`**, or **`BLOCKER`**:

| # | Domain | Release Verification Check |
| :-: | :--- | :--- |
| **1** | **Cryptographic Correctness** | MPT / `BinaryPathMPT` / BAL / BLS12-381 / false-zero oracle suites green; zero weakened vectors. |
| **2** | **Swarm Balance, Clocks & Reorgs** | `ethy-sim` custody swarm gates + 2-tier reorg rewind & finality-gated export tests green; `ETHY-0-SPEC.md` aligned. |
| **3** | **Protocol Evolution & Hardforks** | Active chain configs (`Mainnet`, `Sepolia`, `Hoodi`) current; live timestamp fork rollover & CL weak-subjectivity tests green. |
| **4** | **Storage Engine & Disk** | Disk bloat `<= 1.6×`, linear storage write amplification, crash tail-truncation recovery verified. |
| **5** | **Mainnet Load & Memory** | Tier 1–3 gates green; zero silent `FlatStateManager` eviction losses; all caches bounded. |
| **6** | **Security & Supply Chain** | Managed `llama-server` & GGUF `SHA-256` pins verified; RPC `Host`/`Origin` defenses active; prompt-injection & Snappy-bomb tests green. |
| **7** | **NAT Topology & Day-0 Bootstrap** | NAT/public asymmetry tested; `ETHY_PEX` private-IP filter active; Day-0 bootstrap endpoints/DNS verified for target networks. |
| **8** | **Privacy Boundaries** | Closed- vs Open-World guarantees accurately documented; `nodeId` bucket derivation & multi-custodian rotation verified. |
| **9** | **Wallet, Dapp & Developer RPC** | Live smoke check against MetaMask / browser wallets / Foundry `cast` / `ethers.js` (`eth_call`, `eth_getProof`, logs, tx broadcast). |
| **10** | **Data Lifecycle & Cross-Platform Ops** | `<dataDir>/ethy.lock`, disk-full guard, atomic metadata, `npm pack` standalone CLI smoke test, and graceful `SIGTERM` verified. |

### Step 3 — Public Documentation & Release Sign-Off
1. Refresh the public **"Capabilities & Production Readiness"** table in [`packages/ethy/README.md`](../README.md) so it honestly reflects every `PASS` and `WAIVED` domain.
2. Append a dated release snapshot row to [`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md) § 3.
3. Verify any remaining `WAIVED` limitations are explicitly disclosed in the release notes / `CHANGELOG.md`.

---

## 2. Release Run Log

*(Each executed release gate adds a short dated summary here and a row in `HOLISTIC-MATRIX.md` § 3.)*
