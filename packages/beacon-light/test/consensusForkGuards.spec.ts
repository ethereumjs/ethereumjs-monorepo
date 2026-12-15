import { Common, Hoodi, Sepolia } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import { createBeaconLightClient } from '../src/client.ts'
import {
  EXECUTION_PAYLOAD_GINDEX,
  KNOWN_CL_PROOF_LAYOUTS,
  UnsupportedConsensusForkError,
  assertKnownConsensusForkVersion,
  proofLayoutAtEpoch,
} from '../src/proofLayout.ts'
import { LightClientRunner } from '../src/runner.ts'
import { BeaconLightTransport } from '../src/transport.ts'
import { parseLightClientBootstrapJson, parseLightClientUpdatesJson } from '../src/wire.ts'

import { buildBootstrap } from './fixtures/syntheticCommittee.ts'

describe('[BeaconLight]: consensus fork guards', () => {
  it('proofLayoutAtEpoch selects Electra vs Amsterdam indices on Sepolia', () => {
    const common = new Common({ chain: Sepolia })
    const forks = common.beaconLightClient()!.forks
    const electra = forks.find((f) => f.name === 'electra')!
    const amsterdam = forks.find((f) => f.name === 'amsterdam')!

    const electraLayout = proofLayoutAtEpoch(common, electra.epoch)
    assert.equal(electraLayout.executionPayloadGindex, EXECUTION_PAYLOAD_GINDEX)

    const amsterdamLayout = proofLayoutAtEpoch(common, amsterdam.epoch)
    assert.notEqual(amsterdamLayout.executionPayloadGindex, EXECUTION_PAYLOAD_GINDEX)
  })

  it('proofLayoutAtEpoch rejects unknown future CL fork in chain config', () => {
    const baseBlc = Sepolia.beaconLightClient!
    const futureChain = {
      ...Sepolia,
      beaconLightClient: {
        ...baseBlc,
        forks: [
          ...baseBlc.forks,
          { name: 'bogota', epoch: 999_999, version: '0x99000000' as const },
        ],
      },
    }
    const common = new Common({ chain: futureChain })
    assert.throws(() => proofLayoutAtEpoch(common, 1_000_000), UnsupportedConsensusForkError)
  })

  it('assertKnownConsensusForkVersion rejects bogota', () => {
    assert.throws(() => assertKnownConsensusForkVersion('bogota'), UnsupportedConsensusForkError)
    assert.doesNotThrow(() => assertKnownConsensusForkVersion('capella'))
  })

  it('parse envelopes and array updates reject unknown bogota version', () => {
    assert.throws(
      () => parseLightClientBootstrapJson({ version: 'bogota', data: {} }),
      UnsupportedConsensusForkError,
    )
    assert.throws(
      () => parseLightClientUpdatesJson([{ version: 'bogota', data: {} }]),
      UnsupportedConsensusForkError,
    )
  })

  it('transport and runner propagate UnsupportedConsensusForkError from Eth-Consensus-Version header', async () => {
    const common = new Common({ chain: Hoodi })
    const fetchImpl = async () =>
      new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Eth-Consensus-Version': 'bogota',
        },
      })
    const transport = new BeaconLightTransport({
      common,
      endpoints: ['https://cl-a.example', 'https://cl-b.example'],
      fetchImpl,
    })

    let caughtTransport: unknown
    try {
      await transport.discoverBootstrapWithQuorum()
    } catch (e) {
      caughtTransport = e
    }
    assert.instanceOf(caughtTransport, UnsupportedConsensusForkError)

    const client = createBeaconLightClient({ common })
    client.bootstrap(buildBootstrap(100_000, Hoodi))
    const runner = new LightClientRunner({
      common,
      client,
      transport,
      nowSlot: () => 100_032,
    })
    let caughtPoll: unknown
    try {
      await runner.pollOnce()
    } catch (e) {
      caughtPoll = e
    }
    assert.instanceOf(caughtPoll, UnsupportedConsensusForkError)
  })

  it('KNOWN_CL_PROOF_LAYOUTS covers expected fork names', () => {
    assert.isDefined(KNOWN_CL_PROOF_LAYOUTS.amsterdam)
    assert.isDefined(KNOWN_CL_PROOF_LAYOUTS.electra)
  })
})
