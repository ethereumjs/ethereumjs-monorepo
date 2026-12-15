import { RLP } from '@ethereumjs/rlp'
import { KECCAK256_RLP, compareBytes, createAccount } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { MerklePatriciaTrie } from '../src/mpt.ts'
import { verifyMultiProof } from '../src/proof/multi.ts'
import { createMerkleProof } from '../src/proof/proof.ts'

describe('[MPT/MultiProof]: verifyMultiProof', () => {
  it('verifies account and nested storage inclusion and exclusion in one shared proof', async () => {
    const storageTrie = new MerklePatriciaTrie({ useKeyHashing: false })
    const slotKeyA = keccak_256(Uint8Array.from([1]))
    const slotKeyB = keccak_256(Uint8Array.from([2]))
    const slotValA = Uint8Array.from([0x2a])
    await storageTrie.put(slotKeyA, RLP.encode(slotValA))

    const accKeyA = keccak_256(Uint8Array.from([0xaa]))
    const accKeyAbsent = keccak_256(Uint8Array.from([0xbb]))
    const accA = createAccount({
      nonce: 3n,
      balance: 1_000n,
      storageRoot: storageTrie.root(),
    })
    const accARlp = accA.serialize()

    const stateTrie = new MerklePatriciaTrie({ useKeyHashing: false })
    await stateTrie.put(accKeyA, accARlp)

    const proofNodes = [
      ...(await createMerkleProof(stateTrie, accKeyA)),
      ...(await createMerkleProof(stateTrie, accKeyAbsent)),
      ...(await createMerkleProof(storageTrie, slotKeyA)),
      ...(await createMerkleProof(storageTrie, slotKeyB)),
    ]

    const accounts = [
      { accountHash: accKeyA, accountRlpOrEmpty: accARlp },
      { accountHash: accKeyAbsent, accountRlpOrEmpty: new Uint8Array(0) },
    ].sort((a, b) => compareBytes(a.accountHash, b.accountHash))

    const slots = [
      { accountHash: accKeyA, slotHash: slotKeyA, slotValOrEmpty: slotValA },
      { accountHash: accKeyA, slotHash: slotKeyB, slotValOrEmpty: new Uint8Array(0) },
    ].sort((a, b) => compareBytes(a.slotHash, b.slotHash))

    const ok = await verifyMultiProof(stateTrie.root(), accounts, slots, proofNodes)
    assert.deepEqual(ok, { ok: true })

    // Missing parent account for slot row fails cleanly
    const orphanSlot = await verifyMultiProof(
      stateTrie.root(),
      [{ accountHash: accKeyAbsent, accountRlpOrEmpty: new Uint8Array(0) }],
      [{ accountHash: accKeyAbsent, slotHash: slotKeyA, slotValOrEmpty: new Uint8Array(0) }],
      proofNodes,
    )
    assert.equal(orphanSlot.ok, false)
    if (!orphanSlot.ok) assert.equal(orphanSlot.code, 'missing_parent_account')

    // Forged slot value fails cleanly
    const forgedSlot = await verifyMultiProof(
      stateTrie.root(),
      accounts,
      [{ accountHash: accKeyA, slotHash: slotKeyA, slotValOrEmpty: Uint8Array.from([0x99]) }],
      proofNodes,
    )
    assert.equal(forgedSlot.ok, false)
    if (!forgedSlot.ok) assert.equal(forgedSlot.code, 'invalid_storage_proof')

    // Non-canonical leading-zero slot value fails cleanly
    const nonCanonical = await verifyMultiProof(
      stateTrie.root(),
      accounts,
      [{ accountHash: accKeyA, slotHash: slotKeyA, slotValOrEmpty: Uint8Array.from([0x00, 0x2a]) }],
      proofNodes,
    )
    assert.equal(nonCanonical.ok, false)
    if (!nonCanonical.ok) assert.equal(nonCanonical.code, 'invalid_storage_proof')
  })

  it('enforces proof caps, anchor length, key length, and key sort order', async () => {
    const k1 = new Uint8Array(32).fill(0x01)
    const k2 = new Uint8Array(32).fill(0x02)

    const badAnchor = await verifyMultiProof(new Uint8Array(31), [], [], [])
    assert.equal(badAnchor.ok, false)
    if (!badAnchor.ok) assert.equal(badAnchor.code, 'invalid_anchor')

    const capNodes = await verifyMultiProof(KECCAK256_RLP, [], [], [Uint8Array.from([1, 2])], {
      maxProofNodes: 0,
    })
    assert.equal(capNodes.ok, false)
    if (!capNodes.ok) assert.equal(capNodes.code, 'proof_cap_exceeded')

    const capBytes = await verifyMultiProof(KECCAK256_RLP, [], [], [Uint8Array.from([1, 2, 3])], {
      maxProofBytes: 2,
    })
    assert.equal(capBytes.ok, false)
    if (!capBytes.ok) assert.equal(capBytes.code, 'proof_cap_exceeded')

    const unsorted = await verifyMultiProof(
      KECCAK256_RLP,
      [
        { accountHash: k2, accountRlpOrEmpty: new Uint8Array(0) },
        { accountHash: k1, accountRlpOrEmpty: new Uint8Array(0) },
      ],
      [],
      [],
    )
    assert.equal(unsorted.ok, false)
    if (!unsorted.ok) assert.equal(unsorted.code, 'unsorted_keys')

    const shortKey = await verifyMultiProof(
      KECCAK256_RLP,
      [
        { accountHash: new Uint8Array(20), accountRlpOrEmpty: new Uint8Array(0) },
        { accountHash: k1, accountRlpOrEmpty: new Uint8Array(0) },
      ],
      [],
      [],
    )
    assert.equal(shortKey.ok, false)
    if (!shortKey.ok) assert.equal(shortKey.code, 'invalid_account_proof')

    // Empty trie exclusion proof succeeds with zero proof nodes
    const emptyExclusion = await verifyMultiProof(
      KECCAK256_RLP,
      [{ accountHash: k1, accountRlpOrEmpty: new Uint8Array(0) }],
      [],
      [],
    )
    assert.deepEqual(emptyExclusion, { ok: true })
  })
})
