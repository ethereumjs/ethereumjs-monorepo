import type { Account, BALInput } from '@ethereumjs/util'
import { Address, bytesToUnprefixedHex, decodeBALToBinary, setLengthLeft } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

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

/**
 * Snapshot pre-mutation account and storage values for every key touched by `bal`.
 */
export async function captureBalUndo(
  bal: BALInput,
  stateManager: BalUndoStateManager,
  keccak256: (data: Uint8Array) => Uint8Array = keccak_256,
): Promise<BalUndoFrame> {
  const compact = decodeBALToBinary(bal)
  const accounts: BalAccountUndo[] = []
  const storage: BalStorageUndo[] = []
  const seenAcc = new Set<string>()
  const seenSlot = new Set<string>()

  for (const row of compact) {
    const addr = new Address(row.address)
    const accHashHex = bytesToUnprefixedHex(keccak256(row.address))
    if (!seenAcc.has(accHashHex)) {
      seenAcc.add(accHashHex)
      let prev: Account | undefined
      try {
        prev = await stateManager.getAccount(addr)
      } catch {
        prev = undefined
      }
      accounts.push({ address: addr, prev })
    }
    for (const [slotRaw] of row.storageChanges) {
      const slot32 = setLengthLeft(slotRaw, 32)
      const slotHashHex = bytesToUnprefixedHex(keccak256(slot32))
      const sk = `${accHashHex}:${slotHashHex}`
      if (seenSlot.has(sk)) continue
      seenSlot.add(sk)
      let prevVal: Uint8Array = new Uint8Array(0)
      try {
        prevVal = await stateManager.getStorage(addr, slot32)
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
