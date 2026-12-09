# Ethy threat model

Authoritative trust boundaries for the Ethy desktop node: P2P, beacon REST, local JSON-RPC, managed AI downloads, on-chain untrusted text, and terminal output.

This document is **not** a vulnerability disclosure policy or bug-bounty program.

## Trust boundaries

```
[Internet P2P] ──RLPx/Snappy caps/subnet diversity──► [Ethy execution + custody]
[Beacon HTTPS] ──size-capped REST──► [CL light client verify]
[Browser / dapp / wallet] ──Host+CORS+JSON POST──► [127.0.0.1 JSON-RPC]
[GitHub / HuggingFace] ──pinned SHA-256──► [Managed llama-server + GGUF]
[On-chain strings] ──sanitize + XML framing──► [Local LLM prompts]
[LLM + P2P clientId] ──sanitizeTerminalText──► [User terminal]
```

| Boundary | Trust level | Primary mitigations |
| --- | --- | --- |
| P2P peers | Untrusted | Snappy pre-length caps, frame ceiling, `/16` subnet diversity, sanitized `HELLO.clientId` |
| Beacon REST | Semi-trusted TLS | `https:` endpoints, 2 MiB body cap, loopback-only `http:` overrides |
| JSON-RPC callers | Untrusted (browser CSRF) | Loopback bind default, strict `Host`, `Content-Type: application/json`, opt-in CORS |
| AI release downloads | Untrusted until verified | Pinned archive + GGUF SHA-256, safe tarball/zip extraction, hardened `curl` |
| On-chain / P2P text | Untrusted content | `<untrusted_onchain_data>` framing, output URL stripping, read-only LLM tools |
| Terminal | User-owned | OSC/CSI/C0/C1 and bidirectional override stripping on untrusted ingress |

## Supply-chain verification

- Official `ggml-org/llama.cpp` `b12535` platform archives and the default `Qwen3.5-2B-Q4_K_M.gguf` pin lowercase 64-hex SHA-256 digests in source.
- Managed installs verify the archive before extraction and store `.verified.json` with the extracted `llama-server` binary hash; managed binaries are re-checked before spawn.
- `ETHY_LLAMA_SERVER_BIN` / PATH `llama-server` skips download verification (explicit operator trust).
- Custom download URLs require `ETHY_LLAMA_SERVER_SHA256` / `ETHY_DEFAULT_MODEL_SHA256` or `--ai-allow-unverified-download` / `ETHY_ALLOW_UNVERIFIED_AI_DOWNLOAD=1`.

## JSON-RPC wallet guidance

- **Default:** `--rpc-host 127.0.0.1`, strict `Host`, no wildcard CORS, `POST` JSON only.
- **Local dapp dev:** `--rpc-cors-domain http://localhost:5173` (or `127.0.0.1:*`, extension patterns).
- **Remote exposure:** `--rpc-allow-remote` plus a reverse proxy with authentication — Ethy has no RPC auth layer.

## Non-goals (follow-up work packages)

- Open-world `0x0b` cold-miss privacy and tx broadcast IP leakage (`WP-24`).
- CL weak-subjectivity / multi-endpoint bootstrap quorum (`WP-23`).
- Multi-instance locking and disk-full guardrails (`WP-25`).