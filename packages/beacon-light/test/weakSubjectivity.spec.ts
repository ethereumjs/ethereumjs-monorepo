import { Common, Hoodi } from '@ethereumjs/common'
import { assert, describe, it } from 'vitest'

import {
  DEFAULT_WEAK_SUBJECTIVITY_PERIOD_EPOCHS,
  checkWeakSubjectivity,
} from '../src/weakSubjectivity.ts'

describe('[BeaconLight]: weak subjectivity', () => {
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
})
