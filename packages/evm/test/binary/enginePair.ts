import { Account, bigIntToBytes, bytesToBigInt, setLengthLeft } from '@ethereumjs/util'

import { createEVM } from '../../src/index.ts'

import type { Common } from '@ethereumjs/common'
import type { Address } from '@ethereumjs/util'
import type { EVM } from '../../src/evm.ts'
import type { EVMOpts } from '../../src/index.ts'

export type EnginePair = { classic: EVM; binary: EVM }

export type AccountSetup = {
  address: Address
  balance?: bigint
  nonce?: bigint
  code?: Uint8Array
  storage?: [bigint, bigint][]
}

export type AccountDump = {
  exists: boolean
  balance: bigint
  nonce: bigint
  code: Uint8Array
  storage: bigint[]
}

/**
 * Two EVMs on independent copies of `common`: one classic, one with `binary: true`.
 */
export async function enginePair(common: Common, opts: Partial<EVMOpts> = {}): Promise<EnginePair> {
  const classic = await createEVM({ ...opts, common: common.copy(), binary: false })
  const binary = await createEVM({ ...opts, common: common.copy(), binary: true })
  return { classic, binary }
}

export async function setupAccounts(evm: EVM, accounts: AccountSetup[]): Promise<void> {
  for (const { address, balance, nonce, code, storage } of accounts) {
    await evm.stateManager.putAccount(address, new Account(nonce ?? 0n, balance ?? 0n))
    if (code !== undefined) await evm.stateManager.putCode(address, code)
    for (const [key, value] of storage ?? []) {
      await evm.stateManager.putStorage(
        address,
        setLengthLeft(bigIntToBytes(key), 32),
        value === 0n ? new Uint8Array() : bigIntToBytes(value),
      )
    }
  }
}

/**
 * Reads balance, nonce, code and the given storage slots for each address.
 */
export async function dumpState(
  evm: EVM,
  addresses: Address[],
  slots: bigint[],
): Promise<Record<string, AccountDump>> {
  const out: Record<string, AccountDump> = {}
  for (const address of addresses) {
    const account = await evm.stateManager.getAccount(address)
    const storage: bigint[] = []
    if (account !== undefined) {
      for (const slot of slots) {
        const value = await evm.stateManager.getStorage(
          address,
          setLengthLeft(bigIntToBytes(slot), 32),
        )
        storage.push(value.length === 0 ? 0n : bytesToBigInt(value))
      }
    }
    out[address.toString()] = {
      exists: account !== undefined,
      balance: account?.balance ?? 0n,
      nonce: account?.nonce ?? 0n,
      code: account === undefined ? new Uint8Array() : await evm.stateManager.getCode(address),
      storage,
    }
  }
  return out
}
