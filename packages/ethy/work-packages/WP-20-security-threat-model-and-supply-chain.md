# WP-20: Security, Threat Model & Supply-Chain Hardening

- **Status:** `SKETCH` *(Requires dedicated Coordinator audit round to promote `SKETCH` → `SCOPING` → `READY_FOR_PLANNING` before Planner handoff)*
- **Holistic Domain:** `#6 Security, Threat Model & Supply Chain` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-16h` (`DONE`), `WP-17`, `WP-19`
- **Coordinator:** Gemini 4 Neon
- **Planner:** *(unassigned until scoping closes)*
- **Implementer:** *(unassigned)*

---

## 1. Initial Sketch & Observed Gaps (To Be Expanded in Dedicated Audit Round)

### Why This Package Exists
While Ethy's cryptographic state verification (S0/S1 Merkle, BAL, and BLS sync-committee checks) is strong, a production Ethereum node + local AI binary connected to user wallets exposes **four non-consensus attack surfaces** where concrete code gaps were observed during the 2026-12-02 holistic sweep.

### Observed Gaps to Audit & Close
1. **Unverified Native Executable & Model Downloads (Supply-Chain RCE Risk):**
   - `packages/ethy/src/ai/llamaServerBin.ts:22-51` downloads prebuilt `llama-server` release archives (`17–25 MB`) from GitHub Releases and executes the extracted binary checking **only `expectedBytes`** — zero pinned `SHA-256` verification.
   - `packages/ethy/src/ai/modelStore.ts` validates only the 4-byte `GGUF` magic header + `minValidBytes` without a pinned `SHA-256` checksum in production (**D-126**).
   - **Target:** Pin per-platform `SHA-256` digests for managed `llama-server` archives and the default `Qwen3.5-2B` GGUF model, verify before extraction/execution, and document explicit opt-out flags for custom local builds.
2. **Local JSON-RPC Browser Exposure & DNS Rebinding (`packages/ethy/src/rpc/server.ts:124-126`):**
   - Currently sets unconditional `Access-Control-Allow-Origin: *` and performs zero `Host` header validation.
   - Any open browser tab can silently query `http://127.0.0.1:8545` (fingerprinting Ethy, flooding `eth_call` / cold-miss traffic, or mounting DNS-rebinding attacks).
   - **Target:** Strict loopback `Host` allowlist (`localhost`, `127.0.0.1`, `[::1]`) and opt-in `--rpc-cors-domain` (defaulting to no wildcard `*`, matching Geth/Reth defaults) while keeping browser wallets / extensions working cleanly.
3. **On-Chain Prompt Injection into Local AI (`storyNarrator.ts`, `momentDetector.ts`, `identityResolver.ts`):**
   - Untrusted, attacker-authored on-chain strings (calldata UTF-8 graffiti, ERC-20 `name()`/`symbol()`, ENS labels) flow into `Qwen3.5-2B` prompts.
   - A malicious transaction can inject social-engineering directives (fake bridge hacks, phishing URLs) into the live TUI Dispatch Feed.
   - **Target:** Explicit untrusted-data delimiter framing, strict sanitization + output URL/phishing guardrails, and an adversarial prompt-injection test suite.
4. **P2P Transport & Topology Hardening (`@ethereumjs/devp2p`):**
   - **Snappy Decompression Bomb Audit:** Verify `MAX_ETHY_MESSAGE_BYTES` / RLPx frame limits are enforced *before* allocating large decompressed buffers (checking the Snappy length-prefix uncompressed header up front).
   - **Eclipse & Subnet Diversity:** Add `/16` IPv4 (and `/32` IPv6) subnet diversity caps across `RLPx` active peer slots and `PeerBookStore` so a single attacker subnet cannot monopolize all `20` slots.

### Open Questions for the Dedicated Scoping Round
- Should `ethy` publish a standalone `SECURITY.md` / threat-model section detailing exact trust boundaries (P2P peers, Beacon REST endpoints, local RPC callers, and local AI)?
- How should `--rpc-cors-domain` behave for common local developer workflows (`localhost:*`, browser wallet extensions)?

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Blocked until Coordinator promotes status from `SKETCH` → `SCOPING` → `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
