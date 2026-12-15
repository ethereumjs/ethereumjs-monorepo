import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Common, Hoodi } from '@ethereumjs/common'
import { bytesToHex } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createBeaconLightClient } from '../src/client.ts'
import { LightClientRunner } from '../src/runner.ts'
import { hashTreeRootBeaconBlockHeader } from '../src/ssz.ts'
import { BeaconLightStore } from '../src/store.ts'
import { BeaconLightTransport, BootstrapQuorumError } from '../src/transport.ts'
import {
  DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS,
  WeakSubjectivityExpiredError,
  checkWeakSubjectivity,
} from '../src/weakSubjectivity.ts'

import { buildBootstrap, sha256 } from './fixtures/syntheticCommittee.ts'

import type { LightClientBootstrap } from '../src/types.ts'

function serializeHeader(h: LightClientBootstrap['header']) {
  const ex = h.execution!
  return {
    beacon: {
      slot: String(h.beacon.slot),
      proposer_index: String(h.beacon.proposerIndex),
      parent_root: bytesToHex(h.beacon.parentRoot),
      state_root: bytesToHex(h.beacon.stateRoot),
      body_root: bytesToHex(h.beacon.bodyRoot),
    },
    execution: {
      parent_hash: bytesToHex(ex.parentHash),
      fee_recipient: bytesToHex(ex.feeRecipient),
      state_root: bytesToHex(ex.stateRoot),
      receipts_root: bytesToHex(ex.receiptsRoot),
      logs_bloom: bytesToHex(ex.logsBloom),
      prev_randao: bytesToHex(ex.prevRandao),
      block_number: String(ex.blockNumber),
      gas_limit: String(ex.gasLimit),
      gas_used: String(ex.gasUsed),
      timestamp: String(ex.timestamp),
      extra_data: bytesToHex(ex.extraData),
      base_fee_per_gas: ex.baseFeePerGas.toString(),
      block_hash: bytesToHex(ex.blockHash),
      transactions_root: bytesToHex(ex.transactionsRoot),
      withdrawals_root: bytesToHex(ex.withdrawalsRoot),
      blob_gas_used: String(ex.blobGasUsed ?? 0),
      excess_blob_gas: String(ex.excessBlobGas ?? 0),
    },
    execution_branch: (h.executionBranch ?? []).map((b) => bytesToHex(b)),
  }
}

function finalityJson(b: LightClientBootstrap) {
  return {
    version: 'electra',
    data: {
      attested_header: serializeHeader(b.header),
      finalized_header: serializeHeader(b.header),
      finality_branch: [],
      sync_aggregate: {
        sync_committee_bits: `0x${'00'.repeat(64)}`,
        sync_committee_signature: `0x${'00'.repeat(96)}`,
      },
      signature_slot: String(b.header.beacon.slot + 1),
    },
  }
}

function bootstrapJson(b: LightClientBootstrap) {
  return {
    version: 'electra',
    data: {
      header: serializeHeader(b.header),
      current_sync_committee: {
        pubkeys: b.currentSyncCommittee.publicKeys.map((pk) => bytesToHex(pk)),
        aggregate_pubkey: bytesToHex(b.currentSyncCommittee.aggregatePubkey),
      },
      current_sync_committee_branch: b.currentSyncCommitteeBranch.map((n) => bytesToHex(n)),
    },
  }
}

describe('[BeaconLight]: weak subjectivity & bootstrap quorum', () => {
  const common = new Common({ chain: Hoodi })
  const slotsPerEpoch = common.beaconLightClient()!.slotsPerEpoch

  it('classifies fresh, expiring_soon, and expired ages', () => {
    const finalized = 100_000
    const max = DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS

    const fresh = checkWeakSubjectivity({
      finalizedSlot: finalized,
      currentSlot: finalized + Math.floor(max * 0.74) * slotsPerEpoch,
      common,
    })
    assert.equal(fresh.status, 'fresh')

    const expiringEpochs = Math.ceil((max * 3) / 4)
    const expiring = checkWeakSubjectivity({
      finalizedSlot: finalized,
      currentSlot: finalized + expiringEpochs * slotsPerEpoch,
      common,
    })
    assert.equal(expiring.status, 'expiring_soon')

    const expired = checkWeakSubjectivity({
      finalizedSlot: finalized,
      currentSlot: finalized + max * slotsPerEpoch,
      common,
    })
    assert.equal(expired.status, 'expired')
  })

  it('treats currentSlot before finalized as fresh with zero age', () => {
    const check = checkWeakSubjectivity({
      finalizedSlot: 50_000,
      currentSlot: 40_000,
      common,
    })
    assert.equal(check.status, 'fresh')
    assert.equal(check.ageSlots, 0)
    assert.equal(check.ageEpochs, 0)
  })

  it('discoverBootstrapWithQuorum: 2/2 exact match succeeds and 1-of-2 fails closed', async () => {
    const boot = buildBootstrap(100_000, Hoodi)
    const expectedRoot = bytesToHex(hashTreeRootBeaconBlockHeader(boot.header.beacon, sha256))

    const okTransport = new BeaconLightTransport({
      common,
      endpoints: ['https://cl-a.example', 'https://cl-b.example'],
      fetchImpl: async () => new Response(JSON.stringify(finalityJson(boot)), { status: 200 }),
    })
    const res = await okTransport.discoverBootstrapWithQuorum()
    assert.equal(res.quorumMode, 'quorum')
    assert.equal(res.agreedEndpoints, 2)
    assert.equal(res.blockRoot, expectedRoot)

    const oneDownTransport = new BeaconLightTransport({
      common,
      endpoints: ['https://cl-a.example', 'https://cl-b.example'],
      fetchImpl: async (input) => {
        if (String(input).startsWith('https://cl-a.example')) {
          return new Response(JSON.stringify(finalityJson(boot)), { status: 200 })
        }
        return new Response('down', { status: 503 })
      },
    })
    let err: unknown
    try {
      await oneDownTransport.discoverBootstrapWithQuorum()
    } catch (e) {
      err = e
    }
    assert.instanceOf(err, BootstrapQuorumError)
  })

  it('discoverBootstrapWithQuorum: skew cross-check succeeds and same-slot conflict fails closed', async () => {
    const bootA = buildBootstrap(100_000, Hoodi)
    const bootB = buildBootstrap(100_032, Hoodi)
    const rootA = bytesToHex(hashTreeRootBeaconBlockHeader(bootA.header.beacon, sha256))

    const skewTransport = new BeaconLightTransport({
      common,
      endpoints: ['https://cl-a.example', 'https://cl-b.example'],
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.includes('/bootstrap/')) {
          return new Response(JSON.stringify(bootstrapJson(bootA)), { status: 200 })
        }
        if (url.startsWith('https://cl-a.example')) {
          return new Response(JSON.stringify(finalityJson(bootA)), { status: 200 })
        }
        return new Response(JSON.stringify(finalityJson(bootB)), { status: 200 })
      },
    })
    const skewRes = await skewTransport.discoverBootstrapWithQuorum()
    assert.equal(skewRes.quorumMode, 'quorum')
    assert.equal(skewRes.blockRoot, rootA)

    // Same-slot conflict: two endpoints agree, third returns a conflicting root at same slot → fail closed.
    const bootConflict = buildBootstrap(100_000, Hoodi)
    bootConflict.header.beacon.parentRoot = new Uint8Array(32).fill(0xab)
    const conflictTransport = new BeaconLightTransport({
      common,
      endpoints: ['https://cl-a.example', 'https://cl-b.example', 'https://cl-c.example'],
      fetchImpl: async (input) => {
        if (String(input).startsWith('https://cl-c.example')) {
          return new Response(JSON.stringify(finalityJson(bootConflict)), { status: 200 })
        }
        return new Response(JSON.stringify(finalityJson(bootA)), { status: 200 })
      },
    })
    let conflictErr: unknown
    try {
      await conflictTransport.discoverBootstrapWithQuorum()
    } catch (e) {
      conflictErr = e
    }
    assert.instanceOf(conflictErr, BootstrapQuorumError)
  })

  it('LightClientRunner: expired store throws in strict mode, refuses single-endpoint quorum recovery, recovers via 2-endpoint quorum', async (ctx) => {
    // File-backed BeaconLightStore + temp dir: Node.js only (node:os is an empty shim in browsers)
    if (typeof os.tmpdir !== 'function') return ctx.skip()
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-blc-ws-'))
    try {
      const storePath = path.join(tmp, 'light-client.json')
      const store = new BeaconLightStore(storePath)
      const oldBoot = buildBootstrap(100_000, Hoodi)
      const seedClient = createBeaconLightClient({ common })
      seedClient.bootstrap(oldBoot)
      store.save(seedClient.exportState())

      const liveSlot = 100_000 + (DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS + 50) * slotsPerEpoch
      const freshBoot = buildBootstrap(liveSlot - 32, Hoodi)

      // 1. Strict mode throws WeakSubjectivityExpiredError.
      const strictClient = createBeaconLightClient({ common })
      const strictRunner = new LightClientRunner({
        common,
        client: strictClient,
        transport: new BeaconLightTransport({
          common,
          endpoints: ['https://cl-a.example', 'https://cl-b.example'],
          fetchImpl: async (input) =>
            new Response(
              JSON.stringify(
                String(input).includes('/bootstrap/')
                  ? bootstrapJson(freshBoot)
                  : finalityJson(freshBoot),
              ),
              { status: 200 },
            ),
        }),
        store,
        weakSubjectivityRecovery: 'strict',
        nowSlot: () => liveSlot,
      })
      let strictErr: unknown
      try {
        await strictRunner.ensureBootstrapped()
      } catch (e) {
        strictErr = e
      }
      assert.instanceOf(strictErr, WeakSubjectivityExpiredError)
      assert.isFalse(strictClient.isBootstrapped())

      // 2. quorum_bootstrap with only 1 endpoint MUST refuse single-endpoint recovery!
      const oneEpClient = createBeaconLightClient({ common })
      const oneEpRunner = new LightClientRunner({
        common,
        client: oneEpClient,
        transport: new BeaconLightTransport({
          common,
          endpoints: ['https://cl-a.example'],
          fetchImpl: async (input) =>
            new Response(
              JSON.stringify(
                String(input).includes('/bootstrap/')
                  ? bootstrapJson(freshBoot)
                  : finalityJson(freshBoot),
              ),
              { status: 200 },
            ),
        }),
        store,
        weakSubjectivityRecovery: 'quorum_bootstrap',
        nowSlot: () => liveSlot,
      })
      let oneEpErr: unknown
      try {
        await oneEpRunner.ensureBootstrapped()
      } catch (e) {
        oneEpErr = e
      }
      assert.instanceOf(oneEpErr, WeakSubjectivityExpiredError)

      // 3. quorum_bootstrap with 2 agreeing endpoints re-bootstraps cleanly.
      const quorumClient = createBeaconLightClient({ common })
      const quorumRunner = new LightClientRunner({
        common,
        client: quorumClient,
        transport: new BeaconLightTransport({
          common,
          endpoints: ['https://cl-a.example', 'https://cl-b.example'],
          fetchImpl: async (input) =>
            new Response(
              JSON.stringify(
                String(input).includes('/bootstrap/')
                  ? bootstrapJson(freshBoot)
                  : finalityJson(freshBoot),
              ),
              { status: 200 },
            ),
        }),
        store,
        weakSubjectivityRecovery: 'quorum_bootstrap',
        nowSlot: () => liveSlot,
      })
      await quorumRunner.ensureBootstrapped()
      assert.isTrue(quorumClient.isBootstrapped())
      assert.equal(quorumRunner.bootstrapProvenance(), 'quorum')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
