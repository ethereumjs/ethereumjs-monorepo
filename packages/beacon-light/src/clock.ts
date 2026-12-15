import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import type { Common } from '@ethereumjs/common'

/** Wall-clock beacon slot with a small future skew allowance for `currentSlot` checks. */
export function wallClockSlot(common: Common, skewSlots = 1): number {
  const cfg = common.beaconLightClient()
  if (cfg === undefined) {
    throw EthereumJSErrorWithoutCode('beacon light client config missing')
  }
  const nowSec = Math.floor(Date.now() / 1000)
  const slot = Math.floor((nowSec - cfg.genesisTime) / cfg.secondsPerSlot)
  return slot + skewSlots
}
