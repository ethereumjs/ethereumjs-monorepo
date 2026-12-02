# WP-21: Real-World NAT Topology, Home-Router Connectivity & Day-0 Mainnet Bootstrap

- **Status:** `SKETCH` *(Absorbs former optional [`WP-09`](./WP-09-optional-ethy0-rendezvous-and-dns-infra.md) per **D-158**; requires dedicated Coordinator audit round to promote `SKETCH` → `SCOPING` → `READY_FOR_PLANNING` before Planner handoff)*
- **Holistic Domain:** `#7 Real-World Network Topology, NAT & Day-0 Bootstrap` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-16c`–`WP-16g` (`DONE`), `WP-17`
- **Coordinator:** Gemini 4 Neon
- **Planner:** *(unassigned until scoping closes)*
- **Implementer:** *(unassigned)*

---

## 1. Initial Sketch & Observed Gaps (To Be Expanded in Dedicated Audit Round)

### Why This Package Exists
Loopback and cloud-VPS tests assume symmetric TCP reachability, and Discv4 assumes plenty of peers advertising `"ethy"` ENRs. On real residential networks and on Day-0 of Mainnet launch, **neither assumption holds**:
1. **~80–90% of laptops sit behind home NAT / university Wi-Fi / ISP carrier-grade NAT** and cannot accept inbound TCP dials.
2. **At Day-0 (`N = 5–20` Ethy nodes among `10,000+` Discv4 nodes)**, random UDP walks take hours to find a single `"ethy"` peer without dedicated bootstrap infrastructure (previously parked as optional `WP-09`, now clearly required for real Mainnet onboarding).

### Observed Gaps & Sub-Tracks to Audit & Close
1. **Home-NAT Asymmetry & Bidirectional Outbound Serving (`@ethereumjs/devp2p` + `@ethereumjs/ethy`):**
   - `packages/devp2p` currently has zero NAT traversal, zero external-IP reflection from UDP `PONG`s, and no reachability signaling.
   - Verify and tune how NAT'd laptops serve their `2/16` custody buckets **over outbound-initiated RLPx connections** to publicly reachable peers (so NAT'd nodes still contribute symmetrically to custody serving without needing open firewall ports).
   - Evaluate lightweight, zero-dep external-IP discovery (UDP `PONG` endpoint consensus) and optional UPnP / NAT-PMP port mapping + IPv6 dual-stack announcement (`--nat auto|none|extip:<ip>`).
2. **Reachability-Aware `ETHY_PEX` (`@ethereumjs/devp2p` + `ETHY-0-SPEC.md`):**
   - Prevent `ETHY_PEX` from polluting peer tables with RFC-1918 private IPs or confirmed unreachable NAT endpoints; prioritize verified inbound-reachable custodians in `0x0a ETHY_PEERS` replies.
   - Simulate `85% NAT / 15% Public` topologies explicitly inside `ethy-sim` to confirm custody coverage, inbound-slot saturation, and bandwidth balance on public nodes.
3. **Day-0 Discovery Infrastructure (Promoted from `WP-09`):**
   - **Stateless `--rendezvous` seed mode (`< 30 MB` RAM, zero state):** runs `DPT` + `RLPx` (`ETHY/0` + `ETH/71`), tracks per-bucket custody bitmasks in a bounded 1,000-entry peer table, and serves bucket-aware `ETHY_PEX` to connecting clients.
   - **Signed EIP-1459 DNS ENR Tree Publisher (`scripts/ethy-dns-tree.ts`):** exports active public `"ethy"` ENRs as signed TXT bundles with optional `ethyDnsNetworks` / `ethyBootstrapNodes` hooks in `@ethereumjs/common`.
   - **Origin-Seeder Graduation Runbook (`N = 3 → 50 → 1,000+`):** concrete plan for bootstrapping Mainnet with `2–4` `--full --snap-bootstrap` origin seeders and smoothly transitioning to a decentralized custody swarm with zero permanent single point of failure.

### Open Questions for the Dedicated Scoping Round
- Does `ETHY/0` need a minor spec note (or `ETHY_PEX` filtering rule) distinguishing reachable vs. outbound-only peers, or is local reachability verification sufficient?
- What is the exact minimum public-node ratio (`10%`, `15%`, `20%`) at which a `1,000`-node `--custody 2` swarm stays healthy under `85%` home NAT?

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Blocked until Coordinator promotes status from `SKETCH` → `SCOPING` → `READY_FOR_PLANNING`.)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
