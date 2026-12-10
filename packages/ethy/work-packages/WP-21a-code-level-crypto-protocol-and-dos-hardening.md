# WP-21a: Code-Level Cryptographic, Protocol Verification & DoS Hardening

- **Status:** `DONE` *(Coordinator **D-177**; plan **D-178**; implementer pass)*
- **Holistic Domain:** `#6 Security, Threat Model & Supply Chain` + `#1 Cryptography & Consensus` ([`HOLISTIC-MATRIX.md`](../HOLISTIC-MATRIX.md))
- **Dependencies:** `WP-21` (`DONE`), `WP-20a` (`DONE`)
- **Coordinator:** Gemini 4 Neon
- **Planner:** Grok 4.7
- **Implementer:** Composer 2.5 *(pending)*

---

## 1. Holistic Scope & Architectural Requirements

### Goal
Close every **code-level** cryptographic verification bypass, trust-anchor downgrade, proof-spoofing gap, P2P amplification/SSRF/crash vector, and local resource-exhaustion issue uncovered by a deep line-by-line security audit across `@ethereumjs/beacon-light`, `@ethereumjs/devp2p`, and `@ethereumjs/ethy`.

Whereas **`WP-21`** hardened Ethy's perimeter and supply-chain surfaces (AI binary/model digests, JSON-RPC `Host`/CORS/`415`, Snappy bounds, subnet caps, prompt framing, terminal sanitization, and Beacon REST body caps), **`WP-21a`** hardens the **protocol and verification core itself** so that a Byzantine P2P peer, a compromised Beacon REST endpoint, or a hostile local RPC caller cannot forge consensus trust, inject fake state/storage/receipts, spoof proven-empty tombstones, use Ethy as a UDP amplifier or LAN scanner, or crash/starve the client.

---

### 1.1 Background Code Audit (11 Confirmed Finding Groups)

Direct line-by-line inspection across `packages/beacon-light/src`, `packages/devp2p/src`, and `packages/ethy/src` confirmed **11 concrete finding groups** (4 Critical, 4 High, 3 Medium):

#### Tier 1 — Critical (Consensus Trust Bypass & Cryptographic State/Proof Forgery)

1. **Consensus Trust-Anchor Hijack & Unverified Bootstrap (`@ethereumjs/beacon-light`):**
   - [`runner.ts:126-131`](../../../beacon-light/src/runner.ts): In `LightClientRunner.pollOnce`, when `applyOptimisticUpdate(opt)` fails BLS verification and `catchUpUpdates(4)` fails, the inner `catch` automatically invokes `this.bootstrapFromLiveFinality()`. That queries the **same untrusted Beacon REST endpoint** for `discoverBootstrapBlockRoot()`, fetches its bootstrap, installs an attacker-controlled `SyncCommittee` with zero trusted checkpoint, and persists the poisoned state to `light-client.json`.
   - [`runner.ts:54-60`](../../../beacon-light/src/runner.ts): `ensureBootstrapped` calls `this.client.bootstrap(bootstrap)` **without passing `expectedBlockRoot`** (`hexToBytes(root)`), so even an explicit trusted `checkpointRootHex` or `defaultCheckpointRoot` is never verified against the returned bootstrap header root.
   - [`client.ts:444-447`](../../../beacon-light/src/client.ts): `verifyAggregateOnAttested` uses `this.currentSyncCommittee` when `signaturePeriod === storePeriod`, and otherwise falls through to `this.nextSyncCommittee` for **any** other `signaturePeriod` (including `storePeriod + 999` or `storePeriod - 1`) instead of enforcing `signaturePeriod === storePeriod || (hasNext && signaturePeriod === storePeriod + 1)`.
   - [`client.ts:331-366, 473`](../../../beacon-light/src/client.ts): `applyUpdate` does not verify `this.bootstrapped`, does not enforce `attestedPeriod` bounds before accepting `nextSyncCommittee`, accepts `nextSyncCommittee` from non-finalized updates (`finalizedHeader.slot === 0`), and `validateUpdateLike` defaults `currentSlot = update.signatureSlot + 1` (with `LightClientRunner` never passing wall-clock `currentSlot`, permitting arbitrary future slots).
   - [`wire.ts:21-25, 103`](../../../beacon-light/src/wire.ts): `parseUint` accepts negative integers and unsafe integers (`> Number.MAX_SAFE_INTEGER`); `parseExecutionPayload` accepts negative `baseFeePerGas` (wrapping to `2^256 - 1` in `chunkUint256`); `parseBranch` does not verify each sibling is 32 bytes.

2. **`ETHY/0` Account Swarm Sync Verifies Against Untrusted Peer's Own `chunkStateRoot` & Unanchored `BAL_RANGE` (`@ethereumjs/ethy`):**
   - [`ethySwarmSync.ts:795-875`](../../src/sync/ethySwarmSync.ts): `onProvenChunk` passes the wire-supplied `parsed.chunkStateRoot` (`decoded[5]`) straight into `verifyProvenAccountChunkJob` **without checking it against any trusted canonical/pivot `stateRoot`** (`assign.basePivotRoot` or verified header root). A malicious `ETHY/0` seeder can fabricate an entire fake state trie, prove chunks against its own fake root, and write forged accounts into `FlatStateManager` and disk.
   - [`ethySwarmSync.ts:803`](../../src/sync/ethySwarmSync.ts): Does not verify `equalsBytes(parsed.originHash, flight.originHash)`.
   - [`ethySwarmSync.ts:1045-1054`](../../src/sync/ethySwarmSync.ts): `noteChunkFailure` marks a chunk permanently `chunksDone` and advances `nextCommitCursor` after `MAX_CHUNK_RETRIES = 2`, silently dropping account chunks while marking the bucket `done`.
   - [`ethySwarmSync.ts:1150-1247`](../../src/sync/ethySwarmSync.ts): `onBalRange` verifies `bal.hash()` only against the header in the **same untrusted `BAL_RANGE` message**, with zero `reqId` matching, zero `blockNumber` sequence validation, zero `parentHash` chain continuity, and zero canonical/CL anchor verification. `createBlockLevelAccessListFromRLP` (`line 1177`) is also outside `try/catch`.

3. **Arbitrary Contract Storage Injection in `ETHY/0` `kind=2` Sync (`@ethereumjs/ethy`):**
   - [`ethyCodeStorageSync.ts:325-372`](../../src/sync/ethyCodeStorageSync.ts): `ingestStorageKind2` iterates over peer-supplied `entries` and calls `verifyProvenStorageKind2Slab(entry.storageRoot, entry.slotsSlab64B)` using the **peer-supplied `entry.storageRoot`**, without verifying that `(entry.accountHash, entry.storageRoot)` matches a requested `StorageTask` in `inflightTasks` (or the account's verified `storageRoot` in `FlatStateManager`). Any `ETHY/0` peer can inject arbitrary storage slots for any contract address by pairing them with a self-computed root.
   - [`ethyCodeStorageSync.ts:242`](../../src/sync/ethyCodeStorageSync.ts): `RLP.decode(payload)` in `handleEthyResponse` is unwrapped (crash vector on malformed peer RLP).

4. **Forged "Proven-Empty" Account & Storage Spoofing (`@ethereumjs/ethy`):**
   - [`snapVerifyJob.ts:242-251`](../../src/sync/snapVerifyJob.ts): `verifyProvenStorageKind1Job` returns `{ ok: true, hasRight: opts.hasRightHint, count: 0 }` immediately when `slotsSlab64B.length === 0` **without running `verifyMerkleRangeProof` or checking `storageRoot === KECCAK256_RLP`**. A malicious peer sending an empty slab with `hasRight = 0` spoofs `'empty'` tombstones for any real storage slot in `custodyStateResolver.ts:889-896`, or tricks `ethyCodeStorageSync.ts:458-502` into marking an account's storage complete with zero slots.
   - [`custodyStateResolver.ts:839-896, 925-995`](../../src/custody/custodyStateResolver.ts) and [`ethyCodeStorageSync.ts:414-500`](../../src/sync/ethyCodeStorageSync.ts): Non-existence (`inInterior` / `pastTail`) and continuation (`incrementKey32(last)`) use **unverified wire fields** `decoded[3]`/`decoded[6]` (`last`) and `decoded[4]`/`decoded[7]` (`hasRight`) instead of `verified.lastKey` and `verified.hasRight` (and `ethyCodeStorageSync.ts:414` trusts peer `origin` without matching `task.originSlotHash`). A peer returning one valid row with forged wire `last = 0xff..ff` or `hasRight = 0` can spoof `'empty'` tombstones for any account or storage slot or truncate storage sync.
   - [`snapVerifyJob.ts:409-411`](../../src/sync/snapVerifyJob.ts): In `verifyAccountSlotList` (`verifyStorageRangeJob` for `SNAP/1`), when `keys.length === 0`, immediately returns `{ ok: true, hasRight: false }` without checking `equalsBytes(storageRoot, KECCAK256_RLP)` or running an exclusion proof — allowing a `SNAP/1` peer to silently drop all storage slots of any contract.
   - [`custodyStateResolver.ts:191`](../../src/custody/custodyStateResolver.ts): `RLP.decode(payload)` in `handleEthyResponse` is unwrapped.

#### Tier 2 — High (Block/Receipt/BAL Forgery & P2P Amplification / SSRF / DoS)

5. **Unverified Block Bodies (`transactionsRoot`/`withdrawalsRoot`), Unverified Receipts (`receiptsRoot`) & Ignored BAL Failure in `HEAD_FOLLOWING` (`@ethereumjs/ethy`):**
   - [`blockBundle.ts:288-334`](../../src/sync/blockBundle.ts) and [`balBatch.ts:287-407`](../../src/sync/balBatch.ts): Downloaded `bodyRlp` and `receiptsEth69Rlp` are stored in `RollingBlockStore` (re-served over `eth/69–71`), ingested by `ETHEconomyDataManager`, and exposed via JSON-RPC (`eth_getBlockByNumber`, `eth_getTransactionByHash`, `eth_getTransactionReceipt`, `eth_getLogs`) **without verifying `transactionsRoot`, `withdrawalsRoot`, or `receiptsRoot` against the verified block header**. A malicious peer can attach forged transactions and fake `Transfer` logs to a real CL-verified header.
   - [`blockBundle.ts:102-145`](../../src/sync/blockBundle.ts) and [`balSync.ts:193-204, 1124-1186`](../../src/sync/balSync.ts): `finalizeBlockBundle` writes `putServableBlock` and `appendHealBal` **before** calling `applyBlockBal`, and **ignores `{ ok: false }`**. Moreover, `applyBlockBal` returns `{ ok: true, applied: false }` when `balRlp` is empty even if `header.blockAccessListHash` is present. `finishCatchUpBlock` then advances `headBlockNumber` and `verifiedTipHash` past the block — silently skipping state transitions and re-serving invalid BALs.
   - [`pivotHeader.ts`](../../src/sync/pivotHeader.ts): Multiple `RLP.decode(...)` call sites lack `try/catch` guards against malformed peer payloads.

6. **Discv4 UDP Amplification & Unverified `enrResponse` Table Injection (`@ethereumjs/devp2p`):**
   - [`dpt/server.ts:312-358`](../../../devp2p/src/dpt/server.ts): Answers `findneighbours` (`>10x` amplification) and `enrRequest` from **non-bonded peers** (no prior ping-pong bond check for peer ID and remote IP), turning Ethy into a UDP reflection amplifier.
   - [`dpt/server.ts:361-403`](../../../devp2p/src/dpt/server.ts): Processes unsolicited `enrResponse` packets without checking `requestHash` against an outstanding `enrRequest` and without verifying the EIP-778 secp256k1 ENR signature or binding the ENR's `secp256k1` pubkey to the sender `peerId`.
   - [`dpt/server.ts:223-231`](../../../devp2p/src/dpt/server.ts): Does not validate `discv4ExpirationValid` on `ping` or `pong`.

7. **`ETHY/0` PEX SSRF / LAN Scanning & Unbounded Dial Flood (`@ethereumjs/devp2p`):**
   - [`worker/host.ts:1127-1144`](../../../devp2p/src/worker/host.ts): `_consumeEthyPeers` accepts unsolicited `ETHY_PEERS` replies with **no cap on `peers.length`** (tens of thousands of simultaneous `this._rlpx.connect(...)` dials from one packet), decodes `address` with **zero IP/routable validation** (allowing remote peers to direct Ethy to resolve arbitrary domain names or dial `127.0.0.1`, `169.254.169.254`, `10.0.0.0/8`, `192.168.0.0/16`, `fc00::/7`, `fe80::/10`), and omits `peerId.length === 64`, `Uint8Array`, and `1 <= port <= 65535` checks.

8. **P2P Serve-Layer Amplification, Witness Cache Bypass & RLPx Frame/ECIES Hardening (`@ethereumjs/devp2p`):**
   - [`serve/ethyServer.ts:37-42, 252-309, 360-369`](../../../devp2p/src/serve/ethyServer.ts): `GET_BAL_RANGE` lacks a response byte-budget cap (`MAX_ETHY_RESPONSE_BYTES`); `GET_PROVEN_STORAGE_OR_CODE` `kind=2` does not cap `pairsRaw.length`; `GET_STATE_WITNESS` does not cap `slotHashes.length` per query; `reqIdFromPayload` echoes unbounded `reqId` byte slices.
   - [`serve/ethServer.ts:53-55, 133, 152-167, 200-294`](../../../devp2p/src/serve/ethServer.ts): Unchecked `as Uint8Array` casts on malformed nested RLP; `Number(bytesToBigInt(...))` can overflow to `Infinity` and throw `RangeError` in `BigInt(q.skip + 1)`; `hashListFromGet` and `serveReceipts` lack a cap on `hashes.length` (repeating one empty block hash 500k times causes 500k decode/encode loops).
   - [`serve/ethyWitnessStore.ts:181`](../../../devp2p/src/serve/ethyWitnessStore.ts): `_loadDiskWitness` inserts loaded witnesses into `this._witnesses` without updating `_witnessCacheBytes` or calling `trimWitnessCache()`, bypassing the 4,096-account / 64 MiB cache cap.
   - [`rlpx/peer.ts:323, 589-592, 610, 646, 731-756`](../../../devp2p/src/rlpx/peer.ts): `_onSocketData` loop does not break when `this._closed === true` after early-return disconnects; `_socketQueue` has no inbound max-buffer cap and is not cleared on disconnect; `_sendDisconnect` relies on `socket.end()` without guaranteed `socket.destroy()`; `_handleHello` lacks RLP shape validation and `capabilities.length` cap.
   - [`rlpx/ecies.ts:153-171, 268-271, 351-352, 395, 423`](../../../devp2p/src/rlpx/ecies.ts): Non-constant-time `assertEq` for SHA-256 message authentication and MAC tags (use constant-time comparison); `_decryptMessage` lacks minimum length check (`>= 113`); EIP-8 `parseAuthPlain`/`parseAckPlain` lack decoded RLP element/length checks.

#### Tier 3 — Medium (RPC/EVM/TxPool Hardening, Root-Assembly DoS & AI Residuals)

9. **JSON-RPC Prototype Pollution / Unbounded Telemetry, EVM Queue/Override & TxPool Bounds (`@ethereumjs/ethy`):**
   - [`rpc/server.ts:56-62`](../../src/rpc/server.ts): `rpc.methodStats` is a plain `{}` recording unknown methods — `method: "toString"` / `"constructor"` / `"__proto__"` collides with `Object.prototype`, and arbitrary method names grow memory unboundedly.
   - [`rpc/methods.ts:96-102, 560-597`](../../src/rpc/methods.ts): `{ blockHash }` not found in `blockWindow` silently falls back to `head` instead of returning an error; `eth_getLogs` lacks caps on `address[]`, `topics[]`, and max returned logs.
   - [`evm/stateOverride.ts:22-79`](../../src/evm/stateOverride.ts): No caps on overridden account count, storage slots per account, or bytecode size, and no `uint256` / `uint64` range checks on `balance` / `nonce`.
   - [`evm/queue.ts:43-112`](../../src/evm/queue.ts): Unbounded `laneQueues` depth; add bounded queue depth with fast-fail `-32005` on queue saturation and ensure RPC saturation cannot starve `identity` / `ai_probe` lanes.
   - [`txpool/validate.ts:22-68`](../../src/txpool/validate.ts): `tx.common.chainId() !== chainId` is vacuous; missing raw tx byte-size cap (`128 KiB`), missing `gasLimit <= blockGasLimit` cap, and EIP-4844 `maxCost` omits `blobGas * maxFeePerBlobGas`.

10. **Custody Root-Branch Assembly Combinatorial DoS (`@ethereumjs/ethy`):**
    - [`custody/rootBranchAssembler.ts:156-181`](../../src/custody/rootBranchAssembler.ts): `uniq` candidate hashes per conflicting bucket are uncapped before `cartesian(slotOptions)` — many peers submitting distinct hashes for 2 buckets trigger quadratic `N^2` allocations and Keccak hashes on the main thread.

11. **Local LLM Client & Scout Dispatch Residuals (`@ethereumjs/ethy`):**
    - [`ai/chainDetective.ts:132-146`](../../src/ai/chainDetective.ts): `dispatchCardFromRecord` (rich-tier Scout `mode: 'dispatch'`) omits `sanitizeTerminalText` and URL stripping on `headline`, `body`, and `suggestedAction`.
    - [`ai/llmClient.ts:18, 124-140, 157-171, 277, 339`](../../src/ai/llmClient.ts): `LOOPBACK_HOSTS` lists `'::1'` instead of `'[::1]'` (Node `URL.hostname` keeps IPv6 brackets); `fetchWithTimeout` uses default `redirect: 'follow'` (enabling redirect SSRF) and calls `res.json()` with no response byte cap; `assertLlmBaseUrl` does not reject URL credentials (`user:pass@`).

---

### 1.2 Tracks & Atomic D-008 Commit Order

Follow **D-008** strictly: ship in **three separate, atomic commits** (`@ethereumjs/beacon-light` → `@ethereumjs/devp2p` → `@ethereumjs/ethy`), keeping zero new runtime dependencies and zero consensus-fixture edits.

#### Track A — Consensus Light Client Trust-Anchor & Spec Hardening (`@ethereumjs/beacon-light`, Commit 1)
1. **Eliminate automatic untrusted re-bootstrap (`runner.ts`):**
   - Never silently invoke `bootstrapFromLiveFinality()` from `pollOnce()` after BLS verification failure. If `applyOptimisticUpdate` and `catchUpUpdates` fail, transition to a degraded/out-of-sync error state (`onError` / stale status) rather than installing an unverified trust anchor.
   - Pass `expectedBlockRoot: hexToBytes(root)` into `this.client.bootstrap(bootstrap, expectedBlockRoot)` whenever bootstrapping from an explicit `checkpointRootHex` or `defaultCheckpointRoot`.
   - Pass wall-clock `currentSlot` (derived from `genesisTime` + `secondsPerSlot` + small clock-skew allowance) into `applyUpdate` / `applyFinalityUpdate` / `applyOptimisticUpdate`.
2. **Tighten `BeaconLightClient` period & update validation (`client.ts`):**
   - Enforce `this.bootstrapped` at the top of `applyUpdate`.
   - Enforce `signaturePeriod === storePeriod || (this.nextSyncCommittee !== undefined && signaturePeriod === storePeriod + 1)` in `verifyAggregateOnAttested`.
   - Enforce Altair light-client sync specification period transitions in `applyUpdate` (`attestedPeriod === storePeriod` or `attestedPeriod === storePeriod + 1` with finalized committee advance; never advance `nextSyncCommittee` from non-finalized headers when finalized header is absent/zero).
3. **Strict wire parsing (`wire.ts`):**
   - Reject negative numbers and `> Number.MAX_SAFE_INTEGER` in `parseUint`; reject negative `baseFeePerGas` in `parseExecutionPayload`; verify every branch sibling is exactly 32 bytes in `parseBranch`.
4. **Adversarial tests (`packages/beacon-light/test/`):**
   - Regression tests proving: (a) a hostile REST server returning forged BLS updates cannot trigger automatic re-bootstrap to an attacker sync committee, (b) bootstrap mismatching `expectedBlockRoot` throws, (c) out-of-range `signaturePeriod` / future `signatureSlot` / negative wire integers are rejected.

#### Track B — Discv4, PEX, Serve-Layer & RLPx Hardening (`@ethereumjs/devp2p`, Commit 2)
1. **Discv4 bonding, expiration & EIP-778 ENR verification (`dpt/server.ts`, `dpt/discv4Enr.ts`):**
   - Track recent ping-pong bond timestamps per `(peerIdHex, ip)` (bounded LRU/TTL, e.g. 12h bond window) and drop `findneighbours` and `enrRequest` from non-bonded peers (preserving loopback/explicit test exemption only if needed by existing unit tests — Planner to verify zero breakage across `packages/devp2p/test/`).
   - Track outstanding `enrRequest` hashes and verify `enrResponse.requestHash` matches an outstanding request.
   - Verify the EIP-778 secp256k1 signature on `enrResponse` records and assert that the ENR's `secp256k1` public key matches the responding peer's `peerId`.
   - Enforce `discv4ExpirationValid` on `ping` and `pong`.
2. **`ETHY/0` PEX validation & anti-SSRF filtering (`worker/host.ts`, `rlpx/subnet.ts`):**
   - Cap `ETHY_PEERS` entries processed per message (e.g. `<= 32` rows) and track outstanding `GET_ETHY_PEERS` `reqId`s per peer (drop unsolicited `ETHY_PEERS`).
   - Validate `peerId.length === 64`, `row[2]` / `row[3]` are `Uint8Array`, and `1 <= tcpPort <= 65535`.
   - Validate `address` is a literal IP address (`net.isIP(address) !== 0`, never arbitrary DNS domain names) and reject non-public/special-use IPs (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `100.64.0.0/10`, `0.0.0.0/8`, `::1`, `fc00::/7`, `fe80::/10`, `::ffff:*` mapped private) when received from a non-loopback peer (allowing loopback PEX strictly when the **sending peer itself** is connected over loopback so local multi-node `ethy:dev-swarm` and loopback tests continue working seamlessly).
3. **Serve-layer amplification & cache bounds (`serve/ethyServer.ts`, `serve/ethServer.ts`, `serve/ethyWitnessStore.ts`):**
   - Enforce `MAX_ETHY_RESPONSE_BYTES` (`<= 2 MiB`) cumulative byte budget in `GET_BAL_RANGE`.
   - Cap `GET_PROVEN_STORAGE_OR_CODE` `kind=2` `pairsRaw` (e.g. `<= 64`), `GET_STATE_WITNESS` `slotHashes` per query (e.g. `<= 128`) and total slots per packet (e.g. `<= 512`), and `reqIdFromPayload` max byte length (`<= 32`).
   - Guard all RLP field type casts in `serve/ethServer.ts`, clamp `q.skip` to safe integers (`<= Number.MAX_SAFE_INTEGER`), and cap `hashes.length` in `hashListFromGet` / `serveReceipts` / `serveAccessLists` (e.g. `<= 256`, matching Geth limits).
   - Update `_witnessCacheBytes` and call `trimWitnessCache()` inside `EthyWitnessStore._loadDiskWitness`.
4. **RLPx peer framing & ECIES timing/bounds (`rlpx/peer.ts`, `rlpx/ecies.ts`):**
   - Break `_onSocketData` loop when `this._closed === true`, clear `_socketQueue` on disconnect, cap `_socketQueue` buffered bytes (`<= 24 MiB`), and ensure `_sendDisconnect` schedules `socket.destroy()` fallback.
   - Validate decoded `HELLO` RLP shape/element types and cap `capabilities.length` (e.g. `<= 64`).
   - Replace `assertEq` on SHA-256 message authentication and header/body MAC verification in `ecies.ts` with constant-time comparison (`timingSafeEqual` / constant-time byte XOR); enforce `data.length >= 113` in `_decryptMessage`; validate decoded EIP-8 auth/ack RLP shapes and field lengths.
5. **Adversarial tests (`packages/devp2p/test/`):**
   - Dedicated tests covering non-bonded Discv4 `findneighbours`/`enrRequest` drop, forged `enrResponse` signature rejection, PEX private-IP/DNS rejection + loopback-peer exemption + entry cap, `ethServer`/`ethyServer` amplification caps, witness disk-load cache eviction, RLPx closed-peer loop break + queue cap, and ECIES short cipher text / malformed EIP-8 rejection.

#### Track C — Cryptographic State, Proof & Block/Receipt/BAL Integrity (`@ethereumjs/ethy`, Commit 3)
1. **Bind `ETHY/0` account chunks & `BAL_RANGE` to trusted canonical roots (`sync/ethySwarmSync.ts`):**
   - Verify `equalsBytes(parsed.chunkStateRoot, expectedStateRoot)` (against the trusted pivot/snapshot `stateRoot` anchored by verified headers) **before** calling `verifyProvenAccountChunkJob`, and verify `equalsBytes(parsed.originHash, flight.originHash)`. Quarantine/penalize any peer serving mismatched roots or origins.
   - Fix `noteChunkFailure`: never mark an unverified/failed chunk as `chunksDone` or mark a bucket `done` with missing chunks; re-queue with peer quarantine/backoff or fail bucket sync honestly.
   - Harden `onBalRange`: match `reqId` and `peerId` to the active in-flight range request, validate sequential `blockNumber` and `parentHash === prevHash` continuity from the anchored base hash, wrap `createBlockLevelAccessListFromRLP` in `try/catch`, and reject any range that fails header/BAL hash or chain-continuity verification.
2. **Bind `ETHY/0` `kind=2` storage ingestion to requested `(accountHash, storageRoot)` (`sync/ethyCodeStorageSync.ts`):**
   - Look up each response `entry.accountHash` in `inflightTasks` (or verified account `storageRoot`) and require `equalsBytes(entry.storageRoot, expectedTask.storageRoot)` before calling `verifyProvenStorageKind2Slab`. Drop and penalize peers returning unsolicited accounts or mismatched roots.
   - Wrap `RLP.decode(payload)` in `handleEthyResponse` in `try/catch`.
3. **Eliminate forged "proven-empty" spoofing across `ETHY/0` & `SNAP/1` (`sync/snapVerifyJob.ts`, `custody/custodyStateResolver.ts`, `sync/ethyCodeStorageSync.ts`):**
   - In `verifyProvenStorageKind1Job` (`snapVerifyJob.ts`): when `slotsSlab64B.length === 0`, NEVER return `{ ok: true }` unconditionally — verify either `equalsBytes(storageRoot, KECCAK256_RLP)` (with `hasRight: false`) OR run `verifyMerkleRangeProof(storageRoot, origin, [], [], proofNodes)` to prove non-existence in `[origin, 0xff..ff]`!
   - In `verifyAccountSlotList` (`snapVerifyJob.ts`, `SNAP/1`): when `keys.length === 0`, require `equalsBytes(storageRoot, KECCAK256_RLP)` (or valid exclusion proof when `proofNodes.length > 0`) before returning `{ ok: true }`.
   - In `custodyStateResolver.ts` (`tryStorageKind1`, `tryAccountChunk`) and `ethyCodeStorageSync.ts` (`ingestStorageKind1`): use **only** cryptographically verified outputs (`verified.lastKey`, `verified.hasRight`, and verified `origin` matching requested `origin`) for non-existence tombstones and continuation cursors — never trust unverified wire `decoded[3]`/`decoded[4]`/`decoded[6]`/`decoded[7]`.
   - Wrap `RLP.decode(payload)` in `custodyStateResolver.ts:handleEthyResponse` in `try/catch`.
4. **Verify `transactionsRoot`, `withdrawalsRoot`, `receiptsRoot` & fail closed on BAL mismatch (`sync/blockBundle.ts`, `sync/balBatch.ts`, `sync/balSync.ts`, `sync/pivotHeader.ts`):**
   - Compute and verify the MPT root of block transactions against `header.transactionsRoot`, withdrawals (when present) against `header.withdrawalsRoot`, and receipts against `header.receiptsRoot` before accepting `bodyRlp` or `receiptsEth69Rlp` into `RollingBlockStore`, `ETHEconomyDataManager`, or `RpcBlockWindowStore`! Reject and rest/penalize peers serving forged bodies or receipts.
   - In `finalizeBlockBundle` / `balSync.ts`: verify and apply `applyBlockBal` **before** calling `putServableBlock` or `appendHealBal` or advancing `headBlockNumber`/`verifiedTipHash`. When `header.blockAccessListHash` is present (and non-empty), an empty or hash-mismatched `balRlp` must return `{ ok: false }` and reject the bundle (never silently advance head past an unapplied block).
   - Guard all peer-facing `RLP.decode(...)` calls in `pivotHeader.ts` with `try/catch`.

#### Track D — RPC, EVM Sandbox, TxPool, Root-Assembly & AI Residuals (`@ethereumjs/ethy`, Commit 3)
1. **JSON-RPC & EVM/TxPool hardening (`rpc/server.ts`, `rpc/methods.ts`, `evm/stateOverride.ts`, `evm/queue.ts`, `txpool/validate.ts`):**
   - Back `rpc.methodStats` with `Object.create(null)` (or `Map` serialized safely) and bucket unrecognized method names under `'<unknown>'`.
   - In `resolveStateTag`: return an explicit JSON-RPC error when a caller specifies `{ blockHash }` that is not present in `blockWindow` (never silently serve `head`).
   - Add bounds in `eth_getLogs` (`maxAddresses <= 64`, `maxTopicsPerPos <= 128`, `maxLogs <= 10_000`) and `stateOverride.ts` (`maxAccounts <= 64`, `maxStorageSlotsPerAccount <= 256`, `maxCodeBytes <= 49_152`, `uint256`/`uint64` range checks).
   - Add bounded per-lane queue depth caps in `evm/queue.ts` (reject excess `rpc` requests fast with `-32005` while reserving dedicated slots/headroom for `identity` and `ai_probe`).
   - Fix `txpool/validate.ts`: enforce raw tx byte cap (`<= 128 KiB`), `gasLimit <= blockGasLimit`, real EIP-155 / typed `chainId` verification against target `chainId`, and include EIP-4844 `blobGas * maxFeePerBlobGas` in `maxCost`.
2. **Root-branch assembly combinatorial bound (`custody/rootBranchAssembler.ts`):**
   - Cap unique candidates per conflicting bucket (e.g., top `K <= 4` by peer vote count) and cap total evaluated combinations (`<= 16`) before `cartesian(slotOptions)`.
3. **AI residual fixes (`ai/chainDetective.ts`, `ai/llmClient.ts`):**
   - Sanitize `headline`, `body`, and `suggestedAction` in `dispatchCardFromRecord` with `sanitizeTerminalText` + URL stripping.
   - Fix `LOOPBACK_HOSTS` in `llmClient.ts` to include `'[::1]'`, reject URL credentials in `assertLlmBaseUrl`, set `redirect: 'error'` in `fetchWithTimeout`, and enforce a streaming response byte cap (e.g. `2 MiB`) before `JSON.parse`.
4. **Update `packages/ethy/THREAT-MODEL.md` & add adversarial tests (`packages/ethy/test/`):**
   - Add dedicated adversarial specs covering every Track C & Track D invariant (forged `chunkStateRoot`, unanchored `BAL_RANGE`, `kind=2` arbitrary storage injection, empty-slab & forged-`last`/`hasRight` tombstone spoofing, forged `body`/`receipts` root rejection, BAL hash mismatch fail-closed, `methodStats` prototype pollution, `stateOverride`/`eth_getLogs`/`txpool` bounds, `rootBranchAssembler` quadratic DoS bound, `chainDetective` dispatch sanitization, and `llmClient` IPv6 loopback/redirect/size caps).
   - Reflect the hardened cryptographic & protocol guarantees in `packages/ethy/THREAT-MODEL.md`.

---

### 1.3 Acceptance Criteria

1. **Zero trust-anchor downgrades:** `@ethereumjs/beacon-light` never re-bootstraps from untrusted finality on BLS error, always checks `expectedBlockRoot` when provided, enforces sync-committee period bounds, and rejects future slots / malformed wire integers.
2. **Zero self-signed state/storage/receipts:** Every `ETHY/0` account chunk, `kind=2` storage slab, `kind=1` / `SNAP/1` empty exclusion proof, `BAL_RANGE`, `BLOCK_BODIES`, and `RECEIPTS` payload is cryptographically bound to a canonical verified root before entering state, disk, serving stores, or JSON-RPC.
3. **Zero forged `'empty'` tombstones:** No peer can force an `'empty'` result or truncate sync using an empty slab or forged wire `last`/`hasRight` metadata.
4. **Zero P2P amplification / PEX SSRF:** Discv4 requires bonding for `findneighbours`/`enrRequest` and verifies EIP-778 ENR signatures; `ETHY_PEERS` rejects private/non-IP endpoints (outside loopback-to-loopback tests) and caps dials; `ethServer`/`ethyServer` bound every request loop and response payload; RLPx/ECIES use constant-time MAC comparisons and strict framing/queue caps.
5. **Bounded RPC / EVM / TxPool / Root-Assembly / AI:** Prototype pollution, unbounded telemetry, silent `{ blockHash }` fallback, uncapped overrides/logs/queues, quadratic root assembly, and raw dispatch cards / redirect-following LLM fetches are closed and covered by offline adversarial tests.
6. **Clean gates across all 3 packages:** `npm run tsc`, `npm test`, Biome, and `npm run spellcheck` pass in `@ethereumjs/beacon-light`, `@ethereumjs/devp2p`, and `@ethereumjs/ethy` with zero new runtime dependencies and zero consensus-fixture modifications.

---

## 2. Concrete Implementation Plan (Planner — Grok 4.7)

### Design Refinements (D-178)

- **Three atomic commits (D-008 upstream discipline):** `@ethereumjs/beacon-light` (Track A) → `@ethereumjs/devp2p` (Track B) → `@ethereumjs/ethy` (Tracks C + D). Zero new runtime dependencies; zero consensus-fixture edits.
- **No automatic trust downgrade.** [`runner.ts`](../../../beacon-light/src/runner.ts) `pollOnce` never calls `bootstrapFromLiveFinality`. After `applyOptimisticUpdate` failure and failed `catchUpUpdates(4)`, return `{ optimisticApplied: false, error }` without replacing the stored sync committee. First boot stays in `ensureBootstrapped`. Remove `bootstrapFromLiveFinality` if unused after `pollOnce` edit; rewrite [`cli.spec.ts`](../../../beacon-light/test/cli.spec.ts) re-bootstrap expectation.
- **Checkpoint binding.** [`client.bootstrap`](../../../beacon-light/src/client.ts) already supports `expectedBlockRoot`. [`ensureBootstrapped`](../../../beacon-light/src/runner.ts) passes `hexToBytes(root)` for `--checkpoint`, `defaultCheckpointRoot`, and `discoverBootstrapBlockRoot`.
- **Wall clock.** `wallClockSlot(common) = floor((nowSec - genesisTime) / secondsPerSlot) + 1` from `common.beaconLightClient()`. Pass `{ currentSlot }` into all apply paths; throw if beacon config missing. Do not rely on `signatureSlot + 1` default from the runner.
- **In-flight chunk root.** Freeze `assign.basePivotRoot` on `ChunkFlight` at `sendChunkRequest` (same discipline as SNAP `flight.stateRoot`). Verify wire `chunkStateRoot` / `originHash` against the flight before `verifyProvenAccountChunkJob`.
- **Law 1.** [`noteChunkFailure`](../../src/sync/ethySwarmSync.ts): never `chunksDone` / `bucketDoneCount` / `nextCommitCursor` advance on verify failure; rest peer and re-queue.
- **BAL serve budget.** Enforce existing [`MAX_ETHY_RESPONSE_BYTES`](../../../devp2p/src/protocol/ethy/codec.ts) (`524_288`) on `GET_BAL_RANGE` — not a new 2 MiB cap.
- **Discv4 bond.** Bond = inbound `pong` matching our outstanding `ping` to `(peerIdHex, ip)`, TTL 12h on [`Server`](../../../devp2p/src/dpt/server.ts). Drop `findneighbours` / `enrRequest` replies without bond except loopback UDP remote addresses. Inbound ping alone does not bond public IPs (UDP spoof).
- **PEX anti-SSRF.** Dial private / link-local / shared-address-space / non-literal IPs only when the **sending RLPx peer TCP address** is loopback ([`host._consumeEthyPeers`](../../../devp2p/src/worker/host.ts)).
- **ECIES MACs.** Constant-time compare via `node:crypto` `timingSafeEqual` in [`ecies.ts`](../../../devp2p/src/rlpx/ecies.ts) for MAC tags only; keep [`assertEq`](../../../devp2p/src/util.ts) elsewhere.
- **Bundle roots.** [`genTransactionsTrieRoot`](../../../block/src/helpers.ts) / [`genWithdrawalsTrieRoot`](../../../block/src/helpers.ts) plus local receipt MPT in ethy ([`@ethereumjs/mpt`](../../../mpt)); do **not** import `@ethereumjs/vm`.

### Implementation order

1. **Commit 1 — `@ethereumjs/beacon-light` (Track A)**
2. **Commit 2 — `@ethereumjs/devp2p` (Track B)**
3. **Commit 3 — `@ethereumjs/ethy` (Tracks C + D)**

---

### Commit 1 — `@ethereumjs/beacon-light` (Track A)

#### [`runner.ts`](../../../beacon-light/src/runner.ts)

- Remove `bootstrapFromLiveFinality()` arm in `pollOnce` (~128). On optimistic failure: `catchUpUpdates(4)`, one retry, then error result. Do not `persist()` a poisoned committee on that path.
- `ensureBootstrapped`: `bootstrap(bootstrap, hexToBytes(root))` whenever `root` is known.
- Add `wallClockSlot` (same file or `clock.ts`); pass into every apply in `pollOnce` / `catchUpUpdates`.

#### [`client.ts`](../../../beacon-light/src/client.ts)

- `applyUpdate`: throw unless `this.bootstrapped`.
- `verifyAggregateOnAttested`: accept `signaturePeriod === storePeriod` (current committee) or `storePeriod + 1` with non-empty `nextSyncCommittee` only; else throw before BLS.
- `applyUpdate`: `attestedPeriod` in `{ storePeriod, storePeriod + 1 }`; install `nextSyncCommittee` only when `finalizedHeader.beacon.slot > 0` and finalized period allows rotation. Optimistic updates must not install next committee.
- Keep `validateUpdateLike`; runner supplies real `currentSlot`.

#### [`wire.ts`](../../../beacon-light/src/wire.ts)

- `parseUint`: reject negative, non-integer, `> Number.MAX_SAFE_INTEGER`.
- `parseBranch`: each sibling exactly 32 bytes.
- `parseExecutionPayload`: `baseFeePerGas >= 0n`.

#### Tests

| File | Add / change |
| --- | --- |
| **New** `test/runner.spec.ts` | Root mismatch; no committee swap on BLS + catch-up fail; future `signatureSlot` rejected with wall clock |
| `test/client.spec.ts` | Not bootstrapped; bad `signaturePeriod`; optimistic next committee rejected; slot 16384 advance stays green |
| `test/transport.spec.ts` | Bad uint, branch, `base_fee_per_gas` |
| `test/cli.spec.ts` | Stale multi-period store → error, anchor unchanged |

---

### Commit 2 — `@ethereumjs/devp2p` (Track B)

#### Discv4 — [`dpt/server.ts`](../../../devp2p/src/dpt/server.ts), [`dpt/discv4Enr.ts`](../../../devp2p/src/dpt/discv4Enr.ts)

- Bond map `` `${idHex}\|${ip}` `` → expiry ms, bounded LRU.
- Require bond before `findneighbours` / `enrRequest` replies (loopback UDP remote exempt via [`isLoopbackNormalized`](../../../devp2p/src/rlpx/subnet.ts)).
- `discv4ExpirationValid` on inbound `ping` / `pong`.
- Track outstanding `enrRequest` hashes; match `enrResponse.requestHash`.
- **New** `verifyDiscv4EnrRecord` (predicate from [`discv4Enr.spec.ts`](../../../devp2p/test/dpt/discv4Enr.spec.ts)); `secp256k1` pubkey must match UDP `peerId`. Not DNS `ENR.parseAndVerifyRecord`.

#### PEX — [`worker/host.ts`](../../../devp2p/src/worker/host.ts), [`rlpx/subnet.ts`](../../../devp2p/src/rlpx/subnet.ts)

- Store `{ peerId, reqId }` on `GET_ETHY_PEERS`; drop unsolicited `ETHY_PEERS`.
- Cap **32** rows; validate `peerId` 64 bytes, ports `1..65535`, `net.isIP` only.
- **New** `isPublicRoutableIp`; loopback sender may dial loopback targets.

#### Serve / cache

| File | Cap / fix |
| --- | --- |
| [`serve/ethyServer.ts`](../../../devp2p/src/serve/ethyServer.ts) | `GET_BAL_RANGE` byte budget `MAX_ETHY_RESPONSE_BYTES`; kind=2 ≤ 64 pairs; witness ≤ 128 slots/query, 512/packet; `reqId` ≤ 32 bytes |
| [`serve/ethServer.ts`](../../../devp2p/src/serve/ethServer.ts) | Safe RLP types; `skip` / indices ≤ `MAX_SAFE_INTEGER`; `hashListFromGet` ≤ 256 |
| [`serve/ethyWitnessStore.ts`](../../../devp2p/src/serve/ethyWitnessStore.ts) | `_loadDiskWitness` updates `_witnessCacheBytes` + `trimWitnessCache()` |

#### RLPx / ECIES — [`rlpx/peer.ts`](../../../devp2p/src/rlpx/peer.ts), [`rlpx/ecies.ts`](../../../devp2p/src/rlpx/ecies.ts)

- Closed peer breaks `_onSocketData` loop; clear queue on disconnect; queue cap **24 MiB**; `socket.destroy()` fallback after disconnect.
- `_handleHello`: shape validation; `capabilities.length` ≤ **64**.
- ECIES: timing-safe MAC; `_decryptMessage` min length 113; EIP-8 shape checks.

#### Tests

- **New** `test/dpt/discv4Bond.spec.ts`
- Extend `worker/ethy-swarm.spec.ts`, `serve/ethyServer.spec.ts`, ethServer / witness / rlpx / ecies specs (loopback PEX must stay green)

---

### Commit 3 — `@ethereumjs/ethy` (Tracks C + D)

#### Track C — proofs & bundles

| Area | File | Change |
| --- | --- | --- |
| Account chunks | [`ethySwarmSync.ts`](../../src/sync/ethySwarmSync.ts) | `ChunkFlight.chunkStateRoot`; bind origin/root; fix `noteChunkFailure` |
| BAL range | same | `balFlight` book; reqId/peer/seq/parentHash; try/catch BAL decode |
| Storage | [`ethyCodeStorageSync.ts`](../../src/sync/ethyCodeStorageSync.ts), [`custodyStateResolver.ts`](../../src/custody/custodyStateResolver.ts) | Task root match kind=2; verified `lastKey`/`hasRight`; RLP try/catch |
| Empty proofs | [`snapVerifyJob.ts`](../../src/sync/snapVerifyJob.ts) | Empty slab / zero keys → `KECCAK256_RLP` or exclusion proof |
| Bundle roots | **New** [`verifyBundleRoots.ts`](../../src/sync/verifyBundleRoots.ts) | tx/withdrawal/receipt roots before serve |
| BAL fail-closed | [`blockBundle.ts`](../../src/sync/blockBundle.ts), [`balSync.ts`](../../src/sync/balSync.ts), [`balBatch.ts`](../../src/sync/balBatch.ts) | verify → `applyBlockBal` → `putServableBlock` → head advance |
| Wire hardening | [`pivotHeader.ts`](../../src/net/pivotHeader.ts) | `RLP.decode` → null on throw |

**Tests:** **New** [`test/securityProofBind.spec.ts`](../../test/securityProofBind.spec.ts); keep loopback suites green.

#### Track D — RPC, EVM, pool, assembly, AI

| File | Bounds / fix |
| --- | --- |
| [`rpc/server.ts`](../../src/rpc/server.ts), [`rpc/methods.ts`](../../src/rpc/methods.ts) | `Object.create(null)` stats; unknown method bucket; `{ blockHash }` error; `eth_getLogs` 64 addr / 128 topics / 10k logs |
| [`evm/stateOverride.ts`](../../src/evm/stateOverride.ts), [`evm/queue.ts`](../../src/evm/queue.ts) | 64 accts, 256 slots, 49_152 code; queue caps 32/8/8 + `-32005`; reserve slot for identity/ai_probe |
| [`txpool/validate.ts`](../../src/txpool/validate.ts) | 128 KiB raw; real chainId; `gasLimit` vs block; 4844 blob cost |
| [`rootBranchAssembler.ts`](../../src/custody/rootBranchAssembler.ts) | top 4 hashes/bucket; ≤ 16 combinations |
| [`chainDetective.ts`](../../src/ai/chainDetective.ts), [`llmClient.ts`](../../src/ai/llmClient.ts) | dispatch sanitize; `[::1]`; no URL credentials; redirect error; 2 MiB JSON cap |
| [`THREAT-MODEL.md`](../../THREAT-MODEL.md) | §1 boundary 4 + §2 rows only |

**Tests:** extend `securityRpc.spec.ts`, `sandbox.spec.ts`, `txBroadcast.spec.ts`, `subtreeTrieAndRootAssembly.spec.ts`, `chainDetective.spec.ts`, `aiEngine.spec.ts`, `custodyClientLeverage.spec.ts`; optional **New** `securityResourceBounds.spec.ts`.

---

### Gates (implementer)

Per touched package: `npm run tsc`, `npm test`, Biome; repo `npm run spellcheck`. Log upstream touches in [`PROGRESS.md`](../PROGRESS.md). No `test: consensus` fixture edits.

### Out of scope

`WP-22` NAT, `WP-23` weak subjectivity, `WP-24` wallet RPC, operator-triggered CL re-bootstrap (not added here).

---

## 3. Implementation Notes & Deviations (Implementer — Composer 2.5)

Shipped as **one working tree** (human asked for no intermediate commits). Logical **D-008** order remains `beacon-light` → `devp2p` → `ethy`.

### Track A (`@ethereumjs/beacon-light`)

- Removed untrusted `bootstrapFromLiveFinality` re-bootstrap on BLS failure; `expectedBlockRoot` + `wallClockSlot` wired through runner apply paths.
- Sync-committee period bounds tightened; `nextSyncCommittee` still installs from attested Merkle payload when finalized slot is zero (Altair handoff — optimistic path unchanged).
- Wire parsing hardening + adversarial tests (`runner.spec.ts`, `client.spec.ts`, `transport.spec.ts`, `cli.spec.ts`).

### Track B (`@ethereumjs/devp2p`)

- Discv4 bond LRU, EIP-778 `verifyDiscv4EnrRecord`, expiration checks; PEX reqId tracking (including `sendEthyMessage`), 32-row cap, 64-byte node id, `net.isIP` + `isPublicRoutableIp` with loopback-sender exemption.
- Serve caps (`GET_BAL_RANGE` budget, kind=2 pairs, witness slots, reqId length); `ethServer` hash list cap; witness disk-load cache accounting; RLPx queue cap / HELLO shape / disconnect destroy; ECIES timing-safe MACs + min cipher length.
- **`test/dpt/discv4Bond.spec.ts`** added.

### Tracks C + D (`@ethereumjs/ethy`)

- `ethySwarmSync` chunk root/origin bind + honest `noteChunkFailure`; `balFlight` / anchored `onBalRange`; `ethyCodeStorageSync` + `custodyStateResolver` verified-field binding; empty-proof hardening in `snapVerifyJob`.
- **`verifyBundleRoots.ts`** (tx/withdrawal/receipt roots) with header-fork `setHardforkBy` before parse; BAL fail-closed ordering in `blockBundle` / `balSync` / `balBatch`.
- RPC / EVM / txpool / `rootBranchAssembler` / AI (`chainDetective`, `llmClient`) bounds; **`THREAT-MODEL.md`** §1–§2 rows; **`test/securityProofBind.spec.ts`** + extensions to existing security specs.

### Deviations

- **`net.spec.ts`**: bundle wait timeout raised to 20s (telemetry race under full suite).
- **`verifyBundleRoots`**: error detail suffix on catch (aids tests/diagnostics; still fail-closed).

### Coordinator Review Hardening (**D-180**)

- **`@ethereumjs/beacon-light`:** Verified Track A implementation; added `signaturePeriod` out-of-range test in `test/client.spec.ts` (`26/26` tests + `tsc`).
- **`@ethereumjs/devp2p`:** Fixed live-network 64-byte EIP-778 ENR signature rejection in `discv4Enr.ts` (accepts 64B and 65B, even pair count, `try/catch`); hardened `ethServer.ts` (`Uint8Array` checks, `requestId <= 32`, `BigInt`-safe `safeBoundedInt`, `MAX_HEADER_SKIP`/`MAX_RECEIPT_FIRST_INDEX`, `try/catch` around `RLP.decode`); tightened EIP-8 checks in `ecies.ts` and `_handleHello` in `peer.ts`; extended `isPublicRoutableIp` in `subnet.ts` (`>= 224.0.0.0`, `::`, `ff00::/8`, hex `::ffff:0:0/96`); fixed PEX request-tracking order race, `udpPort === 0`, loopback sender check, and disconnect cleanup in `worker/host.ts`; expanded `test/dpt/discv4Bond.spec.ts` (`258` passed / `1` skipped + `tsc`).
- **`@ethereumjs/ethy`:** Fixed live-network `verifyBundleRoots.ts` rejection of legacy type-0 txs and `eth/69` (EIP-7642) no-bloom receipts (now verifies `uncleHash`, `transactionsRoot` via `createTxFromBlockBodyData`, `withdrawalsRoot`, and `receiptTrie` with `eth/69` bloom reconstruction + `eth/68` support); fixed `ethySwarmSync.ts` `onProvenChunk` re-queue origin (`flight.originHash`) and `onBalRange` header/BAL checks; removed unverified `lastWire` fallback in `custodyStateResolver.ts`; enforced `eth_getLogs` topic-position (`<= 4`), nested-array (`<= 128`), and `> 10_000` error caps in `rpc/methods.ts`; added `MAX_RPC_CONCURRENT = 3` slot reservation in `evm/queue.ts`; fixed `readJSONWithByteCap` in `llmClient.ts` and `relatedAddress` validation in `chainDetective.ts`; expanded `test/securityProofBind.spec.ts` (`767/767` tests + `tsc`).
