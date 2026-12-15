# Ethy Threat Model (`THREAT-MODEL.md`)

> **Scope note:** This document describes Ethy's engineering trust boundaries, attacker model, and implemented mitigations for developers and operators. It is **not** a vulnerability disclosure or bug-bounty policy.

---

## 1. System Architecture & Trust Boundaries

Ethy (`@ethereumjs/ethy`) connects five distinct trust zones inside a single desktop / headless process:

```
  [Untrusted P2P Swarm: DevP2P / RLPx / ETH / SNAP / ETHY/0]
                          │  (1) Wire framing, Snappy bounds, subnet caps,
                          │      MPT/BAL/BLS cryptographic verification
                          ▼
  [Untrusted Beacon CL REST APIs] ──(2) HTTPS + 2 MiB body cap + BLS sync committee──▶ [Ethy Core & Local Disk]
                                                                                          │      │
  [Untrusted Remote Releases: GitHub / HuggingFace] ──(3) HTTPS + Pinned SHA-256──────────┘      │
                                                                                                 │
  [Local Browser / Wallet / Dapp / CLI] ◀──(4) Loopback bind + Host/CORS/415──────────────[JSON-RPC :8545]
                                                                                                 │
  [Local Terminal & Optional Local LLM] ◀──(5) Tag framing + Read-only tools + ANSI strip────────┘
```

| Boundary | Untrusted Input | Security Control | Code Location |
| --- | --- | --- | --- |
| **1. DevP2P / RLPx** | Frame headers, Snappy payloads, `HELLO.clientId`, peer IPs, `ETHY/0` & `SNAP/1` chunks | Pre-allocation `uint32` Snappy header bounds (`64 KiB` control / `16 MiB` subprotocol), compressed frame ceiling, `HELLO.clientId` control stripping + `256`-char cap, IPv4 `/16` & IPv6 `/32` subnet peer caps (`maxPeersPerSubnet: 2`, loopback & `--connect` exempt), MPT/BAL/witness proof verification | `packages/devp2p/src/rlpx/snappyBounds.ts`, `peer.ts`, `subnet.ts`, `rlpx.ts`; `packages/ethy/src/persist/peerBook.ts` |
| **2. Beacon CL REST** | Remote HTTP JSON responses, endpoint URLs | `MAX_BEACON_RESPONSE_BYTES` (`2 MiB`) streaming + `Content-Length` cap with mid-stream cancel & failover; HTTPS required for non-loopback `overrideEndpoint` unless `allowInsecureHttp: true`; BLS12-381 Sync Committee verification | `packages/beacon-light/src/transport.ts`, `client.ts` |
| **3. AI Supply Chain** | Prebuilt `llama-server` archives & `Qwen3.5-2B` GGUF model downloads | HTTPS-only official downloads (`curl` HTTPS protocol & redirect lock, integer `--max-filesize`, `--` terminator), pinned `SHA-256` digests on all 4 platforms (`llama.cpp` `b13098`) + default GGUF, pre-extraction path traversal & symlink/hard-link checks, post-extraction `.verified.json` re-checked before every spawn | `packages/ethy/src/ai/llamaServerBin.ts`, `curlDownload.ts`, `downloadUrl.ts`, `managedModel.ts`, `modelStore.ts`, `managedRunner.ts` |
| **4. Local JSON-RPC & EVM sandbox** | Browser tabs, DNS-rebinding pages, cross-origin scripts, oversized/batch bodies, hostile `eth_call` overrides, tx-pool floods | Loopback bind (`127.0.0.1`) by default; non-loopback `--rpc-host` refused without `--rpc-allow-remote`; `Host` allowlist; CORS disabled by default (no wildcard `*`); strict `Content-Type: application/json` (`415`); `1 MiB` body & `64`-item batch caps; `methodStats` on null-prototype map with `<unknown>` bucket; unknown `blockHash` tags error (no head fallback); `eth_getLogs` address/topic/log caps; `stateOverride` account/slot/code bounds; bounded EVM sandbox lanes (`-32005` when saturated); raw-tx `128 KiB` / chain-id / gas-limit pool validation | `packages/ethy/src/rpc/security.ts`, `server.ts`, `methods.ts`, `cli/main.ts`; `evm/stateOverride.ts`, `evm/queue.ts`; `txpool/validate.ts` |
| **5. AI & Terminal** | On-chain graffiti, ERC-20 names/symbols, ENS names, bytecode strings, calldata, peer IDs, LLM replies | `<untrusted_onchain_data field="...">` tag framing with tag-escape neutralization; strict read-only LLM tool allowlist (`isLlmToolAllowed`, no `drop`/`send`/`pause`/`resume`/`reassign` and no `disconnectPeer` handle); phishing URL stripping; `sanitizeTerminalText` (OSC/CSI/DCS/8-bit C1/bidirectional overrides) | `packages/ethy/src/ai/untrustedText.ts`, `forensicDossierBuilder.ts`, `storyNarrator.ts`, `parseStoryOutput.ts`, `localHttpEngine.ts`, `toolCatalog.ts`; `packages/ethy/src/tui/ansi.ts` |

---

## 2. Attacker & Threat Matrix

| Attacker Class | Attack Vector | Mitigation | Residual Risk |
| --- | --- | --- | --- |
| **Malicious P2P Peer** | 100 MiB / 4 GiB Snappy decompression bomb in a tiny RLPx frame | `readSnappyUncompressedLength` unsigned `uint32` check rejects oversized frames before calling `snappy.uncompress` and disconnects (`PROTOCOL_ERROR` / `SUBPROTOCOL_ERROR`). | CPU work of initial decryption on valid frames up to `16 MiB`. |
| **Malicious P2P Peer** | Eclipse attack filling all peer slots from one cloud `/16` or IPv6 `/32` | `maxPeersPerSubnet: 2` on RLPx inbound & outbound connections plus `PEER_BOOK_MAX_PER_SUBNET = 4` / `2` dials per subnet in `PeerBookStore`. | Distributed multi-ASN Sybil fleets (mitigated further by CL weak subjectivity & Day-0 bootstrap in `WP-22`/`WP-23`). |
| **Malicious P2P Peer / Proposer** | Terminal escape injection (OSC 52 clipboard write, title spoof, CSI clear, RLO spoofing) in `HELLO.clientId`, block `extraData` graffiti, or contract strings | Stripped at `devp2p` `HELLO` decode, `peerCoordinator`/`peerBook` ingress, `LiveHeadPlaza`/debug views, and all LLM story/intent displays via `sanitizeTerminalText`. | None for known ANSI/OSC/CSI/C1/bidirectional sequences; future terminal-proprietary extensions remain an ongoing review item. |
| **Compromised Mirror / MITM** | Tampered `llama-server` release archive, zip-slip / escaping symlink, or tampered GGUF weights | HTTPS + pinned `SHA-256` verification before extraction/rename; archive entry & verbose `tar` symlink/hard-link checks; `.verified.json` re-verified before every child spawn. | Upstream maintainer key compromise at the time a pin is updated (always verify digests from official release metadata when bumping pins). |
| **Malicious Website in Local Browser** | CSRF (`text/plain`), cross-origin `fetch()`, or DNS rebinding targeting `http://127.0.0.1:8545` | `Host` header allowlist (`localhost`, `127.0.0.1`, `[::1]`), CORS off by default (`403` on any unexpected `Origin`), strict `application/json` `Content-Type` (`415`). | Local processes on the same machine can still call loopback JSON-RPC (no authentication; same model as Geth/Reth). |
| **On-Chain Prompt Injector** | Adversarial instructions or phishing URLs inside ERC-20 `name()`/`symbol()`, ENS names, calldata, or validator graffiti | Wrapped in `<untrusted_onchain_data>` with explicit system boundary directives; LLM restricted to read-only catalog (`isLlmToolAllowed`); HTTP/HTTPS/`www.` URLs stripped from LLM outputs. | Small local models can still misread benign prose; no automated state mutation or signing is reachable from the LLM. |
| **Rogue Beacon CL Endpoint** | Infinite chunked response stream or HTTP downgrade | `BeaconLightTransport` enforces `2 MiB` cap on both `Content-Length` and streaming `ReadableStream`, cancels mid-stream, and rotates to the next endpoint; remote `http://` rejected by default. | Metadata visibility of requested roots to the configured CL provider (addressed in `WP-24`). |
| **Malicious P2P Peer (Ethy sync)** | Forged `chunkStateRoot`, unanchored `BAL_RANGE`, `kind=2` storage injection, empty-slab tombstones, forged block bodies/receipts, BAL hash mismatch | `chunkStateRoot` / origin bound to in-flight flight; `BAL_RANGE` reqId+peer+sequence+parent-hash checks; storage `kind=2` roots matched to in-flight tasks; verified-only `lastKey`/`hasRight`; `verifyBundleRoots` before serve; `applyBlockBal` fail-closed before head advance; empty-proof verification in `snapVerifyJob` | Residual risk if all peers collude on the same wrong fork (mitigated by CL anchor + bundle root checks). |
| **Malicious P2P Peer (root assembly)** | Combinatorial bucket-hash explosion during `STATY/0` root assembly | Top-`4` candidates per bucket and `≤16` combination budget before Cartesian search. | Wide peer disagreement may defer to SNAP fallback. |
| **Local LLM client misconfiguration** | Redirect SSRF, credential URLs, oversized JSON, IPv6 loopback bypass | `assertLlmBaseUrl` rejects embedded credentials; `fetch` uses `redirect: 'error'`; `2 MiB` JSON cap; `[::1]` loopback allowlist; dispatch cards sanitized like story output. | Operator must still trust the configured local inference endpoint. |

---

## 3. Supply-Chain Pinning & Update Policy

1. **Pinned `llama.cpp` Release (`b13098`):**
   - `packages/ethy/src/ai/llamaServerBin.ts` pins `LLAMA_CPP_RELEASE_TAG = 'b13098'` (includes Qwen 4 model architecture support) with exact `expectedBytes` and `SHA-256` digests for all four prebuilt targets: `darwin-arm64`, `darwin-x64`, `linux-x64`, and `win32-x64`.
   - After extraction, Ethy writes `<dataDir>/bin/llama-<tag>/.verified.json` recording the archive and binary `SHA-256` digests, and re-verifies the managed binary on disk before spawning.
2. **Pinned Default GGUF Model (`Qwen3.5-2B-Q4_K_M.gguf`):**
   - `packages/ethy/src/ai/managedModel.ts` pins the HuggingFace LFS `SHA-256` (`oid`) and expected byte size. Streaming verification runs on `.part` before atomic rename to the final path.
3. **Custom Mirror / Override Policy (Fail-Closed):**
   - Setting `ETHY_LLAMA_SERVER_URL` or `ETHY_DEFAULT_MODEL_URL` to a non-official URL **fails closed** unless a matching 64-hex `ETHY_LLAMA_SERVER_SHA256` / `ETHY_DEFAULT_MODEL_SHA256` is supplied **or** the user explicitly passes `--ai-allow-unverified-download` (or `ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD=1`), which logs a `warn` diagnostic in `/diag`.
   - Plain `http://` is permitted only for loopback (`127.0.0.1`, `localhost`, `::1`) on custom override URLs; remote URLs must use `https://`.
4. **Updating Pins Safely:**
   - Fetch release asset digests and sizes directly from the official upstream release API (`ggml-org/llama.cpp` GitHub Releases API `digest` field; HuggingFace `lfs.oid` API), update all four platform entries together, and run `npm test` in `packages/ethy` (which asserts 64-hex pins across all 4 platforms and default model).

---

## 4. JSON-RPC Exposure & Wallet Configuration

- **Default posture (safest for CLI / Foundry / local scripts):**
  - Binds `127.0.0.1:8545`, accepts `Host: localhost | 127.0.0.1 | [::1]`, rejects cross-origin browser requests (`cors=off`), requires `Content-Type: application/json`.
  - Inspect live posture anytime with `/rpc` (`Security: bind=... hosts=... cors=...`).
- **Local dapp development (`Vite` / `Next.js`):**
  ```bash
  ethy --rpc-cors-domain http://localhost:5173
  ```
  Explicit port rules match that exact origin only (`http://localhost:5173` does **not** match `:3000` or `localhost:5173.evil.com`). Use `http://localhost:*` only when multiple ephemeral loopback dev ports are needed.
- **Browser wallet extensions (MetaMask / Frame / Chromium & Firefox wallets):**
  ```bash
  ethy --rpc-cors-domain "chrome-extension://*,moz-extension://*"
  ```
- **Remote / server deployments:**
  - Non-loopback `--rpc-host` (for example `0.0.0.0`) refuses to start unless `--rpc-allow-remote` is explicitly passed.
  - Because Ethereum JSON-RPC has **no built-in authentication or TLS**, always terminate TLS and authentication in a reverse proxy (`nginx`, `Caddy`, or VPN/SSH tunnel) and set `--rpc-hosts <your-domain>` explicitly.

---

## 5. Explicit Non-Goals & Deferred Tracks

- **No wallet key custody or transaction signing:** Ethy never holds private keys or signs transactions (`eth_sendRawTransaction` accepts pre-signed raw bytes only).
- **Network privacy & metadata resistance:** see [§6. Privacy and Information-Leakage Boundaries](#6-privacy-and-information-leakage-boundaries).
- **Live hardfork transitions & CL weak-subjectivity expiry recovery:** tracked in [`WP-23`](./work-packages/WP-23-live-hardforks-cl-weak-subjectivity-and-schema-evolution.md).
- **Multi-instance disk locks & free-space guardrails:** `<datadir>/ethy.lock` blocks dual-process corruption; `--min-disk-gb` pauses heavy disk writes before out-of-space. Loopback `/health` and opt-in `/metrics` reuse the JSON-RPC Host allowlist (no peer IPs or paths in responses).

---

## 6. Privacy and Information-Leakage Boundaries

Ethy separates **closed-world** custody (local subtree tries you arm from verified anchors) from **open-world** reads (single-hop `0x0b GET_STATE_WITNESS` to a remote custodian). Wallets and dapps should assume the network learns what you query in the open path, while closed buckets stay on disk.

| Topic | What callers should assume |
| --- | --- |
| Closed-world (`N/16` buckets, `16/16` on `--full`) | Account/storage in your armed buckets is served locally; no `0x0b` witness is sent for those nibbles. |
| Open-world (`0x0b`) | The chosen custodian sees the requested account hashes (and slot hashes in the batch). When two or more fresh custodians exist, Ethy rotates across them instead of pinning every query to the highest pivot. |
| `bucketsBitmask` in `ETHY STATUS` | Derived only from `selectCustodyBuckets(publicNodeId, --custody)`; wallet addresses cannot steer your advertised custody mask. |
| CL REST (`--beacon-url` / `--cl-url`) | Loopback URLs are classified `local`; remote HTTPS is `public_rest` and learns which beacon roots you request. Embedded URL credentials are stripped before the spine and TUI store the endpoint. |
| `eth_sendRawTransaction` | Full raw txs go to up to `min(ceil(sqrt(peers)), 4)` ETH peers; the rest receive hash-only announces — not every peer gets the full blob. |
| HTTP + `ws://` on port `8545` | Same bind and `Host` allowlist as HTTP. Browsers must pass `Origin` against `--rpc-cors-domain`; missing `Origin` is normal for Node/Foundry CLIs (see §4). |
