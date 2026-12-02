# WP-22: Live Hardfork Transitions, CL Weak-Subjectivity Recovery & On-Disk Schema Evolution

- **Status:** `SKETCH` *(Requires dedicated Coordinator audit round to promote `SKETCH` → `SCOPING` → `READY_FOR_PLANNING` before Planner handoff)*
- **Holistic Domain:** `#3 Protocol Evolution & Live Hardforks` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-05b` (`DONE`), `WP-16h` (`DONE`), `WP-18`
- **Coordinator:** Gemini 4 Neon
- **Planner:** *(unassigned until scoping closes)*
- **Implementer:** *(unassigned)*

---

## 1. Initial Sketch & Observed Gaps (To Be Expanded in Dedicated Audit Round)

### Why This Package Exists
Ethy operates cleanly *within* a single active hardfork (Amsterdam on Sepolia), but real Ethereum nodes must cross **time boundaries** without crashing or corrupting disk state: scheduled timestamp hardforks (Osaka → Amsterdam → post-Amsterdam upgrades), multi-week laptop sleeps past Beacon weak subjectivity, and binary disk-format upgrades.

### Observed Gaps to Audit & Close
1. **Boot-Frozen Hardfork (`packages/ethy/src/net/chainHardfork.ts:21`, `createEthyNode.ts:102`):**
   - `const hardfork = activeHardfork(chain)` is resolved **once at process boot** and threaded statically into `PeerCoordinator`, `RpcBlockWindowStore`, `EthySandbox`, `BalChainStreamer`, `blockBundle.ts`, and `ETHEconomyDataManager`.
   - When a timestamp-scheduled fork activates on a running node:
     - `ETH STATUS` / EIP-2124 `forkHash` stays on the old fork (peers disconnect).
     - Block headers, new transaction types, and EVM `eth_call` rules use the stale hardfork.
   - **Target:** Introduce a dynamic block-aware `Common` helper (`commonForBlock(chain, blockNumber, timestamp)`) across P2P, BAL decode, RPC, and EVM sandbox, plus automatic EIP-2124 `forkHash` rollover in `@ethereumjs/devp2p` when the fork timestamp passes.
2. **CL Weak-Subjectivity Expiry, Bootstrap Quorum & Future CL Forks (`@ethereumjs/beacon-light`):**
   - If a laptop sleeps past the weak-subjectivity period (`~14–27 days`), the persisted sync-committee checkpoint cannot safely bridge without explicit re-bootstrapping.
   - `BeaconLightTransport` currently queries one public Beacon REST endpoint at a time from `defaultEndpoints`, meaning a single compromised endpoint could spoof a fresh bootstrap checkpoint.
   - `packages/beacon-light/src/proofLayout.ts` needs clean forward-handling for post-Amsterdam CL forks so unknown future fork epochs fail loudly with a clear upgrade notice instead of mis-indexing generalized indices.
   - **Target:** Weak-subjectivity age detection + clean recovery UX, `>= 2`-endpoint bootstrap checkpoint cross-check (when multiple endpoints are configured), and explicit unknown-CL-fork version guard.
3. **Unified On-Disk Format Versioning & Non-Destructive Upgrades:**
   - Currently `userConfig.ts:88` silently discards config if `schemaVersion !== 1`, while disk folders (`pivots/`, `tries/`, `bal-tail/`, `code/`, `storage/`) rely on scattered magic bytes with no unified `<dataDir>/meta.json` version manifest.
   - **Target:** Add `<dataDir>/meta.json` (`formatVersion`, `clientVersion`, `network`, `subsystems`) with an explicit migration/rebuild policy so upgrading across `WP-18` storage layouts or future releases never silently corrupts state or forces an unnecessary full wipe.

### Open Questions for the Dedicated Scoping Round
- How does `ETHY/0` negotiate future wire extensions (e.g. `ETHY/1` for Verkle / Binary Trie or post-Amsterdam BAL changes) alongside `ETHY/0`?
- What is the cleanest deterministic test fixture in CI for crossing a live timestamp hardfork boundary mid-run?

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Blocked until Coordinator promotes status from `SKETCH` → `SCOPING` → `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
