import { RLP } from '@ethereumjs/rlp'
import {
  balAllTransactionTypes,
  balAllTransactionTypesHash,
  balAllTransactionTypesJSON,
  balAllTransactionTypesRLP,
  balEmptyBlockNoCoinbase,
  balEmptyBlockNoCoinbaseHash,
  balEmptyBlockNoCoinbaseJSON,
  balEmptyBlockNoCoinbaseRLP,
  balSimple,
  balSimpleHash,
  balSimpleJSON,
  balSimpleRLP,
} from '@ethereumjs/testdata'
import { assert, describe, it } from 'vitest'

import {
  type BALJSONBlockAccessList,
  BlockLevelAccessList,
  createBlockLevelAccessList,
  createBlockLevelAccessListFromJSON,
  createBlockLevelAccessListFromRLP,
} from '../../src/bal/index.ts'
import { bytesToHex, hexToBytes } from '../../src/bytes.ts'
import { KECCAK256_RLP_ARRAY_S, SYSTEM_ADDRESS } from '../../src/constants.ts'

import type { PrefixedHexString } from '../../src/types.ts'

describe('[Util]: basic initialization', () => {
  it('creates an empty access list', () => {
    const bal = createBlockLevelAccessList()
    assert.isNotNull(bal)
  })

  it('replaces prior storage writes at the same blockAccessIndex', () => {
    const bal = createBlockLevelAccessList()
    const address = '0x0000000000000000000000000000000000000001' as const
    bal.blockAccessIndex = 1
    bal.addAddress(address)
    const key = hexToBytes('0x00')
    bal.addStorageWrite(address, key, hexToBytes('0x01'), 1)
    bal.addStorageWrite(address, key, hexToBytes('0x02'), 1)
    const slotChanges = bal.raw()[0][1][0][1]
    assert.equal(slotChanges.length, 1)
    assert.deepEqual(slotChanges[0][1], hexToBytes('0x02'))
  })

  it('revert restores an outer write without also listing the slot as a read', () => {
    const bal = createBlockLevelAccessList()
    const address = '0x0000000000000000000000000000000000000001' as const
    const key = hexToBytes('0x01')
    const zero = hexToBytes('0x00')
    bal.blockAccessIndex = 1
    // Outer frame: 0 -> 1
    bal.addStorageWrite(address, key, hexToBytes('0x01'), 1, zero)
    bal.checkpoint()
    // Inner frame restores the original value (no-op write, recorded as a read), then reverts
    bal.addStorageWrite(address, key, zero, 1, zero)
    bal.revert()
    const [entry] = bal.toJSON()
    assert.deepEqual(entry.storageReads, [])
    assert.deepEqual(entry.storageChanges, [
      { slot: '0x01', slotChanges: [{ blockAccessIndex: '0x01', postValue: '0x01' }] },
    ])
  })

  it('creates an access list from Accesses data', () => {
    const bal = new BlockLevelAccessList(balSimple)
    assert.isNotNull(bal)
    assert.deepEqual(bal.accesses, balSimple)

    // Verify some specific data was loaded correctly
    const address1 = '0x00000961ef480eb55e80d19ad83579a64c007002'
    assert.equal(bal.accesses[address1].storageReads.size, 4)
    assert.isTrue(bal.accesses[address1].storageReads.has('0x00'))

    const addressWithBalanceChanges = '0x2adc25665018aa1fe0e6bc666dac8fc2697ff9ba'
    assert.equal(bal.accesses[addressWithBalanceChanges].balanceChanges.size, 2)
    assert.deepEqual(bal.accesses[addressWithBalanceChanges].balanceChanges.get(1), '0xf618')

    assert.deepEqual(bytesToHex(bal.hash()), balSimpleHash)
  })

  it('get() returns the per-account access entry', () => {
    const bal = new BlockLevelAccessList(balSimple)
    const address = '0x2adc25665018aa1fe0e6bc666dac8fc2697ff9ba'
    const entry = bal.get(address)
    assert.isDefined(entry)
    assert.equal(entry!.balanceChanges.size, 2)
    assert.deepEqual(entry!.balanceChanges.get(1), '0xf618')
    assert.strictEqual(bal.get(address.toUpperCase() as PrefixedHexString), entry)
    assert.isUndefined(bal.get('0x0000000000000000000000000000000000000000'))
  })

  it('hashes and RLP should match', () => {
    let bal = new BlockLevelAccessList()
    assert.deepEqual(bytesToHex(bal.hash()), KECCAK256_RLP_ARRAY_S)

    bal = new BlockLevelAccessList(balSimple)
    assert.deepEqual(bytesToHex(bal.serialize()), balSimpleRLP)
    assert.deepEqual(bytesToHex(bal.hash()), balSimpleHash)

    bal = new BlockLevelAccessList(balEmptyBlockNoCoinbase)
    assert.deepEqual(bytesToHex(bal.serialize()), balEmptyBlockNoCoinbaseRLP)
    assert.deepEqual(bytesToHex(bal.hash()), balEmptyBlockNoCoinbaseHash)

    bal = new BlockLevelAccessList(balAllTransactionTypes)
    assert.deepEqual(bytesToHex(bal.serialize()), balAllTransactionTypesRLP)
    assert.deepEqual(bytesToHex(bal.hash()), balAllTransactionTypesHash)
  })
})

describe('[Util/BAL]: JSON', () => {
  it('converts to JSON', () => {
    const bal = createBlockLevelAccessListFromJSON(
      balAllTransactionTypesJSON as BALJSONBlockAccessList,
    )
    assert.isNotNull(bal)
  })

  it('maps JSON fields to internal types', () => {
    const bal = createBlockLevelAccessListFromJSON(
      balAllTransactionTypesJSON as BALJSONBlockAccessList,
    )
    const addressWithReads = balAllTransactionTypesJSON[0].address as PrefixedHexString
    for (const read of balAllTransactionTypesJSON[0].storageReads) {
      assert.isTrue(bal.accesses[addressWithReads].storageReads.has(read as PrefixedHexString))
    }

    const addressWithStorageWrite = balAllTransactionTypesJSON[2].address as PrefixedHexString
    for (const write of balAllTransactionTypesJSON[2].storageChanges) {
      const storageWrite =
        bal.accesses[addressWithStorageWrite].storageChanges[write.slot as PrefixedHexString][0]
      assert.deepEqual(storageWrite[0], parseInt(write.slotChanges[0].blockAccessIndex, 16))
      assert.equal(bytesToHex(storageWrite[1]), write.slotChanges[0].postValue)
    }

    const addressWithCodeChange = balAllTransactionTypesJSON[3].address as PrefixedHexString
    for (const codeChange of balAllTransactionTypesJSON[3].codeChanges) {
      const codeChangeData = bal.accesses[addressWithCodeChange].codeChanges[0]
      assert.deepEqual(codeChangeData[0], parseInt(codeChange.blockAccessIndex, 16))
      assert.equal(codeChangeData[1].length > 0, true)
      assert.equal(bytesToHex(codeChangeData[1]), codeChange.newCode)
    }
  })

  it('Creating from JSON should do the full round trip', () => {
    let bal = createBlockLevelAccessListFromJSON(
      balEmptyBlockNoCoinbaseJSON as BALJSONBlockAccessList,
    )
    assert.isNotNull(bal)
    assert.deepEqual(bal.accesses, balEmptyBlockNoCoinbase)
    assert.deepEqual(bytesToHex(bal.serialize()), balEmptyBlockNoCoinbaseRLP)
    assert.deepEqual(bytesToHex(bal.hash()), balEmptyBlockNoCoinbaseHash)

    bal = createBlockLevelAccessListFromJSON(balSimpleJSON as BALJSONBlockAccessList)
    assert.isNotNull(bal)
    assert.deepEqual(bal.accesses, balSimple)
    assert.deepEqual(bytesToHex(bal.serialize()), balSimpleRLP)
    assert.deepEqual(bytesToHex(bal.hash()), balSimpleHash)

    bal = createBlockLevelAccessListFromJSON(balAllTransactionTypesJSON as BALJSONBlockAccessList)
    assert.isNotNull(bal)
    assert.deepEqual(bal.accesses, balAllTransactionTypes)
    assert.deepEqual(bytesToHex(bal.serialize()), balAllTransactionTypesRLP)
    assert.deepEqual(bytesToHex(bal.hash()), balAllTransactionTypesHash)
  })

  it('serializes quantity-like storage slots and values from JSON canonically', () => {
    const bal = createBlockLevelAccessListFromJSON([
      {
        address: '0x0000000000000000000000000000000000000001',
        nonceChanges: [],
        balanceChanges: [],
        codeChanges: [],
        storageChanges: [
          {
            slot: '0x0001',
            slotChanges: [
              {
                blockAccessIndex: '0x0',
                postValue: '0x0',
              },
              {
                blockAccessIndex: '0x1',
                postValue: '0x0002',
              },
            ],
          },
        ],
        storageReads: ['0x0', '0x0003'],
      },
    ] satisfies BALJSONBlockAccessList)

    const expected = RLP.encode([
      [
        hexToBytes('0x0000000000000000000000000000000000000001'),
        [
          [
            hexToBytes('0x01'),
            [
              [0, new Uint8Array([])],
              [1, hexToBytes('0x02')],
            ],
          ],
        ],
        [new Uint8Array([]), hexToBytes('0x03')],
        [],
        [],
        [],
      ],
    ])

    assert.deepEqual(bytesToHex(bal.serialize()), bytesToHex(expected))
  })

  it('sorts mixed-length storage keys by numeric value in raw()', () => {
    const address = '0x00000000000000000000000000000000000000aa' as const
    const bal = createBlockLevelAccessList()
    bal.blockAccessIndex = 0
    bal.addAddress(address)
    // Insert in reverse numeric order; raw() must emit 0x02 before 0x0100.
    bal.addStorageWrite(address, hexToBytes('0x0100'), hexToBytes('0x99'), 0)
    bal.addStorageWrite(address, hexToBytes('0x02'), hexToBytes('0x42'), 0)

    const changeSlots = bal
      .raw()[0][1]
      .map(([slot]) => (typeof slot === 'string' ? slot : bytesToHex(slot)))
    assert.deepEqual(changeSlots, ['0x02', '0x0100'])
  })

  it('sorts mixed-length storage read keys by numeric value in raw()', () => {
    const address = '0x00000000000000000000000000000000000000bb' as const
    const bal = createBlockLevelAccessList()
    bal.addAddress(address)
    bal.addStorageRead(address, hexToBytes('0x0100'))
    bal.addStorageRead(address, hexToBytes('0x02'))

    const readSlots = bal
      .raw()[0][2]
      .map((slot) => (typeof slot === 'string' ? slot : bytesToHex(slot)))
    assert.deepEqual(readSlots, ['0x02', '0x0100'])
  })

  it('includes an accessed system address with empty change lists when serializing', () => {
    const bal = createBlockLevelAccessListFromJSON([
      {
        address: SYSTEM_ADDRESS,
        nonceChanges: [],
        balanceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ] satisfies BALJSONBlockAccessList)

    assert.deepEqual(bal.raw(), [[SYSTEM_ADDRESS, [], [], [], [], []]])
    assert.deepEqual(bal.toJSON(), [
      {
        address: SYSTEM_ADDRESS,
        nonceChanges: [],
        balanceChanges: [],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
  })

  it('preserves a touched system address entry when serializing', () => {
    const bal = createBlockLevelAccessListFromJSON([
      {
        address: SYSTEM_ADDRESS,
        nonceChanges: [],
        balanceChanges: [
          {
            blockAccessIndex: '0x1',
            postBalance: '0x01',
          },
        ],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ] satisfies BALJSONBlockAccessList)

    assert.deepEqual(bal.raw(), [[SYSTEM_ADDRESS, [], [], [[1, '0x01']], [], []]])
    assert.deepEqual(bal.toJSON(), [
      {
        address: SYSTEM_ADDRESS,
        nonceChanges: [],
        balanceChanges: [
          {
            blockAccessIndex: '0x01',
            postBalance: '0x01',
          },
        ],
        codeChanges: [],
        storageChanges: [],
        storageReads: [],
      },
    ])
  })

  it('toJSON() should produce correct JSON from Accesses data', () => {
    // balSimpleJSON and balAllTransactionTypesJSON use even-padded hex,
    // so toJSON() output should match the JSON test data directly.
    let bal = new BlockLevelAccessList(balSimple)
    assert.deepEqual(bal.toJSON(), balSimpleJSON as BALJSONBlockAccessList)

    bal = new BlockLevelAccessList(balAllTransactionTypes)
    assert.deepEqual(bal.toJSON(), balAllTransactionTypesJSON as BALJSONBlockAccessList)
  })

  it('toJSON() roundtrip: JSON -> internal -> toJSON()', () => {
    // For already-normalized JSON (even-padded hex), toJSON() output matches input.
    let bal = createBlockLevelAccessListFromJSON(balSimpleJSON as BALJSONBlockAccessList)
    assert.deepEqual(bal.toJSON(), balSimpleJSON as BALJSONBlockAccessList)

    bal = createBlockLevelAccessListFromJSON(balAllTransactionTypesJSON as BALJSONBlockAccessList)
    assert.deepEqual(bal.toJSON(), balAllTransactionTypesJSON as BALJSONBlockAccessList)

    // balEmptyBlockNoCoinbaseJSON uses un-normalized hex (e.g. "0x0" vs "0x00"),
    // so direct JSON comparison won't match. Verify semantic roundtrip instead:
    // JSON -> internal -> toJSON() -> internal -> RLP/hash must still match.
    bal = createBlockLevelAccessListFromJSON(balEmptyBlockNoCoinbaseJSON as BALJSONBlockAccessList)
    const roundtripJSON = bal.toJSON()
    const bal2 = createBlockLevelAccessListFromJSON(roundtripJSON)
    assert.deepEqual(bal2.accesses, balEmptyBlockNoCoinbase)
    assert.deepEqual(bytesToHex(bal2.serialize()), balEmptyBlockNoCoinbaseRLP)
    assert.deepEqual(bytesToHex(bal2.hash()), balEmptyBlockNoCoinbaseHash)
  })
})

describe('[Util/BAL]: RLP', () => {
  it('serialize() should produce correct RLP output', () => {
    let bal = new BlockLevelAccessList(balSimple)
    assert.deepEqual(bytesToHex(bal.serialize()), balSimpleRLP)

    bal = new BlockLevelAccessList(balEmptyBlockNoCoinbase)
    assert.deepEqual(bytesToHex(bal.serialize()), balEmptyBlockNoCoinbaseRLP)

    bal = new BlockLevelAccessList(balAllTransactionTypes)
    assert.deepEqual(bytesToHex(bal.serialize()), balAllTransactionTypesRLP)
  })

  it('serialize() roundtrip: RLP -> internal -> serialize()', () => {
    let bal = createBlockLevelAccessListFromRLP(hexToBytes(balSimpleRLP))
    assert.deepEqual(bytesToHex(bal.serialize()), balSimpleRLP)
    assert.deepEqual(bytesToHex(bal.hash()), balSimpleHash)

    bal = createBlockLevelAccessListFromRLP(hexToBytes(balEmptyBlockNoCoinbaseRLP))
    assert.deepEqual(bytesToHex(bal.serialize()), balEmptyBlockNoCoinbaseRLP)
    assert.deepEqual(bytesToHex(bal.hash()), balEmptyBlockNoCoinbaseHash)

    bal = createBlockLevelAccessListFromRLP(hexToBytes(balAllTransactionTypesRLP))
    assert.deepEqual(bytesToHex(bal.serialize()), balAllTransactionTypesRLP)
    assert.deepEqual(bytesToHex(bal.hash()), balAllTransactionTypesHash)
  })
})
