# WP-23: Wallet, Dapp & Developer RPC Ecosystem + Privacy Boundaries

- **Status:** `SKETCH` *(Requires dedicated Coordinator audit round to promote `SKETCH` → `SCOPING` → `READY_FOR_PLANNING` before Planner handoff)*
- **Holistic Domains:** `#8 Privacy & Information-Leakage Boundaries` & `#9 Wallet, Dapp & Developer RPC Ecosystem` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-16h` (`DONE`), `WP-19`, `WP-20`
- **Coordinator:** Gemini 4 Neon
- **Planner:** *(unassigned until scoping closes)*
- **Implementer:** *(unassigned)*

---

## 1. Initial Sketch & Observed Gaps (To Be Expanded in Dedicated Audit Round)

### Why This Package Exists
Ethy's flagship developer and end-user promise is *"start `ethy`, connect MetaMask / browser wallets / Foundry / ethers.js to `127.0.0.1:8545`, and get cryptographically verified, zero-third-party-RPC Ethereum in 2 minutes"*. Achieving frictionless ecosystem interop **and** honest, well-engineered privacy requires closing specific RPC gaps and auditing what information leaves the machine on Open-World queries.

### Observed Gaps to Audit & Close

#### Part A — Wallet, Dapp & Developer RPC Ecosystem (`#9`)
1. **`eth_getProof` (EIP-1186 Cryptographic State Proofs):**
   - Ethy already maintains live `BinaryPathMPT` subtrees, verified 512-byte `RootNode(#A)`, and `0x0b` multi-proofs — exposing `eth_getProof` turns Ethy into a verified proof server for light wallets, Helios, and L2 verifiers at minimal incremental cost.
2. **Real-Time Subscriptions (`ws://` `eth_subscribe` & Filter Polling):**
   - Modern TypeScript RPC libraries and `ethers` v6 rely heavily on `ws://127.0.0.1:8546` (`eth_subscribe("newHeads" | "logs")`) or `eth_newBlockFilter` / `eth_getFilterChanges`.
3. **Wallet Pre-Flight Simulation & Recent History Depth:**
   - Support EIP-standard `stateOverride` on `eth_call` (used by browser wallets, MetaMask simulations, and Foundry `cast call`).
   - Evaluate extending lightweight receipt/log indexing beyond the current `64`-block (`~12.8 min`) `RpcBlockWindowStore` (or pairing cleanly with `balTailArchive` / `eth/71` on-demand history fetch) so wallet activity tabs and `eth_getTransactionReceipt` for txs sent 30–60 minutes ago work reliably.
   - Add pending-tx inclusion tracking & periodic rebroadcast after `eth_sendRawTransaction` (confirming mined receipt or timeout cleanly).
4. **Live Ecosystem Interop Test Matrix:**
   - Recorded RPC fixture replay tests mirroring exact request sequences from **MetaMask**, **browser wallets**, **Foundry (`cast`/`forge`)**, and **ethers.js / TypeScript RPC clients** (including batched contract calls and error-code parity).

#### Part B — Privacy & Information-Leakage Boundaries (`#8`)
1. **Honest Closed-World vs. Open-World Privacy Guarantees:**
   - Document clearly: queries in assigned custody buckets (`2/16` default, `16/16` on `--full`) are **100% locally private**; queries in the other `14/16` buckets send `keccak256(address)` / `slotHash` over RLPx to `1–2` bucket custodians.
   - **Critical Privacy Invariant:** Never allow users to pin a custom wallet's nibble bucket in `--custody` without warning — `bucketsBitmask` is broadcast publicly in `0x00 STATUS`, so non-random selection would leak the first nibble of the user's address! Keep bucket selection deterministically derived from `nodeId`.
2. **Lightweight Open-World Leakage Mitigations:**
   - Rotate `0x0b GET_STATE_WITNESS` queries across multiple custodians for the same bucket when `>= 2` redundant custodians are connected (instead of pinning all cold reads for a wallet session to one peer).
   - Surface Beacon REST endpoint privacy clearly (document `--cl-url` for local CL nodes and avoid leaking extra headers/identifiers to public Beacon endpoints).
   - Document `eth_sendRawTransaction` P2P origin-IP visibility and evaluate optional private-relay or delayed-gossip notes.

### Open Questions for the Dedicated Scoping Round
- Should WebSocket JSON-RPC share the same HTTP port via HTTP `Upgrade` (`ws://127.0.0.1:8545`, zero extra port conflicts, zero new deps via `node:http` RFC 6455 framing) or use a separate port?
- How many blocks of receipt/log history (`256`, `512`, or `1,024`) hit the best disk/RAM trade-off for wallet UX without bloating a laptop node?

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Blocked until Coordinator promotes status from `SKETCH` → `SCOPING` → `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
