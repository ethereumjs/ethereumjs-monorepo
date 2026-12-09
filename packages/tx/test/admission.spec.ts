import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { hexToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createFeeMarket1559Tx } from '../src/1559/constructors.ts'
import { validateTxAdmission } from '../src/admission.ts'
import { getEffectiveChainId } from '../src/chainId.ts'

const pk = hexToBytes('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80')

describe('[Tx/Admission]: validateTxAdmission', () => {
  it('rejects gas limit above block gas limit', () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.London })
    const tx = createFeeMarket1559Tx(
      {
        chainId: 1n,
        gasLimit: 50_000_000n,
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
      },
      { common },
    ).sign(pk)
    const res = validateTxAdmission(tx, {
      chainId: 1n,
      blockGasLimit: 30_000_000n,
      nonce: 0n,
      balance: 10n ** 20n,
    })
    assert.isFalse(res.ok)
    if (res.ok) return
    assert.match(res.reason, /block gas limit/)
  })
})

describe('[Tx/ChainId]: getEffectiveChainId', () => {
  it('reads typed tx chainId', () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.London })
    const tx = createFeeMarket1559Tx({ chainId: 1n, gasLimit: 21_000n }, { common })
    assert.equal(getEffectiveChainId(tx), 1n)
  })
})
