import {
  createMPTFromProof,
  createMerkleProof,
  updateMPTFromMerkleProof,
  verifyMPTWithMerkleProof,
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
 * Get the storage root of a proven account and check that the reported `storageHash` matches it.
 *
 * An absent account (`null`) has empty storage. RPC nodes report that either as the empty trie root
 * or as the zero hash (e.g. Geth), so both are accepted.
 *
 * @throws If `storageHash` does not match
 */
function getProvenStorageRoot(accountRLP: Uint8Array | null, storageHash: PrefixedHexString) {
  const reportedRoot = hexToBytes(storageHash)
  const storageRoot =
    accountRLP !== null ? createAccountFromRLP(accountRLP).storageRoot : KECCAK256_RLP
  if (
    !equalsBytes(reportedRoot, storageRoot) &&
    !(accountRLP === null && equalsBytes(reportedRoot, new Uint8Array(32)))
  ) {
    throw EthereumJSErrorWithoutCode(
      'The storage hash does not match the storage root of the proven account',
    )
  }
  return storageRoot
}

/**
 * Verify storage proofs against `storageRoot`, then store their nodes.
 *
 * Nodes are stored under their own hash and no trie root is set here. Reads therefore always start
 * from the storage root of the account held by `sm`, never from a root reported with a proof.
 *
 * @throws If a proof does not lead from `storageRoot` to its key (wrong root or missing nodes)
 */
async function storeStorageProofNodes(
  sm: MerkleStateManager,
  storageProof: StorageProof[],
  storageRoot: Uint8Array,
  address: Address,
) {
  // Empty storage: every slot is proven empty without any nodes
  if (equalsBytes(storageRoot, KECCAK256_RLP)) return

  const proofs = storageProof.map(({ key, proof }) => ({
    // RPC nodes may return the key as a quantity (e.g. `0x1`)
    key: setLengthLeft(hexToBytes(key), 32),
    nodes: proof.map((node) => hexToBytes(node)),
  }))
  for (const { key, nodes } of proofs) {
    await verifyMPTWithMerkleProof(sm['_trie'], storageRoot, key, nodes)
  }
  const trie = sm['_getStorageTrie'](address, undefined, false)
  for (const { nodes } of proofs) {
    await updateMPTFromMerkleProof(trie, nodes)
  }
}

/**
 * Adds a storage proof to the state manager
 *
 * Each proof must be complete and match `storageHash`. The slots become readable once the account
 * held by `sm` has `storageHash` as its storage root.
 *
 * @param storageProof The storage proof
 * @param storageHash The root hash of the storage trie
 * @param address The address
 * @param safe When `true`, also require `storageHash` to match the storage root of the account in
 * the current state trie (empty if the account is absent)
 * @throws If a storage proof is invalid or incomplete, or if the `safe` check fails
 */
export async function addMerkleStateStorageProof(
  sm: MerkleStateManager,
  storageProof: StorageProof[],
  storageHash: PrefixedHexString,
  address: Address,
  safe: boolean = false,
) {
  const storageRoot = safe
    ? getProvenStorageRoot(await sm['_trie'].get(address.bytes), storageHash)
    : hexToBytes(storageHash)
  await storeStorageProofNodes(sm, storageProof, storageRoot, address)
}

/**
 * Create a {@link MerkleStateManager} preloaded with EIP-1186 proof data.
 *
 * Yields a partial manager from which all proven accounts and slots can be read.
 *
 * Without `opts.trie` the state root is taken from the first proof. For proofs from an untrusted
 * source, compare `getStateRoot()` of the returned manager with a trusted state root.
 *
 * @param proof One proof or array of proofs from {@link getMerkleStateProof}
 * @param safe When `true`, require the first proof to match the root of `opts.trie`. All further
 * proofs are always required to match the state root.
 * @param opts Options passed to the new {@link MerkleStateManager}
 * @returns Manager with proof nodes merged into its backing tries
 * @throws If a proof is invalid or incomplete, or does not match the expected state root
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
      await addMerkleStateProofData(sm, proof[0], safe)
      await addMerkleStateProofData(sm, proof.slice(1), true)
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
 * Every proof must be complete, and its `storageHash` must be the storage root of the account it
 * proves. This is checked regardless of `safe`.
 *
 * @param proof The proof(s) retrieved from `getProof`
 * @param safe When `false`, skip verifying that proof roots match the trie root (useful when
 * merging proofs from different state roots). Data from another state root only becomes readable
 * after switching to that root with `setStateRoot()`.
 * @throws If a proof is invalid or incomplete, or if the `safe` check fails
 */
export async function addMerkleStateProofData(
  sm: MerkleStateManager,
  proof: Proof | Proof[],
  safe: boolean = false,
) {
  if (Array.isArray(proof)) {
    const trie = sm['_trie']
    for (const { address: addressHex, accountProof, storageHash, storageProof } of proof) {
      const address = createAddressFromString(addressHex)
      const nodes = accountProof.map((e) => hexToBytes(e))
      const root = nodes.length > 0 ? trie['hash'](nodes[0]) : trie.EMPTY_TRIE_ROOT
      if (safe && !equalsBytes(root, trie.root())) {
        throw EthereumJSErrorWithoutCode('The provided proof does not have the expected trie root')
      }

      // Empty state: every account is proven absent without any nodes
      const isEmptyState = equalsBytes(root, trie.EMPTY_TRIE_ROOT)
      const accountRLP = isEmptyState
        ? null
        : await verifyMPTWithMerkleProof(trie, root, address.bytes, nodes)
      const storageRoot = getProvenStorageRoot(accountRLP, storageHash)
      if (isEmptyState) continue

      await updateMPTFromMerkleProof(trie, nodes)
      await storeStorageProofNodes(sm, storageProof, storageRoot, address)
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
