import {
  createMPTFromProof,
  createMerkleProof,
  updateMPTFromMerkleProof,
  verifyMerkleProof,
} from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import {
  EthereumJSErrorWithoutCode,
  KECCAK256_NULL,
  KECCAK256_NULL_S,
  KECCAK256_RLP,
  KECCAK256_RLP_S,
  bigIntToHex,
  bytesToHex,
  createAccountFromRLP,
  createAddressFromString,
  equalsBytes,
  hexToBytes,
  setLengthLeft,
  unpadBytes,
} from '@ethereumjs/util'

import { MerkleStateManager } from '../merkleStateManager.ts'

import type { Proof, StorageProof } from '@ethereumjs/common'
import type { Address, PrefixedHexString } from '@ethereumjs/util'
import type { MerkleStateManagerOpts } from '../index.ts'

/**
 * Build an EIP-1186 proof from a {@link MerkleStateManager}.
 *
 * @param address Account to prove
 * @param storageSlots Storage keys to include in the proof (defaults to none)
 */
export async function getMerkleStateProof(
  sm: MerkleStateManager,
  address: Address,
  storageSlots: Uint8Array[] = [],
): Promise<Proof> {
  await sm['flush']()
  const account = await sm.getAccount(address)
  if (!account) {
    const returnValue: Proof = {
      address: address.toString(),
      balance: '0x0',
      codeHash: KECCAK256_NULL_S,
      nonce: '0x0',
      storageHash: KECCAK256_RLP_S,
      accountProof: (await createMerkleProof(sm['_trie'], address.bytes)).map((p) => bytesToHex(p)),
      storageProof: [],
    }
    return returnValue
  }
  const accountProof: PrefixedHexString[] = (
    await createMerkleProof(sm['_trie'], address.bytes)
  ).map((p) => bytesToHex(p))
  const storageProof: StorageProof[] = []
  const storageTrie = sm['_getStorageTrie'](address, account)

  for (const storageKey of storageSlots) {
    const proof = (await createMerkleProof(storageTrie, storageKey)).map((p) => bytesToHex(p))
    const value = bytesToHex(await sm.getStorage(address, storageKey))
    const proofItem: StorageProof = {
      key: bytesToHex(storageKey),
      value: value === '0x' ? '0x0' : value, // Return '0x' values as '0x0' since this is a JSON RPC response
      proof,
    }
    storageProof.push(proofItem)
  }

  const returnValue: Proof = {
    address: address.toString(),
    balance: bigIntToHex(account.balance),
    codeHash: bytesToHex(account.codeHash),
    nonce: bigIntToHex(account.nonce),
    storageHash: bytesToHex(account.storageRoot),
    accountProof,
    storageProof,
  }
  return returnValue
}

/**
 * Adds a storage proof to the state manager
 * @param storageProof The storage proof
 * @param storageHash The root hash of the storage trie
 * @param address The address
 * @param safe Whether or not to verify that `storageHash` is the storage root of the account
 * in the state of `sm` (the empty trie root if the account is absent), and that the proofs
 * start at that root
 */
export async function addMerkleStateStorageProof(
  sm: MerkleStateManager,
  storageProof: StorageProof[],
  storageHash: PrefixedHexString,
  address: Address,
  safe: boolean = false,
) {
  const storageRoot = hexToBytes(storageHash)
  if (safe) {
    // The proofs below are checked against `storageRoot`, so bind it to the proven account first
    const account = await sm.getAccount(address)
    if (!equalsBytes(storageRoot, account?.storageRoot ?? KECCAK256_RLP)) {
      throw EthereumJSErrorWithoutCode(
        'The storage hash does not match the storage root of the proven account',
      )
    }
  }
  const trie = sm['_getStorageTrie'](address)
  trie.root(storageRoot)
  for (let i = 0; i < storageProof.length; i++) {
    await updateMPTFromMerkleProof(
      trie,
      storageProof[i].proof.map((e) => hexToBytes(e)),
      safe,
    )
  }
}

/**
 * Create a {@link MerkleStateManager} preloaded with EIP-1186 proof data.
 *
 * Yields a partial manager from which all proven accounts and slots can be read.
 *
 * @param proof One proof or array of proofs from {@link getMerkleStateProof}
 * @param safe When `true`, verify proof roots against reported account/storage roots
 * @param opts Options passed to the new {@link MerkleStateManager}
 * @returns Manager with proof nodes merged into its backing tries
 */
export async function fromMerkleStateProof(
  proof: Proof | Proof[],
  safe: boolean = false,
  opts: MerkleStateManagerOpts = {},
): Promise<MerkleStateManager> {
  if (Array.isArray(proof)) {
    if (proof.length === 0) {
      return new MerkleStateManager(opts)
    } else {
      const trie =
        opts.trie ??
        (await createMPTFromProof(
          proof[0].accountProof.map((e) => hexToBytes(e)),
          { useKeyHashing: true },
        ))
      const sm = new MerkleStateManager({ ...opts, trie })
      const address = createAddressFromString(proof[0].address)
      await addMerkleStateStorageProof(
        sm,
        proof[0].storageProof,
        proof[0].storageHash,
        address,
        safe,
      )
      for (let i = 1; i < proof.length; i++) {
        const proofItem = proof[i]
        await addMerkleStateProofData(sm, proofItem, true)
      }
      await sm.flush() // TODO verify if this is necessary
      return sm
    }
  } else {
    return fromMerkleStateProof([proof], safe, opts)
  }
}

/**
 * Add proof(s) into an already existing trie.
 *
 * @param proof The proof(s) retrieved from `getProof`
 * @param safe When `false`, skip verifying that proof roots match the trie root (useful when
 * merging proofs from different state roots)
 */
export async function addMerkleStateProofData(
  sm: MerkleStateManager,
  proof: Proof | Proof[],
  safe: boolean = false,
) {
  if (Array.isArray(proof)) {
    for (let i = 0; i < proof.length; i++) {
      await updateMPTFromMerkleProof(
        sm['_trie'],
        proof[i].accountProof.map((e) => hexToBytes(e)),
        safe,
      )
      await addMerkleStateStorageProof(
        sm,
        proof[i].storageProof,
        proof[i].storageHash,
        createAddressFromString(proof[i].address),
        safe,
      )
    }
  } else {
    await addMerkleStateProofData(sm, [proof], safe)
  }
}

/**
 * Verify an EIP-1186 proof. Throws if proof is invalid, otherwise returns true.
 *
 * The account proof is checked against the state root of `sm`, and each storage proof
 * against the `storageHash` of the proven account.
 *
 * @param sm State manager whose state root the account proof is checked against
 * @param proof the proof to prove
 */
export async function verifyMerkleStateProof(
  sm: MerkleStateManager,
  proof: Proof,
): Promise<boolean> {
  const key = hexToBytes(proof.address)
  const accountProof = proof.accountProof.map((rlpString: PrefixedHexString) =>
    hexToBytes(rlpString),
  )

  // This returns the account if the proof is valid.
  // Verify that it matches the reported account.
  const value = await verifyMerkleProof(key, accountProof, {
    root: await sm.getStateRoot(),
    useKeyHashing: true,
  })

  if (value === null) {
    // Verify that the account is empty in the proof.
    const emptyBytes = new Uint8Array(0)
    const notEmptyErrorMsg = 'Invalid proof provided: account is not empty'
    const nonce = unpadBytes(hexToBytes(proof.nonce))
    if (!equalsBytes(nonce, emptyBytes)) {
      throw EthereumJSErrorWithoutCode(`${notEmptyErrorMsg} (nonce is not zero)`)
    }
    const balance = unpadBytes(hexToBytes(proof.balance))
    if (!equalsBytes(balance, emptyBytes)) {
      throw EthereumJSErrorWithoutCode(`${notEmptyErrorMsg} (balance is not zero)`)
    }
    const storageHash = hexToBytes(proof.storageHash)
    if (!equalsBytes(storageHash, KECCAK256_RLP)) {
      throw EthereumJSErrorWithoutCode(
        `${notEmptyErrorMsg} (storageHash does not equal KECCAK256_RLP)`,
      )
    }
    const codeHash = hexToBytes(proof.codeHash)
    if (!equalsBytes(codeHash, KECCAK256_NULL)) {
      throw EthereumJSErrorWithoutCode(
        `${notEmptyErrorMsg} (codeHash does not equal KECCAK256_NULL)`,
      )
    }
  } else {
    const account = createAccountFromRLP(value)
    const { nonce, balance, storageRoot, codeHash } = account
    const invalidErrorMsg = 'Invalid proof provided:'
    if (nonce !== BigInt(proof.nonce)) {
      throw EthereumJSErrorWithoutCode(`${invalidErrorMsg} nonce does not match`)
    }
    if (balance !== BigInt(proof.balance)) {
      throw EthereumJSErrorWithoutCode(`${invalidErrorMsg} balance does not match`)
    }
    if (!equalsBytes(storageRoot, hexToBytes(proof.storageHash))) {
      throw EthereumJSErrorWithoutCode(`${invalidErrorMsg} storageHash does not match`)
    }
    if (!equalsBytes(codeHash, hexToBytes(proof.codeHash))) {
      throw EthereumJSErrorWithoutCode(`${invalidErrorMsg} codeHash does not match`)
    }
  }

  // The storage hash now equals the storage root of the proven account (or the empty trie root)
  const storageRoot = hexToBytes(proof.storageHash)
  for (const stProof of proof.storageProof) {
    const storageProof = stProof.proof.map((value: PrefixedHexString) => hexToBytes(value))
    const storageValue = setLengthLeft(hexToBytes(stProof.value), 32)
    const storageKey = hexToBytes(stProof.key)
    const proofValue = await verifyMerkleProof(storageKey, storageProof, {
      root: storageRoot,
      useKeyHashing: true,
    })
    const reportedValue = setLengthLeft(
      RLP.decode(proofValue ?? new Uint8Array(0)) as Uint8Array,
      32,
    )
    if (!equalsBytes(reportedValue, storageValue)) {
      throw EthereumJSErrorWithoutCode(
        `Reported trie value does not match storage, key: ${stProof.key}, reported: ${bytesToHex(
          reportedValue,
        )}, actual: ${bytesToHex(storageValue)}`,
      )
    }
  }
  return true
}
