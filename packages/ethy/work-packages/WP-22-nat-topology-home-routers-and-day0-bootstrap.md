# WP-22: Real-World NAT Topology, Home-Router Connectivity & Day-0 Mainnet Bootstrap

- **Status:** `READY_FOR_PLANNING` *(Absorbs former optional [`WP-09`](./WP-09-optional-ethy0-rendezvous-and-dns-infra.md) per **D-158**; Coordinator audit completed under **D-183**)*
- **Holistic Domain:** `#7 Real-World Network Topology, NAT & Day-0 Bootstrap` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-16c`–`WP-16g` (`DONE`), `WP-17` (`DONE`), `WP-20` (`DONE`), `WP-21` / `WP-21a` / `WP-21b` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7 *(ready for handoff)*
- **Implementer:** *(unassigned)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Make `@ethereumjs/ethy` (and upstream `@ethereumjs/devp2p` + `@ethereumjs/common`) work reliably across **real-world residential internet topologies** (~80–90% of laptops behind home NAT, Wi-Fi, or carrier-grade NAT) and **Day-0 Mainnet cold start** (`N = 3 → 50 → 1,000+` Ethy nodes inside a `10,000+` node Discv4 backbone) — with **zero new third-party runtime dependencies**, **zero wire-breaking changes to `ETHY/0` `v0.4`**, and **100% local, zero-router CI verification**.

### Key Audit Findings (Codebase Reality Today)
Auditing `packages/devp2p`, `packages/common`, and `packages/ethy` surfaced five concrete structural gaps that break an 85%-NAT / Day-0 internet if left unaddressed:

1. **Public-node inbound-slot starvation (`packages/ethy/src/sync/machineOrchestrator.ts:121-134`):**
   - `custody-live-calm` / `custody-sync` / `custody-bal-warmup` currently hard-cap `maxInbound: 4` (`maxPeers: 20`).
   - In an `85% NAT / 15% Public` swarm of `1,000` nodes (`850` NAT laptops each needing `~6–8` outbound links into `150` public nodes), each public node must absorb `~34–45` inbound links. A flat `maxInbound: 4` leaves `>90%` of home-NAT laptops rejected with `TOO_MANY_PEERS`.
2. **Dead home-NAT pollution in `ETHY_PEX` (`packages/devp2p/src/worker/host.ts:1151-1159`, `worker/ethyPex.ts:19-148`):**
   - `_onRemoteEthyStatus()` unconditionally records every connected `ETHY` peer — including **inbound** home-NAT peers whose advertised `tcpPort` drops inbound SYN — into `EthyKnownPeerBook`, and `selectEthyPexPeers()` hands them out in `0x0a ETHY_PEERS`.
   - On an 85%-NAT network, ~85% of `ETHY_PEERS` replies become unreachable ghost endpoints that burn TCP connect timeouts.
   - `EthyKnownPeerBook` also hardcodes `MAX_KNOWN = 64`, which is too small for a `1,000`-peer rendezvous seed.
3. **Discv4 `PONG` reflection is decoded and discarded (`packages/devp2p/src/dpt/server.ts:319-378`, `dpt/discv4Enr.ts:21`):**
   - `dpt/message.ts:112` already decodes `pong.to = { address, udpPort, tcpPort }` from every remote Discv4 `PONG`, but `DPTServer` ignores it and `enrRequest` falls back to `pickAdvertisedIPv4()` (a local `192.168.x.x` LAN address behind home Wi-Fi) with a hardcoded `seq = 1`.
   - `enrPeerFields.ts` and `discv4Enr.ts` do not yet read or encode EIP-778 IPv6 keys (`ip6`, `tcp6`, `udp6`), missing native residential IPv6 direct reachability.
4. **No optional port mapping or NAT CLI controls:**
   - `@ethereumjs/devp2p` has no lightweight NAT-PMP / UPnP IGD port mapper and no `--nat` mode (`auto | none | pmp | igd | extip:<ip>`).
5. **Missing Day-0 discovery publishing & hooks (former `WP-09`):**
   - `@ethereumjs/devp2p` already verifies EIP-1459 DNS ENR trees (`DNS.getPeers`, `ENR.parseAndVerify*`), but has no tree builder/signer to publish an Ethy DNS tree, `@ethereumjs/common` has no optional `ethyBootstrapNodes` / `ethyDnsNetworks` fields, and `@ethereumjs/ethy` has no stateless `< 30 MB` RAM `--rendezvous` seed mode.

---

### Upstream Commit Isolation (`D-008`) & Constraints
- **Zero new runtime dependencies (`dependencies.mdc`):** NAT-PMP (RFC 6886), UPnP IGD (multicast discovery + SOAP), external-IP reflection, TCP reachability probing, and EIP-1459 tree signing must all use built-in `node:dgram` / `node:http` / `node:net` plus existing `@noble/curves`, `@scure/base`, `@ethereumjs/rlp`, and `@ethereumjs/util`.
- **Zero WASM in libraries (`security.mdc` S3):** All `@ethereumjs/common` and `@ethereumjs/devp2p` additions stay pure JS with `extractDevp2pCrypto(common)`.
- **Atomic upstream commits:** Land changes cleanly in dependency order:
  1. `@ethereumjs/common` (optional `ethyBootstrapNodes` / `ethyDnsNetworks` + public API snapshot)
  2. `@ethereumjs/devp2p` (Tracks A, B, C, E library primitives + public API snapshot)
  3. `@ethereumjs/ethy` (Tracks B CLI, C Machine/TUI, D `--rendezvous`, E DNS script/runbook, F `ethy-sim` + loopback tests)
  4. `ethereumjs/protocols` (`devp2p/ETHY-0-SPEC.md` `v0.4.3` reachability-filtering note for `ETHY_PEX`, no wire break)

---

### Track A — Discv4 `PONG` External-IP Reflection, IPv6 ENR & Dynamic Local Endpoint (`@ethereumjs/devp2p`)

1. **`ExternalEndpointTracker` (`packages/devp2p/src/dpt/externalEndpoint.ts`):**
   - Observes `(remoteIp, observedToAddress, observedUdpPort)` from verified Discv4 `PONG` responses (`DPTServer` `case 'pong'`).
   - **Anti-spoofing quorum:** Rejects non-public IPs via `isPublicRoutableIp()`. Votes are deduplicated by remote `/16` IPv4 (or `/32` IPv6) subnet via `subnetKeyForIp()` so one attacker cannot hijack our advertised IP. Requires `>= 3` distinct remote subnets agreeing on `observedToAddress` before promoting a new external IP, with hysteresis (`>= 30 s` minimum dwell before switching unless the old IP has zero recent votes).
   - **Symmetric-NAT signal:** Tracks whether `observedUdpPort` stays stable across distinct peers (`portStable: boolean`) as an advisory NAT-type hint (`cone_or_open` vs `symmetric`).
   - Emits an `endpoint:updated` event (or callback) on `DPTServer` / `DPT` whenever the confirmed external endpoint changes.
2. **Monotonic ENR `seq` & EIP-778 IPv6 Keys (`discv4Enr.ts`, `enrPeerFields.ts`, `dpt/server.ts`):**
   - Extend `discv4ENRList()` options with `seq?: bigint | number` (default `1`) and optional `ipv6Endpoint?: { address: string; udpPort?: number; tcpPort?: number }` encoding EIP-778 `ip6` (16 bytes), `tcp6`, `udp6` in strict lexicographic key order (`eth < ethy < id < ip < ip6 < secp256k1 < tcp < tcp6 < udp < udp6`).
   - `DPTServer` increments `_enrSeq` monotonically whenever its advertised endpoint (IPv4, IPv6, TCP/UDP port) or fork context changes, and uses the reflected external IP (or explicit `--nat extip:<ip>`) in `enrResponse` instead of `192.168.x.x`.
   - Extend `peerFieldsFromEnrPairs()` (`packages/devp2p/src/dns/enrPeerFields.ts`) to fall back to `ip6` / `tcp6` / `udp6` when `ip` is absent (and expose optional `ipv6` / `tcp6Port` / `udp6Port` fields on `PeerInfo` or select a routable address cleanly).
3. **Worker Telemetry (`packages/devp2p/src/worker/protocol.ts` & `host.ts`):**
   - Add a compact `nat` block to `WorkerTelemetrySnapshot`: `{ mode, reachability: 'unknown' | 'public' | 'port_mapped' | 'nat', externalIp?, observedUdpPort?, mappedTcpPort?, mappedUdpPort?, inboundAccepted }`.

---

### Track B — Optional Zero-Dependency Port Mapping & `--nat` Policy (`@ethereumjs/devp2p` + `@ethereumjs/ethy`)

1. **`packages/devp2p/src/nat/` (pure Node `node:dgram` + `node:http`, zero external deps):**
   - `types.ts`: `NatMode = 'auto' | 'none' | 'igd' | 'pmp' | { kind: 'extip'; ip: string }` (with CLI alias support for `UPnP` / `NAT-PMP`), `NatMappingResult`, `NatMapper` lifecycle interface (`start()`, `stop()`).
   - `natPmp.ts`: Minimal RFC 6886 NAT-PMP UDP client (gateway port `5351`):
     - `requestExternalAddress` (2-byte request `[0, 0]`, 12-byte response) and `requestPortMapping` (12-byte request for TCP opcode `2` and UDP opcode `1`, 16-byte response, 3600 s lease, background refresh at 50% lifetime, lifetime `0` delete on `stop()`).
     - Gateway address injectable for tests (default inferred from OS route / local interface or disabled gracefully if unavailable).
   - `igdMapper.ts`: Minimal UPnP IGD client:
     - Multicast `M-SEARCH` (`239.255.255.250:1900`, targeting `InternetGatewayDevice:1` and `:2`) with injectable socket/bind options for local tests.
     - **SSRF & size guard:** Only fetch the `LOCATION` XML description URL if its host is a local private/link-local LAN address (or loopback in tests), capped to `<= 64 KiB` via `@ethereumjs/util` `readResponseBytesWithLimit()`.
     - Parse the IGD WAN IP / PPP connection control URL with minimal XML tag extraction (no XML library), invoke SOAP `AddPortMapping` (TCP + UDP), `GetExternalIPAddress`, and `DeletePortMapping` on `stop()`.
   - `natManager.ts`: Coordinates `NatMode`:
     - `'none'`: skips mapping; still allows passive `PONG` external-IP reflection unless disabled.
     - `{ kind: 'extip', ip }`: sets advertised external IP directly and marks reachability `'public'`.
     - `'auto'`: runs NAT-PMP and UPnP IGD in parallel with a strict **`1,500 ms` total startup timeout** (never blocks node boot); uses the first successful mapping (`reachability = 'port_mapped'`), or silently falls back to `reachability = 'nat'` (outbound-only + `PONG` reflection).
     - Cleanly removes port mappings on `ThreadedNetworkClient.destroy()` / `SIGTERM` (`timeout <= 500 ms`).
2. **Ethy CLI Flags (`packages/ethy/src/cli/args.ts`):**
   - `--nat <auto|none|igd|pmp|extip:<ip>>` (default `auto`).
   - `--public` (explicitly asserts inbound reachability for VPS / manually port-forwarded nodes without running UPnP/NAT-PMP).
   - `--max-inbound <n>` (optional override for inbound peer budget).

---

### Track C — Reachability-Aware `ETHY_PEX`, Bidirectional Outbound Serving & Public-Node Inbound Scaling (`@ethereumjs/devp2p` + `@ethereumjs/ethy` + `ETHY-0-SPEC.md`)

1. **Reachability-Filtered `EthyKnownPeerBook` (`packages/devp2p/src/worker/ethyPex.ts`, `serve/ethyServer.ts`, `worker/host.ts`):**
   - Extend `EthyKnownPeerRow` with `reachability: 'verified_inbound' | 'unverified' | 'outbound_only'` and `lastProbeMs?: number`.
   - Allow configurable capacity `new EthyKnownPeerBook({ maxEntries?: number })` (default `64` for standard nodes, `1_000` for `--rendezvous`). Eviction prefers dropping `outbound_only` / oldest `unverified` rows before dropping active `verified_inbound` custodians, and preserves at least one custodian per represented bucket when pruning.
   - **Promotion rules in `Devp2pWorkerHost`:**
     - **Outbound connection (`!peer.inbound`)** completing `ETHY STATUS`: immediately marked `reachability = 'verified_inbound'`.
     - **Inbound connection (`peer.inbound`)** completing `ETHY STATUS`: recorded as `unverified` (never advertised in `0x0a ETHY_PEERS` yet) and queued for a lightweight asynchronous TCP dial-back probe (`probeTcpReachability(address, tcpPort, 2000)` — TCP connect + immediate clean close, bounded to `<= 4` concurrent probes, per-IP `10 min` probe cooldown, skipped if `tcpPort === 0` or `!isPublicRoutableIp(address)` unless loopback test mode).
       - Probe succeeds → promoted to `verified_inbound` (eligible for `0x0a ETHY_PEERS` & ENR export).
       - Probe fails / times out → marked `outbound_only` (connection stays open and fully usable for bidirectional `ETHY/0` sync/witnesses/gossip, but **never advertised** in `0x0a ETHY_PEERS`).
   - `selectEthyPexPeers()` **strictly filters** to `r.bucketsBitmask !== 0 && r.reachability === 'verified_inbound'` (and `isPublicRoutableIp(r.address)` unless the requester is loopback).
   - **Zero wire break:** `ETHY/0` `v0.4` message codes (`0x00`–`0x0e`) and RLP schemas stay 100% unchanged. Update `protocols/devp2p/ETHY-0-SPEC.md` (`v0.4.3` clarification under `ETHY_PEX`) documenting that peers **must** filter unverified/unreachable inbound endpoints out of `0x0a ETHY_PEERS`.
2. **Bidirectional Outbound Custody Serving Verification:**
   - Confirm and test that NAT'd nodes (which only hold outbound-initiated RLPx connections) serve `0x05 GET_STATE_CHUNKS`, `0x0b GET_STATE_WITNESS`, `0x07 GET_BAL_RANGE`, and `0x0e SUBTREE_ROOTS` symmetrically back over those outbound tunnels, and increment `Served` telemetry cleanly.
3. **Public-Node Inbound-Slot Scaling (`packages/ethy/src/sync/machineOrchestrator.ts`):**
   - Pass `isPublicReachable` (true when `--public`, `--nat extip:...`, `nat.reachability === 'port_mapped'`, `nat.inboundAccepted >= 2`, or `--full` seeder) into `MachineOrchestrator` profile budgeting.
   - Keep NAT'd laptops lean (`custody-live-calm`: `maxPeers: 20, maxInbound: 4`) while automatically scaling confirmed-public nodes to a **public-tier inbound budget** (`maxPeers: 48, maxInbound: 32`, `maxPeersPerSubnet: 2` preserved for Eclipse protection, guest-isolation cap preserved from `WP-17`, overridable via `--max-inbound`).
   - Detect passive public reachability: once a node observes `>= 2` distinct external inbound RLPx handshakes, promote its telemetry `reachability` from `'unknown'`/`'nat'` to `'public'`.
4. **Cockpit & Microscope Surfacing (`packages/ethy/src/tui/` & `spine/`):**
   - Show concise reachability badge in `/p2p` and `/diagnose` (e.g. `Reachability: NAT (outbound serving) · ext 203.0.113.42` or `Public (32 inbound slots) · UPnP :30303`). Keep the top P2P cockpit compact (no layout bloat).

---

### Track D — Stateless `--rendezvous` Seed Mode (`< 30 MB` RAM) (`@ethereumjs/ethy`)

Promoted from [`WP-09`](./WP-09-optional-ethy0-rendezvous-and-dns-infra.md):

1. **Dedicated Entrypoint (`packages/ethy/src/cli/rendezvous.ts`):**
   - Invoked via `ethy --rendezvous` (with `--network`, `--port`, `--nat`, `--max-peers` default `128`, `--max-inbound` default `96`, `--export-enr <file>` optional periodic JSON dump of verified `"ethy"` ENRs, `--headless` implied).
   - Starts **only** `createThreadedNetwork` (`DPT` + `RLPx` with `ETHY/0` `v0.4` and `ETH/69–72`, `EthyKnownPeerBook({ maxEntries: 1_000 })`, `ethyServeChunks: false`, `ethyRendezvousMode: true`).
   - **Zero** `FlatStateManager`, `BinaryPathMPT`, `SnapPivotStore`, `BeaconLightClient`, JSON-RPC server, or `llama-server` → stays `< 30 MB` RSS.
   - **Reciprocity & slot hygiene:**
     - Exempts `ethyRendezvousMode` from refusing `0x09 GET_ETHY_PEERS` from new onboarding clients (mask `0` or partial mask) while still returning `0x0a ETHY_PEERS` strictly filtered to Track C's `verified_inbound` custodians ranked by `desiredBucketsMask`.
     - Gently rotates idle connections after PEX exchange + reachability probe completes (e.g. `30 s` grace window when inbound slots are `> 75%` full) so a single seed can continuously onboard hundreds of transient laptops without saturating at `maxInbound`.
     - Logs a clean 60 s structured status line (verified custodians, per-bucket coverage `16/16`, PEX replies served, RSS).

---

### Track E — Signed EIP-1459 DNS ENR Tree Publisher & `@ethereumjs/common` Bootstrap Hooks (`@ethereumjs/devp2p` + `@ethereumjs/common` + `@ethereumjs/ethy`)

1. **`@ethereumjs/devp2p` EIP-1459 Tree Builder (`packages/devp2p/src/dns/enrTreeBuilder.ts`):**
   - Pure TypeScript, zero new dependencies, exported from `@ethereumjs/devp2p`:
    - `encodeEnrRecord(privateKey, endpoint, opts)` → canonical `enr:<base64url>` string (reusing `discv4ENRList()` + unpadded base64url per EIP-778, supporting `"eth"` and `"ethy"` tags and IPv6).
    - `buildEip1459Tree({ domain, privateKey, records, seq, links?, common? })` → returns `{ treeUrl, rootRecord, txtRecords: Record<string, string> }` formatted with the EIP-1459 `ENR.TREE_PREFIX` / `ENR.ROOT_PREFIX` / `ENR.BRANCH_PREFIX` schemas.
    - Splits branch lists into `<= 255`-char DNS TXT records using canonical 26-char base32 keccak256 hashes (matching `ENR.parseAndVerifyRoot` / `ENR.parseAndVerifyBranch` / `ENR.parseAndVerifyRecord` in `packages/devp2p/src/dns/enr.ts`).
    - `formatEnrTreeZone(domain, txtRecords)` → BIND zone / generic DNS TXT export.
  - **Injectable DNS resolver on `DNSOptions` (`packages/devp2p/src/dns/dns.ts`):**
    - Add optional `resolveTxt?: (hostname: string) => Promise<string[][]>` on `DNSOptions` (defaulting to `dns.promises.resolveTxt`). Enables 100% offline, deterministic sign → publish → `DNS.getPeers()` round-trip verification in CI!
2. **`@ethereumjs/common` Optional Bootstrap Hooks (`packages/common/src/types.ts`, `common.ts`):**
   - Add optional backwards-compatible fields to `ChainConfig`:
     - `ethyBootstrapNodes?: BootstrapNodeConfig[]`
     - `ethyDnsNetworks?: string[]`
   - Add `common.ethyBootstrapNodes(): BootstrapNodeConfig[]` and `common.ethyDnsNetworks(): string[]` (returning `[]` when unset). Update `config/public-api-snapshots/common.json`.
   - Wire `PeerCoordinator` + CLI `--ethy-dns <tree-url>` so Ethy automatically prioritizes `ethyDnsNetworks` + `ethyBootstrapNodes` alongside standard `dnsNetworks` on Day-0 boot.
3. **Publisher CLI & Origin-Seeder Graduation Runbook (`packages/ethy/scripts/ethy-dns-tree.ts`, `packages/ethy/work-packages/P2P-LIVE.md`):**
   - `scripts/ethy-dns-tree.ts`: reads verified ENRs (from `--rendezvous --export-enr` or static JSON), signs an EIP-1459 tree, and prints JSON or BIND zone TXT records.
   - Add a concise **Day-0 Origin-Seeder Graduation (`N = 3 → 50 → 1,000+`)** section to `P2P-LIVE.md`: launching `2–4` `--full --snap-bootstrap --public` seeders + `1–2` `--rendezvous` nodes + optional DNS tree, monitoring public-ratio health, and retiring `--snap-bootstrap` once the organic custody swarm exceeds `15%` public nodes.

---

### Track F — Zero-Setup Local Verification & Testing Strategy (`@ethereumjs/devp2p` + `@ethereumjs/ethy`)

Every single track is designed to be **100% testable locally in CI with zero home-router configuration, zero VPS, and zero real DNS domain**:

| Layer | What It Tests | How It Runs Without External Setup | Speed |
| :--- | :--- | :--- | :---: |
| **1. Unit & Protocol Suites (`packages/devp2p`)** | `ExternalEndpointTracker` (`/16` quorum, private-IP & spoofing rejection, hysteresis, symmetric-NAT port variance); IPv6 ENR encode/decode & monotonic `seq`; `natPmp.ts` & `igdMapper.ts` wire packets + SSRF guard + `1.5 s` timeout fallback; `EthyKnownPeerBook` reachability filtering & `1,000`-entry eviction; `buildEip1459Tree` → `DNS.getPeers()` end-to-end round-trip. | Pure unit tests + local `127.0.0.1` mock UDP (`dgram`) NAT-PMP responder + local `127.0.0.1` mock HTTP/UDP UPnP IGD responder + injectable `resolveTxt` mock DNS resolver. | `< 1 s` |
| **2. Asymmetric NAT Swarm Gate (`ethy-sim`, `packages/ethy/src/sim/custodySwarm.ts`)** | New `custody-nat-asymmetry-85-15` scenario (`64` nodes: **85% NAT / 15% Public**, `maxInbound = 32` on public nodes, `maxInbound = 4` on NAT nodes, reachability-filtered PEX, bidirectional outbound serving). | Pure in-process deterministic simulator: proves `100%` of NAT + public nodes reach `16/16` 1-hop custody coverage, `0` NAT endpoints leak into `ETHY_PEERS`, and outbound tunnels serve cold witnesses symmetrically. | `< 1 s` |
| **3. 3-Node Real-TCP Loopback NAT Test (`packages/ethy/test/natTopology.spec.ts`)** | Real `createThreadedNetwork` (`inProcess` / TCP `127.0.0.1`) with `R` (`--rendezvous` seed) + `P` (public custodian) + `N` (simulated home-NAT node with inbound TCP disabled/refused, dialing outbound only). | Runs on `127.0.0.1`: proves `R` filters out unreachable `N` from `ETHY_PEERS`, advertises reachable `P`, `N` discovers `P` via `R` and dials outbound, **and `P` fetches a verified witness/chunk back from `N` over `N`'s outbound-initiated TCP tunnel**. | `< 5 s` |
| **4. Optional 30-Second Real-World Sanity Check (Zero Router Setup)** | Real residential Wi-Fi `PONG` external-IP reflection, `--nat auto` graceful fallback or UPnP/NAT-PMP detection, and `/p2p` + `/diagnose` display. | Simply run `ethy sepolia` on a normal laptop on home Wi-Fi (no router admin panel needed!) and run `/p2p` or `/diagnose`. | `~30 s` *(optional)* |

---

### Acceptance Criteria (Coordinator Gate for `DONE`)
1. **Upstream libraries clean (`D-008`):** `@ethereumjs/common` and `@ethereumjs/devp2p` changes are backwards-compatible, zero new runtime deps, pure JS (`security.mdc` S3), with `config/public-api-snapshots/{common,devp2p}.json` updated and `scripts/public-api-snapshot.spec.mjs` green.
2. **External-IP reflection & IPv6 ENR:** `DPTServer` reflects public external IP via `>= 3` distinct `/16` `PONG` votes, increments ENR `seq`, and supports EIP-778 `ip6`/`tcp6`/`udp6`.
3. **Non-blocking `--nat`:** `--nat auto|none|igd|pmp|extip:<ip>` passes mocked NAT-PMP/UPnP/timeout/SSRF tests and never delays boot beyond `1.5 s`.
4. **Reachability-aware `ETHY_PEX` & public scaling:** `0x0a ETHY_PEERS` never advertises unverified/unreachable inbound NAT peers; `MachineOrchestrator` scales public nodes to `maxInbound: 32` (`maxPeers: 48`) while keeping NAT laptops at `maxInbound: 4` (`maxPeers: 20`); `ETHY-0-SPEC.md` documents the reachability filter.
5. **Stateless `--rendezvous` & EIP-1459 DNS tree:** `ethy --rendezvous` boots without state/AI subsystems, serves bucket-ranked `ETHY_PEERS` from a `1,000`-entry table, and `buildEip1459Tree()` round-trips through `DNS.getPeers()`.
6. **Simulation & loopback gates green:** `custody-nat-asymmetry-85-15` in `ethy-sim` and 3-node loopback `natTopology.spec.ts` (including bidirectional outbound serving) pass deterministically.
7. **All standard gates green:** `npm run tsc`, `npm test`, Biome, and `npm run spellcheck` green across `common`, `devp2p`, and `ethy`.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

*(Ready for Planner handoff — fill in exact file tree, TypeScript interfaces, edge cases, and test inventory, then mark `PLANNED` in [`../PROGRESS.md`](../PROGRESS.md).)*

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

*(Pending.)*
