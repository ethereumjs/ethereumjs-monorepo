/**
 * Beacon light client public API in three layers:
 *
 * 1. **Pure verifier** — {@link BeaconLightClient} / {@link createBeaconLightClient}: offline
 *    bootstrap, sync-committee signature checks, and Merkle proof validation (no HTTP).
 * 2. **Live runner** — {@link LightClientRunner} with {@link BeaconLightTransport} (REST) and
 *    optional {@link BeaconLightStore} persistence plus {@link checkWeakSubjectivity}.
 * 3. **Wire and config** — JSON parsers (`parseLightClient*Json`), {@link @ethereumjs/common!Common}
 *    `beaconLightClient()` chain metadata, and proof-layout helpers.
 *
 * Security: sync-committee updates only chain back to a **trusted checkpoint** you supply at
 * bootstrap (weak subjectivity). Stale checkpoints throw {@link WeakSubjectivityExpiredError}.
 *
 * Runtime: {@link BeaconLightClient}, wire parsers, and {@link BeaconLightTransport} are
 * browser-safe (no static `node:*` imports). {@link BeaconLightStore} and
 * {@link defaultLightClientPath} resolve `node:fs` via `process.getBuiltinModule` and require
 * Node.js **≥ 22.3**.
 */
export {
  BeaconLightClient,
  createBeaconLightClient,
  emptyLightClientHeader,
  emptySyncCommittee,
  stateRootForMerkleLeaf,
} from './client.ts'
export type { ApplyContext, BeaconLightClientOpts } from './client.ts'
export type { BeaconLightClientSnapshot } from './stateSnapshot.ts'
export { parseClientSnapshot, serializeClientSnapshot } from './stateSnapshot.ts'
export { LightClientRunner } from './runner.ts'
export type {
  BootstrapProvenance,
  LightClientPollResult,
  LightClientRunnerOpts,
} from './runner.ts'
export { BeaconLightStore, defaultLightClientPath } from './store.ts'
export {
  BeaconLightTransport,
  BootstrapQuorumError,
  MAX_BEACON_RESPONSE_BYTES,
  validateBeaconEndpoint,
} from './transport.ts'
export type {
  BeaconLightTransportOpts,
  BootstrapQuorumResult,
  FetchImpl,
} from './transport.ts'
export {
  parseLightClientBootstrapJson,
  parseLightClientFinalityUpdateJson,
  parseLightClientHeaderJson,
  parseLightClientOptimisticUpdateJson,
  parseLightClientUpdateJson,
  parseLightClientUpdatesJson,
} from './wire.ts'
export { verifySyncCommitteeSignature, ETH_BLS_DST } from './bls.ts'
export type { VerifySyncCommitteeSignatureOpts, VerifySyncCommitteeSignatureResult } from './bls.ts'
export { computeSigningRoot, computeSyncCommitteeDomain, DOMAIN_SYNC_COMMITTEE } from './domain.ts'
export {
  gindexToMerklePosition,
  isValidMerkleBranch,
  isValidNormalizedMerkleBranch,
  merkleRootFromZeroBranch,
  normalizeMerkleBranch,
  ZERO_HASHES,
} from './merkle.ts'
export {
  AMSTERDAM_EXECUTION_BLOCK_HASH_GINDEX,
  EXECUTION_PAYLOAD_GINDEX,
  KNOWN_CL_PROOF_LAYOUTS,
  UnsupportedConsensusForkError,
  amsterdamActivationEpoch,
  assertKnownConsensusForkVersion,
  capellaActivationEpoch,
  epochAtSlot,
  proofLayoutAtEpoch,
  proofLayoutForForkName,
} from './proofLayout.ts'
export type { ProofLayout } from './proofLayout.ts'
export {
  DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS,
  WeakSubjectivityExpiredError,
  checkWeakSubjectivity,
} from './weakSubjectivity.ts'
export type { WeakSubjectivityStatus } from './weakSubjectivity.ts'
export {
  hashTreeRootBeaconBlockHeader,
  hashTreeRootExecutionPayloadHeader,
  hashTreeRootSyncCommittee,
} from './ssz.ts'
export type { Sha256Fn } from './ssz.ts'
export type {
  ApplyUpdateResult,
  BeaconBlockHeader,
  ExecutionPayloadHeaderSummary,
  LightClientBootstrap,
  LightClientFinalityUpdate,
  LightClientHeader,
  LightClientOptimisticUpdate,
  LightClientUpdate,
  SyncAggregate,
  SyncCommittee,
  VerifiedExecutionHead,
} from './types.ts'
