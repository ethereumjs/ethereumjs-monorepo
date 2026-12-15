import { Common, Hoodi } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import { createBeaconLightClient } from '../src/client.ts'
import { LightClientRunner } from '../src/runner.ts'

import {
  buildBootstrap,
  buildTestSyncCommittee,
  signAttestedHeader,
} from './fixtures/syntheticCommittee.ts'

import type { BeaconLightTransport } from '../src/transport.ts'

describe('[BeaconLight]: LightClientRunner security', () => {
  it('ensureBootstrapped rejects bootstrap when checkpoint root does not match header', async () => {
    const common = new Common({ chain: Hoodi })
    const client = createBeaconLightClient({ common })
    const transport = {
      discoverBootstrapBlockRoot: async () => '0x' + 'aa'.repeat(32),
      fetchBootstrap: async () => buildBootstrap(12_000),
    } as unknown as BeaconLightTransport

    const runner = new LightClientRunner({ common, client, transport })
    let threw = false
    try {
      await runner.ensureBootstrapped('0x' + 'bb'.repeat(32))
    } catch {
      threw = true
    }
    assert.equal(threw, true)
    assert.equal(client.isBootstrapped(), false)
  })

  it('pollOnce rejects optimistic updates with signatureSlot far in the future', async () => {
    const common = new Common({ chain: Hoodi })
    const client = createBeaconLightClient({ common })
    client.bootstrap(buildBootstrap(12_000))

    const { secretKeys } = buildTestSyncCommittee()
    const attested = buildBootstrap(12_032).header
    const farFutureSigSlot = 99_000_000
    const aggregate = signAttestedHeader(
      attested,
      farFutureSigSlot,
      Array.from({ length: 342 }, (_, i) => i),
      secretKeys,
    )

    const transport = {
      fetchOptimisticUpdate: async () => ({
        attestedHeader: attested,
        syncAggregate: aggregate,
        signatureSlot: farFutureSigSlot,
      }),
      fetchUpdates: async () => [],
      fetchFinalityUpdate: async () => {
        throw new Error('skip')
      },
    } as unknown as BeaconLightTransport

    const runner = new LightClientRunner({ common, client, transport })
    const res = await runner.pollOnce()
    assert.equal(res.optimisticApplied, false)
    assert.isDefined(res.error)
  })
})
