import { Hardfork } from '@ethereumjs/common'
import {
  Address,
  EthereumJSErrorWithoutCode,
  RIPEMD160_ADDRESS_STRING,
  bytesToBigInt,
  bytesToHex,
  bytesToUnprefixedHex,
  hexToBytes,
  isDebugEnabled,
  stripHexPrefix,
  unprefixedHexToBytes,
} from '@ethereumjs/util'
import debugDefault from 'debug'

import type { Common, StateManagerInterface } from '@ethereumjs/common'
import type { Account, PrefixedHexString } from '@ethereumjs/util'
import type { Debugger } from 'debug'

type AddressString = string
type SlotString = string

const UNDO_WARM_ADDR = 0
const UNDO_WARM_SLOT = 1
const UNDO_TOUCHED = 2
const INITIAL_ADDR_CAPACITY = 64

/**
 * Tracks warm addresses and storage slots for EIP-2929 access lists and EIP-161 touch
 * checkpoints using a flat append-only undo log.
 *
 * `checkpoint()` and `commit()` allocate zero objects/Sets/Maps; `revert()` replays
 * records backward to the saved mark and truncates the flat arrays in place.
 *
 * Wraps the underlying {@link @ethereumjs/common!StateManagerInterface} for transactional account updates.
 */
export class Journal {
  private stateManager: StateManagerInterface
  private common: Common
  private DEBUG: boolean
  private _debug: Debugger

  private _addrToId!: Map<AddressString, number>
  private _idToAddr!: AddressString[]
  private _warmAddr!: Uint8Array
  private _warmSlots!: Map<number, Set<bigint>>
  private _alwaysWarm!: Map<AddressString, Set<bigint>>
  private _touched!: Set<number>

  // Parallel flat undo log arrays (zero object allocation per record)
  private _undoKind!: number[]
  private _undoId!: number[]
  private _undoSlot!: (bigint | undefined)[]
  private _checkpoints!: number[]

  public accessList?: Map<AddressString, Set<SlotString>>
  public preimages?: Map<PrefixedHexString, Uint8Array>

  constructor(stateManager: StateManagerInterface, common: Common) {
    // Skip DEBUG calls unless 'ethjs' included in environmental DEBUG variables
    this.DEBUG = isDebugEnabled('ethjs')
    this._debug = debugDefault('evm:journal')

    this.stateManager = stateManager
    this.common = common
    this.cleanJournal()
  }

  private internAddress(addressHex: AddressString): number {
    let id = this._addrToId.get(addressHex)
    if (id !== undefined) {
      return id
    }
    id = this._idToAddr.length
    this._addrToId.set(addressHex, id)
    this._idToAddr.push(addressHex)
    if (id >= this._warmAddr.length) {
      const next = new Uint8Array(this._warmAddr.length << 1)
      next.set(this._warmAddr)
      this._warmAddr = next
    }
    return id
  }

  /**
   * Clears the internal `accessList` map, and marks this journal to start reporting
   * which addresses and storages have been accessed.
   */
  startReportingAccessList(): void {
    this.accessList = new Map()
  }

  /**
   * Clears the internal `preimages` map, and marks this journal to start reporting
   * the images (hashed addresses) of the accounts that have been accessed.
   */
  startReportingPreimages(): void {
    this.preimages = new Map()
  }

  async putAccount(address: Address, account: Account | undefined): Promise<void> {
    this.touchAddress(address)
    return this.stateManager.putAccount(address, account)
  }

  async deleteAccount(address: Address): Promise<void> {
    this.touchAddress(address)
    await this.stateManager.deleteAccount(address)
  }

  private touchAddress(address: Address): void {
    const str = address.toString().slice(2)
    this.touchAccount(str, address.bytes)
  }

  private touchAccount(addressHex: AddressString, addressBytes?: Uint8Array): void {
    if (this.preimages !== undefined) {
      const bytesAddress = addressBytes ?? unprefixedHexToBytes(addressHex)
      if (this.stateManager.getAppliedKey === undefined) {
        throw EthereumJSErrorWithoutCode(
          'touchAccount: stateManager.getAppliedKey can not be undefined if preimage storing is enabled',
        )
      }
      const hashedKey = this.stateManager.getAppliedKey(bytesAddress)
      this.preimages.set(bytesToHex(hashedKey), bytesAddress)
    }

    const id = this.internAddress(addressHex)
    if (!this._touched.has(id)) {
      this._touched.add(id)
      this._undoKind.push(UNDO_TOUCHED)
      this._undoId.push(id)
      this._undoSlot.push(undefined)
    }
  }

  async checkpoint(): Promise<void> {
    this._checkpoints.push(this._undoKind.length)
    await this.stateManager.checkpoint()
  }

  async commit(): Promise<void> {
    if (this._checkpoints.length > 0) {
      this._checkpoints.pop()
    }
    await this.stateManager.commit()
  }

  async revert(): Promise<void> {
    if (this._checkpoints.length > 0) {
      const mark = this._checkpoints.pop()!
      for (let i = this._undoKind.length - 1; i >= mark; i--) {
        const kind = this._undoKind[i]
        const id = this._undoId[i]
        if (kind === UNDO_WARM_ADDR) {
          this._warmAddr[id] = 0
          this._warmSlots.delete(id)
        } else if (kind === UNDO_WARM_SLOT) {
          const slots = this._warmSlots.get(id)
          if (slots !== undefined) {
            slots.delete(this._undoSlot[i]!)
          }
        } else {
          // UNDO_TOUCHED: EIP-161 RIPEMD-160 precompile stays touched across reverts
          if (this._idToAddr[id] !== RIPEMD160_ADDRESS_STRING) {
            this._touched.delete(id)
          }
        }
      }
      this._undoKind.length = mark
      this._undoId.length = mark
      this._undoSlot.length = mark
    }
    await this.stateManager.revert()
  }

  public cleanJournal(): void {
    this._addrToId = new Map()
    this._idToAddr = []
    this._warmAddr = new Uint8Array(INITIAL_ADDR_CAPACITY)
    this._warmSlots = new Map()
    this._alwaysWarm = new Map()
    this._touched = new Set()
    this._undoKind = []
    this._undoId = []
    this._undoSlot = []
    this._checkpoints = []
  }

  /**
   * Removes accounts from the state trie that have been touched,
   * as defined in EIP-161 (https://eips.ethereum.org/EIPS/eip-161).
   * Also cleans up any other internal fields.
   */
  async cleanup(): Promise<void> {
    if (this.common.gteHardfork(Hardfork.SpuriousDragon)) {
      for (const id of this._touched) {
        const addressHex = this._idToAddr[id]
        const address = new Address(hexToBytes(`0x${addressHex}`))
        const account = await this.stateManager.getAccount(address)
        if (account === undefined || account.isEmpty()) {
          await this.deleteAccount(address)
          if (this.DEBUG) {
            this._debug(`Cleanup touched account address=${address} (>= SpuriousDragon)`)
          }
        }
      }
    }
    this.cleanJournal()
    delete this.accessList
    delete this.preimages
  }

  addAlwaysWarmAddress(addressStr: string, addToAccessList: boolean = false): void {
    const address = stripHexPrefix(addressStr)
    if (!this._alwaysWarm.has(address)) {
      this._alwaysWarm.set(address, new Set())
    }
    if (addToAccessList && this.accessList !== undefined) {
      if (!this.accessList.has(address)) {
        this.accessList.set(address, new Set())
      }
    }
  }

  addAlwaysWarmSlot(addressStr: string, slotStr: string, addToAccessList: boolean = false): void {
    const address = stripHexPrefix(addressStr)
    this.addAlwaysWarmAddress(address, addToAccessList)
    const slot = stripHexPrefix(slotStr)
    const slotWord = slot.length === 0 ? 0n : BigInt(`0x${slot}`)
    this._alwaysWarm.get(address)!.add(slotWord)
    if (addToAccessList && this.accessList !== undefined) {
      this.accessList.get(address)!.add(slot)
    }
  }

  /**
   * Returns true if the address is warm in the current context.
   */
  isWarmedAddress(address: Uint8Array): boolean {
    const addressHex = bytesToUnprefixedHex(address)
    const id = this._addrToId.get(addressHex)
    if (id !== undefined && this._warmAddr[id] === 1) {
      return true
    }
    return this._alwaysWarm.has(addressHex)
  }

  private addWarmedAddressHex(addressHex: AddressString): number {
    const id = this.internAddress(addressHex)
    if (this._warmAddr[id] === 0) {
      this._warmAddr[id] = 1
      this._undoKind.push(UNDO_WARM_ADDR)
      this._undoId.push(id)
      this._undoSlot.push(undefined)
    }
    if (this.accessList !== undefined && !this.accessList.has(addressHex)) {
      this.accessList.set(addressHex, new Set())
    }
    return id
  }

  /**
   * Marks an address as warm in the current context.
   */
  addWarmedAddress(addressArr: Uint8Array): void {
    this.addWarmedAddressHex(bytesToUnprefixedHex(addressArr))
  }

  /**
   * Returns true if the storage slot is warm for the given contract address.
   */
  isWarmedStorage(address: Uint8Array, slot: Uint8Array): boolean {
    return this.isWarmedStorageWord(bytesToUnprefixedHex(address), bytesToBigInt(slot))
  }

  /**
   * Fast-path warmth check taking a pre-formatted unprefixed address hex and `bigint` slot word.
   */
  isWarmedStorageWord(addressHex: AddressString, slot: bigint): boolean {
    const id = this._addrToId.get(addressHex)
    if (id !== undefined && this._warmAddr[id] === 1) {
      const slots = this._warmSlots.get(id)
      if (slots !== undefined && slots.has(slot)) {
        return true
      }
    }
    const alwaysSlots = this._alwaysWarm.get(addressHex)
    return alwaysSlots !== undefined && alwaysSlots.has(slot)
  }

  /**
   * Marks a storage slot as warm for the given contract address.
   */
  addWarmedStorage(address: Uint8Array, slot: Uint8Array): void {
    this.addWarmedStorageWord(bytesToUnprefixedHex(address), bytesToBigInt(slot))
  }

  /**
   * Fast-path warmth mark taking a pre-formatted unprefixed address hex and `bigint` slot word.
   */
  addWarmedStorageWord(addressHex: AddressString, slot: bigint): void {
    const id = this.addWarmedAddressHex(addressHex)
    let slots = this._warmSlots.get(id)
    if (slots === undefined) {
      slots = new Set()
      this._warmSlots.set(id, slots)
    }
    if (!slots.has(slot)) {
      slots.add(slot)
      this._undoKind.push(UNDO_WARM_SLOT)
      this._undoId.push(id)
      this._undoSlot.push(slot)
    }
    if (this.accessList !== undefined) {
      this.accessList.get(addressHex)!.add(slot.toString(16).padStart(64, '0'))
    }
  }
}
