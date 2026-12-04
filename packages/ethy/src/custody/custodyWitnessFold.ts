import type { BALInput } from '@ethereumjs/util'
import { bytesToUnprefixedHex } from '@ethereumjs/util'

import { createBlockLevelAccessListFromRLP } from '@ethereumjs/util'
import { ethyKeccak256 } from '../crypto/keccak.ts'
import { readBalTailBundle } from '../persist/balTailArchive.ts'
import type { EthySpine } from '../spine/types.ts'
import type { WitnessFoldContext } from '../staty/witnessFold.ts'
import type { StatyWriteIndex } from '../staty/writeIndex.ts'
import { onboardingBalStartBlock } from '../sync/blockCalendar.ts'
import type { StateRootRing } from '../sync/stateRootRing.ts'

export type WitnessFoldSpineOpts = {
  stateRootRing?: StateRootRing
  pivotRootDir?: string
}

export function buildWitnessFoldContext(
  spine: EthySpine,
  writeIndex: StatyWriteIndex,
  extras: WitnessFoldSpineOpts = {},
): WitnessFoldContext {
  const latest = Number(spine.lastVerifiedBlockNumber ?? spine.pivotBlockNumber ?? 0n)
  const pivot = Number(spine.pivotBlockNumber ?? 0n)
  const windowBlocks = spine.balWindow.map((r) => Number(r.blockNumber))
  const windowEarliest =
    windowBlocks.length > 0
      ? Math.min(...windowBlocks)
      : Number(onboardingBalStartBlock(BigInt(latest)))
  const earliest = Math.min(pivot, windowEarliest)
  const balByBlock = new Map<number, BALInput>()
  for (const row of spine.balWindow) {
    if (row.balJson !== undefined) {
      balByBlock.set(Number(row.blockNumber), row.balJson)
    }
  }
  return {
    localBalEarliestBlock: earliest,
    latestVerifiedBlock: latest,
    stateRootAt: (block) => {
      const ringHit = extras.stateRootRing?.stateRootAt(block)
      if (ringHit !== undefined) return ringHit
      if (spine.pivotBlockNumber !== undefined && block === Number(spine.pivotBlockNumber)) {
        return spine.pivotStateRoot
      }
      if (
        spine.headBlockNumber !== undefined &&
        block === Number(spine.headBlockNumber) &&
        spine.headStateRoot !== undefined
      ) {
        return spine.headStateRoot
      }
      const hit = spine.balWindow.find((r) => r.blockNumber === BigInt(block))
      return hit?.stateRoot
    },
    readVerifiedBal: (block) => {
      const cached = balByBlock.get(block)
      if (cached !== undefined) return cached
      const pivotRoot = extras.pivotRootDir
      if (pivotRoot === undefined) return undefined
      const bundle = readBalTailBundle(pivotRoot, BigInt(block))
      if (bundle === undefined || bundle.balRlp.length === 0) return undefined
      return createBlockLevelAccessListFromRLP(bundle.balRlp).toJSON()
    },
    writeIndex,
    keccak256: ethyKeccak256,
  }
}

export function accountHashHex(accountHash: Uint8Array): string {
  return bytesToUnprefixedHex(accountHash)
}
