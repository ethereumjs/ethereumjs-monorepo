import { Common, Sepolia } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import {
  EXECUTION_PAYLOAD_GINDEX,
  KNOWN_CL_PROOF_LAYOUTS,
  UnsupportedConsensusForkError,
  amsterdamActivationEpoch,
  assertKnownConsensusForkVersion,
  proofLayoutAtEpoch,
} from '../src/proofLayout.ts'
import { parseLightClientBootstrapJson } from '../src/wire.ts'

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

  it('assertKnownConsensusForkVersion rejects bogota', () => {
    assert.throws(() => assertKnownConsensusForkVersion('bogota'), UnsupportedConsensusForkError)
    assert.doesNotThrow(() => assertKnownConsensusForkVersion('capella'))
  })

  it('parse envelope rejects unknown bogota version', () => {
    const bad = { version: 'bogota', data: {} }
    assert.throws(() => parseLightClientBootstrapJson(bad), UnsupportedConsensusForkError)
  })

  it('KNOWN_CL_PROOF_LAYOUTS covers expected fork names', () => {
    assert.isDefined(KNOWN_CL_PROOF_LAYOUTS.amsterdam)
    assert.isDefined(KNOWN_CL_PROOF_LAYOUTS.electra)
    void amsterdamActivationEpoch
    void buildBootstrap
  })
})
