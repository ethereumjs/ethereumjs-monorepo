import {
  Account,
  Address,
  type BALInput,
  bytesToUnprefixedHex,
  decodeBALToBinary,
  setLengthLeft,
} from '@ethereumjs/util'

import { StateMissUnavailableError } from './stateMiss.ts'

export type BalAccountUndo = {
  address: Address
  prev: Account | undefined
}

export type BalStorageUndo = {
  address: Address
  slot: Uint8Array
  prev: Uint8Array
}

/** Keys whose pre-state the state manager reported as unavailable (open-world misses). */
export type BalUnresolvedUndo = {
  accounts: Address[]
  storage: Array<{ address: Address; slot: Uint8Array }>
}

export type BalUndoFrame = {
  accounts: BalAccountUndo[]
  storage: BalStorageUndo[]
  /**
   * Keys that could not be snapshotted because the read threw `StateMissUnavailableError`.
   * {@link revertBalUndo} leaves them at their current value; callers tracking partial
   * state should evict them after a revert.
   */
  unresolved?: BalUnresolvedUndo
}

/** Minimal state manager surface for BAL undo (accounts + storage only). */
export type BalUndoStateManager = {
  getAccount(address: Address): Promise<Account | undefined>
  putAccount(address: Address, account: Account): Promise<void>
  deleteAccount(address: Address): Promise<void>
  getStorage(address: Address, slot: Uint8Array): Promise<Uint8Array>
  putStorage(address: Address, slot: Uint8Array, value: Uint8Array): Promise<void>
}

function cloneAccount(account: Account): Account {
  return new Account(
    account.nonce,
    account.balance,
    account.storageRoot.slice(),
    account.codeHash.slice(),
  )
}

/**
 * Snapshot pre-mutation account and storage values for every key touched by `bal`.
 *
 * Contract code is content-addressed by `codeHash`, so restoring `prev.codeHash`
 * restores prior bytecode without copying code blobs into the undo frame.
 *
 * A failed read is never recorded as "account absent" or "slot empty", since reverting
 * such a frame would delete the account or zero the slot. A `StateMissUnavailableError`
 * (pre-state not held locally) puts the key in `frame.unresolved`; any other read error
 * propagates to the caller.
 *
 * @param _keccak256 Unused; accepted for call-site compatibility.
 */
export async function captureBalUndo(
  bal: BALInput,
  stateManager: BalUndoStateManager,
  _keccak256?: (data: Uint8Array) => Uint8Array,
): Promise<BalUndoFrame> {
  const compact = decodeBALToBinary(bal)
  const accounts: BalAccountUndo[] = []
  const storage: BalStorageUndo[] = []
  const seenAcc = new Set<string>()
  const seenSlot = new Set<string>()
  const unresolved: BalUnresolvedUndo = { accounts: [], storage: [] }

  for (const row of compact) {
    const addr = new Address(row.address.slice())
    const accKey = bytesToUnprefixedHex(row.address)
    if (!seenAcc.has(accKey)) {
      seenAcc.add(accKey)
      const fetched = await readOrMiss(() => stateManager.getAccount(addr))
      if (fetched === MISS) {
        unresolved.accounts.push(addr)
      } else {
        accounts.push({
          address: addr,
          prev: fetched !== undefined ? cloneAccount(fetched) : undefined,
        })
      }
    }
    for (const [slotRaw] of row.storageChanges) {
      const slot32 = setLengthLeft(slotRaw, 32)
      const sk = `${accKey}:${bytesToUnprefixedHex(slot32)}`
      if (seenSlot.has(sk)) continue
      seenSlot.add(sk)
      const fetched = await readOrMiss(() => stateManager.getStorage(addr, slot32))
      if (fetched === MISS) {
        unresolved.storage.push({ address: addr, slot: slot32 })
      } else {
        storage.push({ address: addr, slot: slot32, prev: fetched.slice() })
      }
    }
  }

  const frame: BalUndoFrame = { accounts, storage }
  if (unresolved.accounts.length > 0 || unresolved.storage.length > 0) {
    frame.unresolved = unresolved
  }
  return frame
}

const MISS = Symbol('StateMissUnavailable')

async function readOrMiss<T>(read: () => Promise<T>): Promise<T | typeof MISS> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof StateMissUnavailableError) return MISS
    throw error
  }
}

/**
 * Restore a frame produced by {@link captureBalUndo}.
 *
 * Keys in `frame.unresolved` are left untouched. State manager errors propagate; a
 * partially applied revert must be treated as failed.
 */
export async function revertBalUndo(
  frame: BalUndoFrame,
  stateManager: BalUndoStateManager,
): Promise<void> {
  for (const acc of frame.accounts) {
    if (acc.prev !== undefined) {
      await stateManager.putAccount(acc.address, acc.prev)
    }
  }
  for (const st of frame.storage) {
    const exists = await stateManager.getAccount(st.address)
    if (exists !== undefined) {
      await stateManager.putStorage(st.address, st.slot, st.prev)
    }
  }
  for (const acc of frame.accounts) {
    if (acc.prev === undefined) {
      await stateManager.deleteAccount(acc.address)
    }
  }
}

/** Ring buffer of BAL undo frames for finality-window reorgs. */
export class BalUndoRing {
  private readonly frames: BalUndoFrame[] = []
  private readonly maxFrames: number

  constructor(maxFrames: number) {
    if (!Number.isInteger(maxFrames) || maxFrames < 1) {
      throw new RangeError(`maxFrames must be a positive integer, got ${maxFrames}`)
    }
    this.maxFrames = maxFrames
  }

  get depth(): number {
    return this.frames.length
  }

  push(frame: BalUndoFrame): void {
    this.frames.push(frame)
    while (this.frames.length > this.maxFrames) {
      this.frames.shift()
    }
  }

  async capture(
    bal: BALInput,
    stateManager: BalUndoStateManager,
    keccak256?: (data: Uint8Array) => Uint8Array,
  ): Promise<void> {
    this.push(await captureBalUndo(bal, stateManager, keccak256))
  }

  async revertToDepth(keepDepth: number, stateManager: BalUndoStateManager): Promise<void> {
    while (this.frames.length > keepDepth) {
      const frame = this.frames.pop()
      if (frame !== undefined) {
        await revertBalUndo(frame, stateManager)
      }
    }
  }

  clear(): void {
    this.frames.length = 0
  }
}
