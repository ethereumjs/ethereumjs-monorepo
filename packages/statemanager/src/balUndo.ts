import {
  Account,
  Address,
  type BALInput,
  bytesToUnprefixedHex,
  decodeBALToBinary,
  setLengthLeft,
} from '@ethereumjs/util'

export type BalAccountUndo = {
  address: Address
  prev: Account | undefined
}

export type BalStorageUndo = {
  address: Address
  slot: Uint8Array
  prev: Uint8Array
}

export type BalUndoFrame = {
  accounts: BalAccountUndo[]
  storage: BalStorageUndo[]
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

  for (const row of compact) {
    const addr = new Address(row.address.slice())
    const accKey = bytesToUnprefixedHex(row.address)
    if (!seenAcc.has(accKey)) {
      seenAcc.add(accKey)
      let prev: Account | undefined
      try {
        const fetched = await stateManager.getAccount(addr)
        prev = fetched !== undefined ? cloneAccount(fetched) : undefined
      } catch {
        prev = undefined
      }
      accounts.push({ address: addr, prev })
    }
    for (const [slotRaw] of row.storageChanges) {
      const slot32 = setLengthLeft(slotRaw, 32)
      const sk = `${accKey}:${bytesToUnprefixedHex(slot32)}`
      if (seenSlot.has(sk)) continue
      seenSlot.add(sk)
      let prevVal: Uint8Array = new Uint8Array(0)
      try {
        const fetched = await stateManager.getStorage(addr, slot32)
        prevVal = fetched.length > 0 ? fetched.slice() : new Uint8Array(0)
      } catch {
        prevVal = new Uint8Array(0)
      }
      storage.push({ address: addr, slot: slot32, prev: prevVal })
    }
  }

  return { accounts, storage }
}

/** Restore a frame produced by {@link captureBalUndo}. */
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
    const exists = await stateManager.getAccount(st.address).catch(() => undefined)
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
