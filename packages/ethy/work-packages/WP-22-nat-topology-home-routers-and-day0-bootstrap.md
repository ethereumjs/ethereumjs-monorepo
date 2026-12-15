# WP-22: Real-World NAT Topology, Home-Router Connectivity & Day-0 Mainnet Bootstrap

- **Status:** `DONE` *(Absorbs former optional [`WP-09`](./WP-09-optional-ethy0-rendezvous-and-dns-infra.md) per **D-158**; Coordinator audit **D-183**; Planner blueprint **D-184**; Implementer **D-185**; Coordinator review hardening **D-186**)*
- **Holistic Domain:** `#7 Real-World Network Topology, NAT & Day-0 Bootstrap` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-16c`–`WP-16g` (`DONE`), `WP-17` (`DONE`), `WP-20` (`DONE`), `WP-21` / `WP-21a` / `WP-21b` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7
- **Implementer:** Composer 2.5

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

### Design Refinements (D-184)

- **Four commits, two repos.** Monorepo order is `@ethereumjs/common` → `@ethereumjs/devp2p` → `@ethereumjs/ethy`. Each commit is green alone (`tsc`, package `npm test`, Biome, spellcheck). Regenerate `config/public-api-snapshots/{common,devp2p}.json` in the matching commit. The `ETHY/0` `v0.4.3` note lands in the sibling `ethereumjs/protocols` repo (`devp2p/ETHY-0-SPEC.md`), not inside a monorepo commit.
- **PEX address filter stays at the serve site.** `selectEthyPexPeers` only requires `bucketsBitmask !== 0` and `reachability === 'verified_inbound'`. `tryServeEthyGet` drops non-public addresses unless the requester TCP endpoint is loopback (`allowPrivatePexTargets`). Loopback CI keeps working; the public internet does not receive `192.168.x.x` or `10.x` rows.
- **Boot does not wait on the router.** `createThreadedNetwork` still resolves `ready` when UDP and TCP are bound. NAT-PMP / UPnP run after bind with their own `1_500 ms` deadline. A miss settles `reachability` to `'nat'` and leaves `PONG` reflection on. There is no `child_process` gateway lookup.
- **Cockpit stays four rows.** The long reachability line goes on `/peers` and `/diagnose`. The P2P box only gains a short `NAT` / `Public` / `Mapped` tag on the existing Peers row.
- **`< 30 MB` is an operator check.** Shared Vitest workers cannot assert process RSS. CI asserts the rendezvous entrypoint never constructs state, consensus, JSON-RPC, or the model runner. `P2P-LIVE.md` records the RSS check.
- **Public inbound budget is mode-scoped.** Confirmed-public nodes raise `maxPeers` / `maxInbound` only in `custody-bal-warmup`, `custody-sync`, `custody-live-calm`, and `full-backfill`. Catch-up and live-calm stay lean. `maxGuestEthyPeers` stays at the RLPx default (`6`) except `--rendezvous`, which sets `0` (the existing "no guest ceiling" meaning).
- **`--full` is custody width, not a public claim.** The §1 `--full` seeder signal is the operator `--public` flag in the Day-0 runbook. A home `--full` laptop stays at `maxInbound: 4` until `--public`, `extip`, a port mapping, or two distinct public inbound HELLO.
- **No new runtime dependencies.** NAT, probes, and the DNS builder use `node:dgram`, `node:net`, `node:http`, `@noble/curves`, `@scure/base`, `@ethereumjs/rlp`, and `@ethereumjs/util`.

### Design locks

| Topic | Lock |
| --- | --- |
| Wire | `ETHY/0` `v0.4` codes `0x00`–`0x0e` and RLP shapes unchanged. Spec text only, `v0.4.3`. |
| ENR `seq` | `bigint`, start `1n`, `bigIntToUnpaddedBytes`. Bump by `1n` when the advertised IPv4, IPv6, TCP port, UDP port, or fork hash changes. Never `intToBytes`. |
| IPv6 | Additive `ip6` / `tcp6` / `udp6`. If `ip` is present, `PeerInfo.address` stays the IPv4. Fall back to `ip6` only when `ip` is absent. |
| Reflection vs `--nat extip` | Explicit external IP wins. `PONG` votes must not replace it. `--nat none` still reflects. |
| Quorum | `>= 3` distinct `subnetKeyForIp` voters, public observed address, public voter address. Votes expire after `10 min`. Do not switch a confirmed address younger than `30 s` while it still has a fresh vote. |
| NAT hint | Telemetry only (`cone_or_open` vs `symmetric` from UDP-port agreement). It does not block PEX or ENR. |
| Dial-back | `<= 4` in flight, `2_000 ms` TCP connect + immediate close, `10 min` per-IP cooldown. Skip `tcpPort === 0`. Probe public IPs and loopback; skip other non-public addresses. |
| Outbound STATUS | `!peer.inbound` → `verified_inbound` immediately. Inbound STATUS → `unverified` until the probe returns. |
| Book eviction | Drop `outbound_only`, then oldest `unverified`, before any `verified_inbound`. While pruning, keep at least one `verified_inbound` row per set bit in `bucketsBitmask` when such a row exists. |
| Public promotion | `>= 2` distinct public inbound RLPx remote IPs promote `'unknown'` / `'nat'` to `'public'`. Never downgrade `'port_mapped'`, `--public`, or `extip`. Loopback handshakes do not count. |
| NAT-PMP gateway | Injectable address, else `ETHY_NAT_PMP_GATEWAY`, else Linux `/proc/net/route` default route. Otherwise skip PMP immediately (do not burn the `1.5 s` budget). |
| UPnP SSRF | `http:` only, literal host, `isPublicRoutableIp(host) === false` (private, link-local, or loopback). Reject DNS names, `https:`, and any `<!DOCTYPE` / `<!ENTITY`. Body cap `64 KiB` via `readResponseBytesWithLimit`. Control URL must stay on that same host. |
| Mapping lifetime | `3_600 s` lease, refresh at `1_800 s`, delete on `stop()` with a `500 ms` budget. |
| Rendezvous serve | Answers `0x09` only. `ethyServeChunks: false` leaves chunk, witness, BAL, and subtree handlers unanswered. |
| Sim shape | `64` nodes = `10` public + `54` NAT. See Track F for the fixed stripe. Exempt this scenario from `MAX_CUSTODY_PEERS = 18`. |

### Implementation order

1. **Commit 1 — `@ethereumjs/common`** (Track E hooks)
2. **Commit 2 — `@ethereumjs/devp2p`** (Tracks A, B library, C book/probe/serve, E builder)
3. **Commit 3 — `@ethereumjs/ethy`** (CLI, Machine, TUI, rendezvous, DNS script, sim, loopback)
4. **Protocols repo — `ETHY-0-SPEC.md` `v0.4.3`** (Track C wording, after commit 2 so the text matches the filter)

---

### Commit 1 — `@ethereumjs/common`

**Files:** [`packages/common/src/types.ts`](../../../common/src/types.ts), [`packages/common/src/common.ts`](../../../common/src/common.ts), [`packages/common/src/utils.ts`](../../../common/src/utils.ts) (custom-chain copy keeps the new fields optional), `config/public-api-snapshots/common.json`, `packages/common/CHANGELOG.md` `## Unreleased`.

```ts
// ChainConfig — optional, omitted on every shipped chain JSON
ethyBootstrapNodes?: BootstrapNodeConfig[]
ethyDnsNetworks?: string[]

ethyBootstrapNodes(): BootstrapNodeConfig[] // ?? []
ethyDnsNetworks(): string[] // ?? []
```

Do not invent Mainnet or Sepolia Ethy URLs. `bootstrapNodes()` / `dnsNetworks()` stay as they are. No `node:*` imports.

**Tests:** extend the existing Common chain-config spec (or add `test/ethyBootstrap.spec.ts`) — unset returns `[]`; a custom config round-trips both arrays; built-in `Mainnet` / `Sepolia` stay `[]`.

---

### Commit 2 — `@ethereumjs/devp2p`

#### Track A — external endpoint and ENR

**New** `packages/devp2p/src/dpt/externalEndpoint.ts`:

```ts
export type ExternalNatHint = 'unknown' | 'cone_or_open' | 'symmetric'

export type ExternalEndpointVote = {
  remoteIp: string
  observedAddress: string
  observedUdpPort: number
  nowMs: number
}

export type ExternalEndpointSnapshot = {
  address?: string
  udpPort?: number
  portStable: boolean
  natHint: ExternalNatHint
  confirmingSubnets: number
}

export class ExternalEndpointTracker {
  constructor(opts?: {
    quorum?: number // default 3
    minDwellMs?: number // default 30_000
    voteTtlMs?: number // default 600_000
  })
  observe(vote: ExternalEndpointVote): boolean
  snapshot(): ExternalEndpointSnapshot
  /** Test / extip path. Clears votes so a later quorum cannot override. */
  pin(address: string, udpPort?: number): void
}
```

`observe` returns `true` only when the confirmed address or port changes. Ignore votes whose remote or observed address fails `isPublicRoutableIp`. Key voters with `subnetKeyForIp` (skip when it returns `undefined`). One subnet, one vote (latest replaces).

**`discv4ENRList` options** ([`dpt/discv4Enr.ts`](../../../devp2p/src/dpt/discv4Enr.ts)):

```ts
opts?: {
  includeEthyTag?: boolean
  common?: Common
  seq?: bigint | number // default 1n
  ipv6Endpoint?: { address: string; udpPort?: number; tcpPort?: number }
}
```

Insert `ip6` (16 bytes from existing `ipToBytes`), `tcp6`, `udp6` only when `ipv6Endpoint.address` is a public or loopback IPv6. Keep the lexicographic sort already in the function (`eth < ethy < id < ip < ip6 < secp256k1 < tcp < tcp6 < udp < udp6`). Encode `seq` with `bigIntToUnpaddedBytes`.

**`DPTServer`** ([`dpt/server.ts`](../../../devp2p/src/dpt/server.ts)):

- Own an `ExternalEndpointTracker` and `_enrSeq = 1n`.
- On `case 'pong'`, after the existing request match, observe the datagram remote address plus `info.data.to.address` and `info.data.to.udpPort`. `info.data.to` is already decoded in [`dpt/message.ts`](../../../devp2p/src/dpt/message.ts) and currently discarded.
- `enrResponse` uses `confirmed.address ?? explicitExtIp ??` the current bound address, not a raw `pickAdvertisedIPv4()` when a confirmation or `extip` exists. `pickAdvertisedIPv4()` remains the last resort before any vote.
- `noteAdvertisedEndpoint(next)` compares the tuple `(ipv4, ipv6, tcp, udp, forkHash)` and increments `_enrSeq` only on change.
- `setNatPin(ip)` calls `tracker.pin` for `--nat extip` / a successful mapping.
- Emit `endpoint:updated` on the server `EventEmitter` (same emitter style as `peers`). `DPT` re-emits it. The worker host listens and refreshes telemetry.

**`peerFieldsFromEnrPairs`** ([`dns/enrPeerFields.ts`](../../../devp2p/src/dns/enrPeerFields.ts)): if `ip` is missing and `ip6` is 16 bytes, set `address` from `ipToString`. Always copy optional `ipv6?`, `tcp6Port?`, `udp6Port?` onto `PeerInfo` when those keys exist. If `ipToString` is given a `Uint8Array` view with a non-zero `byteOffset`, fix the `DataView` in [`util.ts`](../../../devp2p/src/util.ts) to `bytes.byteOffset + offset` in this commit so an IPv6 ENR byte view round-trips.

**Fork bump:** the existing worker fork-context update path calls `dpt.noteAdvertisedEndpoint` so a hardfork change bumps `seq` even when the IP is stable.

#### Track B — `packages/devp2p/src/nat/`

Node built-ins are allowed in this package (same as `dpt/` and `dns/`). Do not import `nat/` from `@ethereumjs/common`.

| File | Role |
| --- | --- |
| `nat/types.ts` | `NatConfig`, `NatReachability`, `NatMappingResult`, `NatMapper` |
| `nat/gateway.ts` | `resolveNatPmpGateway(opts)` — no shell |
| `nat/natPmp.ts` | RFC 6886 client |
| `nat/igdMapper.ts` | UPnP `M-SEARCH` + SOAP |
| `nat/natManager.ts` | `auto` / `none` / `igd` / `pmp` / `extip` |
| `nat/index.ts` | Barrel re-exported from `packages/devp2p/src/index.ts` |

```ts
export type NatConfig =
  | { mode: 'auto' | 'none' | 'igd' | 'pmp' }
  | { mode: 'extip'; ip: string }

export type NatReachability = 'unknown' | 'public' | 'port_mapped' | 'nat'

export type NatMappingResult = {
  reachability: NatReachability
  externalIp?: string
  mappedTcpPort?: number
  mappedUdpPort?: number
  source?: 'pmp' | 'igd' | 'extip'
}

export interface NatMapper {
  start(signal: AbortSignal): Promise<NatMappingResult | undefined>
  stop(): Promise<void>
}
```

`NatManager.start` rules:

- `none` → `{ reachability: 'nat' }` immediately (reflection stays on in `DPTServer`).
- `extip` → validate with `isPublicRoutableIp`, `pin`, `{ reachability: 'public', source: 'extip' }`. Invalid IP throws at CLI parse time, not here.
- `pmp` / `igd` → that mapper only.
- `auto` → `Promise.any` of PMP and IGD, raced with `1_500 ms`. First success wins (`port_mapped`). Timeout or both failures → `{ reachability: 'nat' }`. Do not `await` this inside `_start` before `ready`.
- `stop` best-effort deletes both TCP and UDP mappings, then resolves. Cap the wait at `500 ms`.

**NAT-PMP bytes** (gateway port `5351`, injectable `send` for tests):

- External address: request `[0, 0]` (version, op). Response `12` bytes: version `0`, op `128`, result `0`, then `uint32` seconds, then `4` address bytes.
- Map TCP op `2`, UDP op `1`. Request `12` bytes: version, op, reserved `0`, internal port `uint16`, external port `uint16` (use the local listen port), lifetime `uint32` `3600`. Response `16` bytes. Non-zero result code is a failure, not a throw past the manager.
- Lifetime `0` on `stop`. Refresh at `1_800 s`. The timer must not keep the process alive.

**UPnP:** `M-SEARCH` to `239.255.255.250:1900` for the Internet Gateway Device types named in §1 (versions 1 and 2). Parse `LOCATION` from the response header. Fetch only when the SSRF lock passes. Extract `controlURL` / `URLBase` with a tag scan (no XML library). SOAP `AddPortMapping` (TCP and UDP), `GetExternalIPAddress`, `DeletePortMapping`. Inject the UDP socket and the HTTP fetch so tests use `127.0.0.1`.

**Worker wiring** ([`worker/protocol.ts`](../../../devp2p/src/worker/protocol.ts), [`worker/host.ts`](../../../devp2p/src/worker/host.ts)):

```ts
export type WorkerNatSnapshot = {
  mode: 'auto' | 'none' | 'igd' | 'pmp' | 'extip'
  reachability: NatReachability
  externalIp?: string
  observedUdpPort?: number
  mappedTcpPort?: number
  mappedUdpPort?: number
  inboundAccepted: number
  natHint?: ExternalNatHint
}

// ThreadedNetworkInitOptions
nat?: NatConfig
ethyKnownPeerCap?: number // default 64; rendezvous passes 1_000
ethyRendezvousMode?: boolean
ethyServeChunks?: boolean // default true
refuseInboundTcp?: boolean // test seam for the NAT node; not a CLI flag
```

Add `nat?: WorkerNatSnapshot` on `WorkerTelemetrySnapshot`. Host builds it in the existing snapshot object near the `serving:` field (~line 1476). `inboundAccepted` counts distinct public `peer.inbound` remote IPs after HELLO.

`Devp2pWorkerHost._start` calls `void this._natManager.start()` after `listening`, then `setNatPin` / telemetry on settle. `destroy` / `_stop` calls `stop()`.

#### Track C — reachability book and PEX

**`EthyKnownPeerRow`** ([`worker/ethyPex.ts`](../../../devp2p/src/worker/ethyPex.ts)) gains:

```ts
reachability: 'verified_inbound' | 'unverified' | 'outbound_only'
lastProbeMs?: number
```

```ts
export class EthyKnownPeerBook {
  constructor(opts?: { maxEntries?: number }) // default 64
  upsertFromStatus(peerId, address, tcpPort, udpPort, status, reachability): void
  noteProbe(peerId, reachability: 'verified_inbound' | 'outbound_only', nowMs: number): void
  list(): EthyKnownPeerRow[]
}
```

`selectEthyPexPeers` filters `bucketsBitmask !== 0 && reachability === 'verified_inbound'` before the existing 75/25 rank. Update [`test/serve/ethyPex.spec.ts`](../../../devp2p/test/serve/ethyPex.spec.ts) fixtures to `verified_inbound` so current rank tests still advertise those rows, and add rows that must be omitted (`unverified`, `outbound_only`, mask `0`).

Eviction is not `shift()`. Pick a victim with the lock above. Cap is `maxEntries` (`1_000` when `ethyRendezvousMode` or `ethyKnownPeerCap` says so).

**`Devp2pWorkerHost._onRemoteEthyStatus`:** pass `peer.inbound ? 'unverified' : 'verified_inbound'`. For inbound, enqueue `probeTcpReachability` unless skipped. On success `noteProbe(..., 'verified_inbound')`; on timeout or error `noteProbe(..., 'outbound_only')`. The RLPx session stays up either way. Do not probe again inside the cooldown.

**`tryServeEthyGet` `GET_ETHY_PEERS`:** add `allowPrivatePexTargets?: boolean` on the serve opts. Host sets it from `isLoopbackNormalized(sender endpoint)`. After `selectEthyPexPeers`, drop rows that fail `isPublicRoutableIp` when the flag is false. Existing `bucketsBitmask === 0` exclusion stays inside `selectEthyPexPeers`.

**Serve path:** `ethyServeChunks === false` returns `undefined` from chunk / witness / BAL / subtree handlers before any disk read. `GET_ETHY_PEERS` still runs. No `peer.inbound` check on serve — outbound-initiated sessions already reach `tryServeEthyGet`.

**Rendezvous idle rotation** (host, only when `ethyRendezvousMode`):

- `maxGuestEthyPeers: 0` so mask-`0` clients are not dropped by the guest cap before PEX.
- Every `10 s`, if inbound count `> 0.75 * maxInboundPeers`, disconnect up to `4` **inbound** peers whose PEX reply and probe are both finished and whose last PEX activity is `>= 30 s` old. Never drop a `verified_inbound` custodian while fewer than `16` verified custodians remain. Do not rotate outbound dials.

**`worker/bootNodes.ts`:** `dptDnsOptionsFromCommon` concatenates `common.dnsNetworks()` then `common.ethyDnsNetworks()` (skip empties). `bootstrapBootnodesFromCommon` appends `common.ethyBootstrapNodes()` after chain bootnodes. Explicit `opts.bootnodes` still wins unchanged. Optional init field `extraDnsNetworks?: string[]` is appended last (CLI `--ethy-dns`).

#### Track E — tree builder

**New** `packages/devp2p/src/dns/enrTreeBuilder.ts`, exported from `dns/index.ts` and the package barrel:

```ts
encodeEnrRecord(
  privateKey: Uint8Array,
  endpoint: { address: string; udpPort: number; tcpPort: number },
  opts?: { includeEthyTag?: boolean; common?: Common; seq?: bigint; ipv6Endpoint?: ... },
): string // "enr:" + unpadded base64url(RLP(discv4ENRList(...)))

buildEip1459Tree(opts: {
  domain: string
  privateKey: Uint8Array
  records: string[] // enr: strings
  seq: number
  links?: string[] // ENR.TREE_PREFIX URLs, default []
  common?: Common
}): { treeUrl: string; rootRecord: string; txtRecords: Record<string, string> }

formatEnrTreeZone(domain: string, txtRecords: Record<string, string>): string
```

Hash subdomain = unpadded lowercase base32 (`@scure/base`, strip `=`) of the first `16` bytes of `keccak256(utf8(entry))` (`26` chars). Each TXT value `<= 255` chars. If a branch list would exceed that, split into child branches and a parent. Empty `links` still publishes an `ENR.BRANCH_PREFIX` record with no children so `l=` is a real hash; `DNS.getPeers` only walks `e=`, so the empty link node is never fetched.

Root string, signed **without** the `sig` field, using `ENR.ROOT_PREFIX`:

`v1 e=<e> l=<l> seq=<seq> sig=<base64url>` appended to that prefix.

Sign `keccak256(utf8(component))` with `secp256k1.sign` (`format: 'recovered'`) via `extractDevp2pCrypto(common)`. Tree URL key is unpadded base32 of the `33`-byte compressed public key, which is what [`ENR.parseAndVerifyRoot`](../../../devp2p/src/dns/enr.ts) decodes with `publicKey + '==='`.

**`DNSOptions`** ([`types.ts`](../../../devp2p/src/types.ts)):

```ts
resolveTxt?: (hostname: string) => Promise<string[][]>
```

[`dns/dns.ts`](../../../devp2p/src/dns/dns.ts) `_getTXTRecord` uses `resolveTxt` when set and does **not** call `dns.promises.setServers` in that case. Default remains `dns.promises.resolve(location, 'TXT')`.

#### Commit 2 tests

| File | Cases |
| --- | --- |
| `test/dpt/externalEndpoint.spec.ts` | quorum of 3 `/16`s promotes; 3 votes from one `/16` do not; private and documentation-net observed IPs drop; spoofed private voter drops; `30 s` dwell holds; zero fresh votes allow an immediate switch; UDP port mismatch → `symmetric` / `portStable: false`; agreeing ports → `cone_or_open`; `pin` ignores later votes |
| `test/dpt/discv4Enr.spec.ts` | `seq` bump changes the signed record; `ip6`/`tcp6`/`udp6` round-trip through `verifyDiscv4EnrRecord` + `peerFieldsFromEnrPairs`; IPv6-only record sets `address`; IPv4+IPv6 keeps `address` as v4 and fills `ipv6` |
| `test/nat/natPmp.spec.ts` | local `dgram` responder on `127.0.0.1`; address + TCP/UDP map + lifetime `0` delete; non-zero result fails cleanly; missing gateway returns immediately |
| `test/nat/igdMapper.spec.ts` | local UDP `M-SEARCH` + HTTP IGD; loopback `LOCATION` accepted; public `LOCATION` host rejected; `65 KiB` body rejected; `<!DOCTYPE` rejected; hostname `LOCATION` rejected |
| `test/nat/natManager.spec.ts` | `auto` uses the first success; both hanging mappers settle `'nat'` at `1_500 ms` without throwing; `extip` pins; `stop` finishes within `500 ms` |
| `test/serve/ethyPex.spec.ts` | reachability filter; `1_000` cap drops `outbound_only` before a verified custodian; last custodian of a bucket survives while another bucket has spares |
| `test/dns/enrTreeBuilder.spec.ts` | build → `DNS.getPeers` via `resolveTxt` returns the same endpoints; branch split stays `<= 255`; bad signature rejected by `parseAndVerifyRoot` |
| `test/worker/bootNodes` (extend the existing bootnode spec if present, else `test/worker/bootNodes.spec.ts`) | `ethyDnsNetworks` appended after chain DNS; explicit `bootnodes: []` still disables chain bootnodes |

Public API: export `ExternalEndpointTracker`, `buildEip1459Tree`, `encodeEnrRecord`, `formatEnrTreeZone`, `NatManager`, and the nat types. JSDoc one-line summaries on those exports. Regenerate the public API snapshot in this commit.

---

### Commit 3 — `@ethereumjs/ethy`

#### CLI ([`src/cli/args.ts`](../../src/cli/args.ts), [`test/args.spec.ts`](../../test/args.spec.ts))

```ts
nat: NatConfig // default { mode: 'auto' }
publicNode: boolean // --public
maxInbound?: number // --max-inbound
rendezvous: boolean // --rendezvous
exportEnrPath?: string // --export-enr
ethyDnsUrls: string[] // repeatable --ethy-dns
```

Parse `--nat auto|none|igd|pmp|extip:<ip>`. Treat UPnP in any letter case as `igd`, and NAT-PMP in any letter case as `pmp`. `extip` requires `isPublicRoutableIp`. `--public` with `extip` is redundant but legal (`publicNode` stays true). `--rendezvous` implies headless: `main` must not start the TUI. Bad combinations (`--rendezvous` with `--demo`, `--ai-setup`) throw a one-line usage error. Document the flags in `printEthyUsage`.

#### Machine ([`src/sync/machineOrchestrator.ts`](../../src/sync/machineOrchestrator.ts))

Add to `MachineObservation`:

```ts
isPublicReachable?: boolean
maxInboundOverride?: number
```

```ts
const PUBLIC_CUSTODY_BUDGET = { maxPeers: 48, maxInbound: 32 }
```

When `isPublicReachable` and the mode is `custody-bal-warmup`, `custody-sync`, `custody-live-calm`, or `full-backfill`, replace that mode's `maxPeers` / `maxInbound` with the public pair. Keep the mode's `vipTarget` and `minEthy`. Then, if `maxInboundOverride` is set, `maxInbound = override` and `maxPeers = max(maxPeers, override + 16)`. Always leave `maxPeersPerSubnet: 2`. Do not set `maxGuestEthyPeers` on this profile.

`isPublicReachable` is true when any of: `--public`, `nat.mode === 'extip'`, telemetry `reachability` is `'public'` or `'port_mapped'`, or `inboundAccepted >= 2`. `--full` alone does not set it. `peerCoordinator` reads `spine.nat` (mirrored from `WorkerNatSnapshot` in the telemetry apply path) and passes the flag into `deriveMachinePlan`.

#### TUI

- [`src/spine/types.ts`](../../src/spine/types.ts): `nat?: WorkerNatSnapshot`.
- [`src/tui/cockpit.ts`](../../src/tui/cockpit.ts) `p2pMetricsPairs`: prefix the Peers value with `NAT` / `Public` / `Mapped` when `spine.nat` is set. Still exactly four pairs.
- [`src/tools/diagnose.ts`](../../src/tools/diagnose.ts) discovery debug section and the `/peers` preface: `Reachability`, `External IP`, mapped ports. Copy shape: `NAT (outbound serving) · ext 203.0.113.42` or `Public (32 inbound slots) · UPnP :30303`. Unknown stays `Reachability: unknown` and must not reserve a cockpit row.

#### Node key

Move the inline `node-key.txt` reader in [`peerCoordinator.ts`](../../src/net/peerCoordinator.ts) (~line 684) to `src/persist/nodeKey.ts` `readOrCreateNodeKey(dataDir, opts?: { persist: boolean })`. Rendezvous and the coordinator both call it. Same `0o600` file, same hex format.

#### Track D — `src/cli/rendezvous.ts`

`main` returns early when `cli.rendezvous` before `createEthyNode`, JSON-RPC, consensus, and the AI runtime.

`runRendezvous(cli)`:

- `readOrCreateNodeKey`
- `createThreadedNetwork` with `ETH/69–72` + `ETHY/0`, `nat: cli.nat`, `maxPeers: cli` override or `128`, `maxInboundPeers: cli` override or `96`, `ethyKnownPeerCap: 1_000`, `ethyRendezvousMode: true`, `ethyServeChunks: false`, `maxGuestEthyPeers: 0`, `extraDnsNetworks: cli.ethyDnsUrls`, `minEthyPeers: 0`
- No `FlatStateManager`, `BinaryPathMPT`, `SnapPivotStore`, `BeaconLightClient`, `startJsonRpcServer`, or llama
- stderr status every `60 s`: verified custodians, set-bit count of their `bucketsBitmask` union (`n/16`), PEX replies served, `process.memoryUsage().rss`
- `--export-enr`: every `60 s`, write the verified endpoint dump to a temp file and rename. The worker needs a small client request `exportVerifiedEndpoints` (worker holds no remote private key — export the **endpoint tuple JSON** `{ address, tcpPort, udpPort, bucketsBitmask }` and let `scripts/ethy-dns-tree.ts` sign with the operator key). Do not invent ENR signatures inside the seed.

`SIGTERM` / `SIGINT` → `client.destroy()` which already stops the NAT manager.

#### Track E — script and runbook

- `packages/ethy/scripts/ethy-dns-tree.ts`: read a JSON array of `{ privateKeyHex, enr } | { privateKeyHex, endpoint, includeEthyTag }` **or** the rendezvous endpoint dump plus one `--key` hex. Call `buildEip1459Tree`. `--format json|zone`. No network I/O.
- [`work-packages/P2P-LIVE.md`](./P2P-LIVE.md): new section **Day-0 origin seeders (`N = 3 → 50 → 1,000+`)**. Steps: `2–4` `ethy --full --snap-bootstrap --public`, `1–2` `ethy --rendezvous`, optional DNS tree from `--export-enr`, watch public ratio, retire `--snap-bootstrap` once organic public nodes exceed `15%`. Include the operator RSS check (`rss` under `30 MB` on the rendezvous process after `60 s`, no state dirs created).

#### Track F — sim and loopback

**Sim** [`src/sim/custodySwarm.ts`](../../src/sim/custodySwarm.ts):

- New id `custody-nat-asymmetry-85-15` on `CustodySwarmScenarioId` and `CUSTODY_SCENARIO_IDS`.
- `64` nodes. Indices `0..9` public, `10..63` NAT.
- Public node `i` custodies four nibbles starting at `(i * 3) % 16` (so `0` holds `0..3`, `1` holds `3..6`, …, `9` holds `11..14`). Any five consecutive public indices cover `0xffff`.
- Links are directed. Public `i` dials public `(i+1)%10` and `(i+2)%10` (each public then has `2` public inbound). NAT node `n` dials public `(n + k) % 10` for `k = 0..4`. That is `26..29` NAT inbound per public, plus `2` public inbound, which is `<= 32`. NAT inbound cap `4` stays at `0` because nobody dials a NAT node.
- PEX candidates are `reachable === true` only. Assert `natEndpointsAdvertised === 0`.
- After the dial rounds, every node’s `evaluateCustodyCoverage` is `16/16` (one custodian per nibble is enough; do not require `2×` on this scenario). Each NAT–public session records one witness served by the NAT side. Assert that count equals the NAT edge count.
- `assertCustodySwarmGates`: this id skips `MAX_CUSTODY_PEERS` (`18`) and instead asserts `maxConnectedPeers <= 48`, `natEndpointsAdvertised === 0`, `allHopSixteen`, and `natServedWitnesses > 0`. Other scenarios unchanged.
- [`test/swarmSimulator.spec.ts`](../../test/swarmSimulator.spec.ts) already sizes itself from `ALL_CUSTODY_SCENARIO_IDS`. Add one assertion on the new row if the file checks per-id gates by hand.

**Loopback** `packages/ethy/test/natTopology.spec.ts` (`inProcess: true`, `127.0.0.1`, budget `< 5 s`):

1. `R` rendezvous (`ethyRendezvousMode`, cap `1_000`, `ethyServeChunks: false`).
2. `P` public custodian with a tiny in-memory chunk/witness and inbound TCP open.
3. `N` with `refuseInboundTcp: true`, dials `R` and later `P` only outbound.
4. `R`'s `ETHY_PEERS` toward a loopback requester includes `P` and omits `N` after the dial-back to `N` fails.
5. `N` connects to `P` using that reply.
6. `P` fetches a served witness or chunk from `N` on the socket `N` opened. `Served` on `N` increments.

Also a unit test that `runRendezvous`’s module under test does not import `flatStateManager`, `beacon-light`, `rpc/server`, or `llamaServerBin` (a small source scan of `rendezvous.ts` + `cli/main.ts` early return is enough). Do not assert `process.memoryUsage().rss` in Vitest.

#### Commit 3 tests (extra)

| File | Cases |
| --- | --- |
| `test/args.spec.ts` | default `auto`; aliases; bad `extip` throws; `--max-inbound 0` throws; `--rendezvous` sets the flag |
| `test/machineOrchestrator` (existing spec) | NAT custody-live-calm stays `20/4`; public flag on that mode becomes `48/32`; `--max-inbound 40` raises peers to `>= 56`; `bal-catchup` stays `8/2` even when public; `maxPeersPerSubnet` stays `2` |
| cockpit / diagnose spec | four cockpit rows; Peers value contains `NAT` or `Public`; diagnose preface contains the long reachability line |
| `test/natTopology.spec.ts` | the 3-node gate above |

---

### Protocols repo — `v0.4.3`

[`devp2p/ETHY-0-SPEC.md`](../../../../protocols/devp2p/ETHY-0-SPEC.md) header status line: `v0.4.3`. Under §4.3 item 2, add:

- A responder **MUST** omit peers that are not verified inbound-reachable (outbound session to that endpoint, or a successful TCP dial-back).
- Inbound peers that fail the dial-back stay connected and **MUST** still serve `0x05` / `0x07` / `0x0b` / `0x0e` on that socket, and **MUST NOT** appear in `0x0a`.
- Message codes and RLP are unchanged.

One sentence in §11 pointing at reachability filtering. No new message section.

---

### Edge cases (do not rediscover these)

| Case | Behavior |
| --- | --- |
| `PONG.to` is `0.0.0.0`, multicast, or RFC 1918 | Drop the vote |
| Three votes, one `/16` | Stay unconfirmed |
| Confirmed IP, new quorum at `t = 10 s`, old IP still has a vote | Keep the old IP |
| Confirmed IP, all its votes expired | Take the new quorum immediately |
| Symmetric NAT (IP stable, UDP port changes) | Advertise the IP; `natHint: symmetric`; do not open mappings from the hint alone |
| Inbound peer `tcpPort === 0` | `outbound_only` without a probe |
| Inbound peer on `10/8` while we are on a public host | Do not probe; `outbound_only`; never PEX |
| Inbound peer on `127.0.0.1` in the loopback test | Do probe |
| Probe succeeds, peer already disconnected | Update the book anyway so a later PEX can advertise them |
| Book full of verified custodians, new `outbound_only` | Reject the insert |
| Book must drop someone, one verified row is the only holder of nibble `0xa` | Drop a different verified row or an unverified row |
| `GET_ETHY_PEERS` from a public requester | Strip private addresses even if a row is `verified_inbound` (loopback dev-swarm) |
| `GET_ETHY_PEERS` from `127.0.0.1` | Keep loopback custodians |
| `--nat auto` and the router never answers | Ready already fired; reachability `nat`; outbound serving works |
| `--nat extip:192.168.1.9` | CLI throws |
| `--nat extip:203.0.113.10` | Pin that IP; `PONG` cannot replace it; Machine treats the node as public |
| UPnP `LOCATION` is `http://203.0.113.10/...` or `http://router.local/...` | Do not fetch |
| UPnP body claims a control URL on another host | Do not POST |
| NAT-PMP refresh fails | Keep the last mapping until `stop`; do not crash the worker |
| `--public` but zero inbound yet | Public budget on; reflection may still fill `externalIp` |
| Two public inbound HELLO from the same IP | `inboundAccepted` stays `1` |
| Two public inbound HELLO from different IPs | Promote to `public` if still `unknown` or `nat` |
| `--full` seeder behind NAT without `--public` | Not public until a mapping, `extip`, or two real inbound HELLO. `--full` alone does **not** force the public budget (a laptop `--full` must not open `32` slots). Operator seeder passes `--public` |
| `--max-inbound` larger than `maxPeers` | Raise `maxPeers` to `override + 16` |
| Rendezvous inbound above `75%` | Rotate idle inbound non-custodians after `30 s`; keep `16` verified custodians |
| Rendezvous `GET_ETHY_PEERS` from mask `0` | Answer. Guest cap is off |
| DNS `resolveTxt` set | No `setServers` call |
| Tree with one ENR | Still a valid root + one branch + one record, all `<= 255` |
| Custom chain omits the new Common fields | Both getters return `[]` |

### Out of scope

Carrier-grade NAT hairpin beyond the dial-back result, real residential Wi-Fi in CI (Track F layer 4 stays a manual `P2P-LIVE` note), publishing a live `ethyDnsNetworks` value on Mainnet or Sepolia, WASM crypto, new npm dependencies, and any `ETHY/0` field addition.

### Implementer checklist

1. Common optional fields + snapshot + tests
2. `ExternalEndpointTracker`, ENR `seq` / IPv6, `DPTServer` `PONG` hook
3. `nat/*` + non-blocking worker start / stop
4. Reachability book, probe, PEX filter, serve-on-outbound, public telemetry
5. DNS builder + `resolveTxt` + bootnode/DNS merge
6. Ethy CLI, Machine budgets, four-row cockpit, diagnose line
7. `--rendezvous` entrypoint, export dump, DNS script, `P2P-LIVE.md`
8. `custody-nat-asymmetry-85-15` + `natTopology.spec.ts`
9. Protocols `v0.4.3` paragraph
10. `tsc`, package tests, Biome, spellcheck on `common`, `devp2p`, `ethy`

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

- Landed in four commits on `is-it-ethy-or-ai`: `@ethereumjs/common` (optional Ethy bootstrap DNS hooks) → `@ethereumjs/devp2p` (Tracks A/B/C/E) → small `devp2p` `exportVerifiedEndpoints` for rendezvous dumps → `@ethereumjs/ethy` (CLI, Machine, rendezvous, sim, loopback). Sibling `ethereumjs/protocols` `ETHY-0-SPEC.md` `v0.4.3` reachability bullet for `ETHY_PEX` (wire unchanged).
- EIP-1459 root signing uses DevP2P `ecsign` byte order so `parseAndVerifyRoot` round-trips with `buildEip1459Tree`.
- No deviations from §2 design locks. Gates: `common`/`devp2p`/`ethy` `tsc` and package tests green; spellcheck clean on touched paths.
- **Coordinator review hardening (`D-186`):** Fixed RFC 6886 NAT-PMP response offsets (`result` u16 at bytes 2–3, IPv4 at bytes 8–11, opcode `128 + op`, mapped port u16 at bytes 10–11, requested external port = internal port, ephemeral test port); hardened UPnP IGD multi-service `WANIPConnection`/`WANPPPConnection` XML selection, strict literal-IP SSRF guard (no `localhost`), SOAP timeout + `Fault` detection, and both IGD `:1`/`:2` search targets; switched `NatManager` `auto` mode to fast-fail `Promise.any` with `AbortController` socket cleanup; fixed `ExternalEndpointTracker` symmetric-NAT IP-only quorum grouping and `>= 1` fresh-vote dwell check; fixed `DPTServer` IPv6 `seq` comparison order and `PONG` UDP port fallback; fixed `enrTreeBuilder` multi-level branch recursion (`>64` records, multiple links, 0 records, non-duplicated zone root); fixed `EthyKnownPeerBook` 2026 Unix-timestamp eviction overflow and preserved probed reachability on repeat `STATUS`; fixed `Devp2pWorkerHost` passive public promotion (moved out of late `peer.events.on('connect')` into `_wirePeer` with `>= 2` threshold), concurrent reachability probes with loopback port-qualified cool-down, genuine `refuseInboundTcp` (skip `rlpx.listen`), Day-0 rendezvous idle rotation, serving `0x09 GET_ETHY_PEERS` in `ethyRendezvousMode` even when `goodCitizen: false`, DPT fork-context rollover, and `await nat.stop()`; strengthened `custody-nat-asymmetry-85-15` (all 64 nodes verified 16/16), `args.ts` integer/URL checks, `ethy-dns-tree.ts` `--key` handling, and 3-node loopback `natTopology.spec.ts` (NAT-first order + `0x0a ETHY_PEERS` wire check + `0x0c STATE_WITNESS` delivery).
