import { Common } from '@ethereumjs/common'
import { equalsBytes, hashBlockAccessListRLP } from '@ethereumjs/util'
import { createVM } from '@ethereumjs/vm'
import { assert, describe, it } from 'vitest'

import { ethyKeccak256, initEthyKeccak } from '../src/crypto/keccak.ts'
import { blockFromHeaderRlp } from '../src/dev/blockWireEncoding.ts'
import { createDevBlockProducer } from '../src/dev/devBlockProducer.ts'
import { createDevSealingStateManager } from '../src/dev/devVmState.ts'
import { resolveDevNetwork } from '../src/net/networkConfig.ts'
import { extractBlockAccessListHashFromHeaderRlp } from '../src/sync/balSync.ts'

import type { EthyTxPool } from '../src/txpool/pool.ts'

describe('[Ethy/WP-23a]: dev block producer', () => {
  it('seals an empty block with matching blockAccessListHash', async () => {
    await initEthyKeccak()
    const resolved = await resolveDevNetwork()
    const common = new Common({
      chain: resolved.chain,
      hardfork: resolved.hardfork,
      customCrypto: { keccak256: ethyKeccak256 },
    })
    const alloc = resolved.genesisAlloc
    assert.ok(alloc !== undefined)
    const vmSm = await createDevSealingStateManager(common, alloc)
    const vm = await createVM({
      common,
      stateManager: vmSm,
      preinstallSystemContracts: true,
    })
    let parentRlp = resolved.genesisHeaderRlp
    const committed: Uint8Array[] = []
    const pool: EthyTxPool = {
      takePendingRaw: () => [],
      submitRawTransactionHex: async () => ({ result: '0x00' }),
      flushToPeers: () => {},
      getPendingTx: () => undefined,
      pendingTransactionCount: (_s, head) => head,
      onBlockIncluded: () => {},
      runMaintenance: () => {},
      stop: () => {},
      pendingCount: () => 0,
    }
    const producer = createDevBlockProducer({
      vm,
      pool,
      blockTimeSec: 0,
      getParentBlock: async () => blockFromHeaderRlp(parentRlp, common),
      commitBlock: async (sealed) => {
        committed.push(sealed.headerRlp)
        parentRlp = sealed.headerRlp
        const balHash = extractBlockAccessListHashFromHeaderRlp(
          sealed.headerRlp,
          resolved.chain,
          resolved.hardfork,
        )
        assert.ok(balHash !== null)
        assert.ok(equalsBytes(hashBlockAccessListRLP(sealed.balRlp, ethyKeccak256), balHash))
      },
    })
    await producer.sealOnce()
    assert.strictEqual(committed.length, 1)
  })
})
