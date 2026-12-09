import { MerkleStateManager } from '@ethereumjs/statemanager'
import { createAddressFromString, hexToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { applyStateOverride } from '../../src/index.ts'

const addressHex = '0x0000000000000000000000000000000000000011'
const slot = `0x${'22'.repeat(32)}` as `0x${string}`
const value = `0x${'33'.repeat(32)}` as `0x${string}`

describe('[VM/stateOverride]: applyStateOverride', () => {
  it('applies account, code, and replacement storage fields', async () => {
    const stateManager = new MerkleStateManager()
    const result = await applyStateOverride(stateManager, {
      [addressHex]: {
        balance: '0x2a',
        nonce: '0x3',
        code: '0x6000',
        state: { [slot]: value },
      },
    })
    assert.deepEqual(result, { ok: true })

    const address = createAddressFromString(addressHex)
    assert.equal((await stateManager.getAccount(address))?.balance, 42n)
    assert.equal((await stateManager.getAccount(address))?.nonce, 3n)
    assert.deepEqual(await stateManager.getCode(address), hexToBytes('0x6000'))
    assert.deepEqual(await stateManager.getStorage(address, hexToBytes(slot)), hexToBytes(value))
  })

  it('rejects invalid input without partially changing state', async () => {
    const stateManager = new MerkleStateManager()
    const result = await applyStateOverride(stateManager, {
      [addressHex]: { balance: '0x2a' },
      '0x1234': { balance: '0x1' },
    })
    assert.isFalse(result.ok)
    assert.isUndefined(await stateManager.getAccount(createAddressFromString(addressHex)))

    const conflicting = await applyStateOverride(stateManager, {
      [addressHex]: { state: {}, stateDiff: {} },
    })
    assert.deepEqual(conflicting, {
      ok: false,
      reason: 'state and stateDiff are mutually exclusive per account',
    })
  })
})
