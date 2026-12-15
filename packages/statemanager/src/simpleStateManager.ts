import {
  Account,
  Address,
  EthereumJSErrorWithoutCode,
  accountToBinaryAccount,
  binaryAccountToAccount,
  bytesToHex,
} from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'

import { OriginalStorageCache } from './cache/originalStorageCache.ts'
import {
  consumeBALBatch as consumeBALBatchUtil,
  consumeBAL as consumeBALUtil,
} from './consumeBAL.ts'
import { modifyAccountFields } from './util.ts'

import type { AccountFields, Common, StateManagerInterface } from '@ethereumjs/common'
import type { BALInput, BinaryAccount, PrefixedHexString } from '@ethereumjs/util'
import type { SimpleStateManagerOpts } from './index.ts'

const UNDO_ABSENT = Symbol('undo-absent')

type UndoFrame = {
  accounts: Map<PrefixedHexString, Account | undefined | typeof UNDO_ABSENT>
  code: Map<PrefixedHexString, Uint8Array | typeof UNDO_ABSENT>
  storage: Map<string, Uint8Array | typeof UNDO_ABSENT>
}

const EMPTY_STORAGE = new Uint8Array(0)

/**
 * Simple and dependency-free state manager for basic state access use cases
 * where a merkle-patricia or binary tree backed state manager is too heavy-weight.
 *
 * This state manager comes with the basic state access logic for
 * accounts, storage and code (put* and get* methods) as well as a simple
 * implementation of checkpointing but lacks methods implementations of
 * state root related logic as well as some other non-core functions.
 *
 * Functionality provided is sufficient to be used for simple EVM use
 * cases and the state manager is used as default there.
 *
 * For a more full fledged and MPT-backed state manager implementation
 * have a look at the [`@ethereumjs/statemanager` package docs](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/docs/README.md).
 */
export class SimpleStateManager implements StateManagerInterface {
  /** Index 0 is always the live account map; checkpoint depth is the private undo stack. */
  public accountStack: Map<PrefixedHexString, Account | undefined>[] = []
  /** Index 0 is always the live code map. */
  public codeStack: Map<PrefixedHexString, Uint8Array>[] = []
  /** Index 0 is always the live storage map. */
  public storageStack: Map<string, Uint8Array>[] = []

  private readonly _undoStack: UndoFrame[] = []

  originalStorageCache: OriginalStorageCache

  public readonly common?: Common

  constructor(opts: SimpleStateManagerOpts = {}) {
    const liveAccounts = new Map<PrefixedHexString, Account | undefined>()
    const liveCode = new Map<PrefixedHexString, Uint8Array>()
    const liveStorage = new Map<string, Uint8Array>()
    this.accountStack.push(liveAccounts)
    this.codeStack.push(liveCode)
    this.storageStack.push(liveStorage)
    this.originalStorageCache = new OriginalStorageCache(this.getStorage.bind(this))
    this.common = opts.common
  }

  protected topAccountStack() {
    return this.accountStack[0]
  }
  protected topCodeStack() {
    return this.codeStack[0]
  }
  protected topStorageStack() {
    return this.storageStack[0]
  }

  private accountKey(addressBytes: Uint8Array): PrefixedHexString {
    return bytesToHex(addressBytes)
  }

  private storageKey(addressBytes: Uint8Array, slotBytes32: Uint8Array): string {
    return `${bytesToHex(addressBytes)}_${bytesToHex(slotBytes32)}`
  }

  private snapshotAccount(key: PrefixedHexString): void {
    const frame = this._undoStack[this._undoStack.length - 1]
    if (frame === undefined || frame.accounts.has(key)) return
    const live = this.topAccountStack()
    if (live.has(key)) {
      const account = live.get(key)
      const accountCopy =
        account !== undefined
          ? Object.assign(Object.create(Object.getPrototypeOf(account)), account)
          : undefined
      frame.accounts.set(key, accountCopy)
    } else {
      frame.accounts.set(key, UNDO_ABSENT)
    }
  }

  private snapshotCode(key: PrefixedHexString): void {
    const frame = this._undoStack[this._undoStack.length - 1]
    if (frame === undefined || frame.code.has(key)) return
    const live = this.topCodeStack()
    if (live.has(key)) {
      frame.code.set(key, live.get(key)!)
    } else {
      frame.code.set(key, UNDO_ABSENT)
    }
  }

  private snapshotStorage(key: string): void {
    const frame = this._undoStack[this._undoStack.length - 1]
    if (frame === undefined || frame.storage.has(key)) return
    const live = this.topStorageStack()
    if (live.has(key)) {
      frame.storage.set(key, live.get(key)!)
    } else {
      frame.storage.set(key, UNDO_ABSENT)
    }
  }

  private commitUndoStack(): void {
    if (this._undoStack.length === 0) return
    const frame = this._undoStack.pop()!
    const parent = this._undoStack[this._undoStack.length - 1]
    if (parent === undefined) return
    for (const [k, v] of frame.accounts) {
      if (!parent.accounts.has(k)) parent.accounts.set(k, v)
    }
    for (const [k, v] of frame.code) {
      if (!parent.code.has(k)) parent.code.set(k, v)
    }
    for (const [k, v] of frame.storage) {
      if (!parent.storage.has(k)) parent.storage.set(k, v)
    }
  }

  private revertUndoFrame(): void {
    const frame = this._undoStack.pop()
    if (frame === undefined) return
    const accounts = this.topAccountStack()
    for (const [k, v] of frame.accounts) {
      if (v === UNDO_ABSENT) accounts.delete(k)
      else accounts.set(k, v)
    }
    const code = this.topCodeStack()
    for (const [k, v] of frame.code) {
      if (v === UNDO_ABSENT) code.delete(k)
      else code.set(k, v)
    }
    const storage = this.topStorageStack()
    for (const [k, v] of frame.storage) {
      if (v === UNDO_ABSENT) storage.delete(k)
      else storage.set(k, v)
    }
  }

  async getAccount(address: Address): Promise<Account | undefined> {
    return this.topAccountStack().get(address.toString())
  }

  async putAccount(address: Address, account?: Account | undefined): Promise<void> {
    const key = address.toString()
    this.snapshotAccount(key)
    this.topAccountStack().set(key, account)
  }

  async deleteAccount(address: Address): Promise<void> {
    const key = address.toString()
    this.snapshotAccount(key)
    this.topAccountStack().set(key, undefined)
  }

  async modifyAccountFields(address: Address, accountFields: AccountFields): Promise<void> {
    this.snapshotAccount(address.toString())
    await modifyAccountFields(this, address, accountFields)
  }

  async getCode(address: Address): Promise<Uint8Array> {
    return this.topCodeStack().get(address.toString()) ?? EMPTY_STORAGE
  }

  async putCode(address: Address, value: Uint8Array): Promise<void> {
    const key = address.toString()
    this.snapshotCode(key)
    this.snapshotAccount(key)
    this.topCodeStack().set(key, value)
    if ((await this.getAccount(address)) === undefined) {
      await this.putAccount(address, new Account())
    }
    await this.modifyAccountFields(address, {
      codeHash: (this.common?.customCrypto.keccak256 ?? keccak_256)(value),
    })
  }

  async getCodeSize(address: Address): Promise<number> {
    const contractCode = await this.getCode(address)
    return contractCode.length
  }

  async getStorage(address: Address, key: Uint8Array): Promise<Uint8Array> {
    return this.topStorageStack().get(`${address.toString()}_${bytesToHex(key)}`) ?? EMPTY_STORAGE
  }

  async putStorage(address: Address, key: Uint8Array, value: Uint8Array): Promise<void> {
    const sk = `${address.toString()}_${bytesToHex(key)}`
    this.snapshotStorage(sk)
    this.topStorageStack().set(sk, value)
  }

  async clearStorage(address: Address): Promise<void> {
    const stack = this.topStorageStack()
    const prefix = `${address.toString()}_`
    for (const key of stack.keys()) {
      if (key.startsWith(prefix)) {
        this.snapshotStorage(key)
        stack.delete(key)
      }
    }
  }

  getBinaryAccountSync(
    addressBytes: Uint8Array,
    target?: Uint8Array,
    offset = 0,
  ): BinaryAccount | null | undefined {
    const account = this.topAccountStack().get(this.accountKey(addressBytes))
    if (account === undefined) return null
    return accountToBinaryAccount(account, target, offset)
  }

  getStorageSync(addressBytes: Uint8Array, slotBytes32: Uint8Array): Uint8Array {
    return this.topStorageStack().get(this.storageKey(addressBytes, slotBytes32)) ?? EMPTY_STORAGE
  }

  putStorageSync(addressBytes: Uint8Array, slotBytes32: Uint8Array, value: Uint8Array): boolean {
    const sk = this.storageKey(addressBytes, slotBytes32)
    this.snapshotStorage(sk)
    this.topStorageStack().set(sk, value)
    return true
  }

  getOriginalStorageSync(addressBytes: Uint8Array, slotBytes32: Uint8Array): Uint8Array {
    const peeked = this.originalStorageCache.peek(addressBytes, slotBytes32)
    if (peeked !== undefined) return peeked
    const live = this.getStorageSync(addressBytes, slotBytes32)
    this.originalStorageCache.remember(addressBytes, slotBytes32, live)
    return live
  }

  getCodeSync(addressBytes: Uint8Array): Uint8Array {
    return this.topCodeStack().get(this.accountKey(addressBytes)) ?? EMPTY_STORAGE
  }

  async putBinaryAccount(addressBytes: Uint8Array, binary?: BinaryAccount): Promise<void> {
    const address = new Address(addressBytes)
    if (binary === undefined) {
      await this.deleteAccount(address)
      return
    }
    await this.putAccount(address, binaryAccountToAccount(binary))
  }

  async checkpoint(): Promise<void> {
    this._undoStack.push({ accounts: new Map(), code: new Map(), storage: new Map() })
  }
  async commit(): Promise<void> {
    this.commitUndoStack()
  }

  async revert(): Promise<void> {
    this.revertUndoFrame()
  }

  async flush(): Promise<void> {}
  clearCaches(): void {}

  shallowCopy(): StateManagerInterface {
    const copy = new SimpleStateManager({ common: this.common })
    for (const [k, v] of this.topAccountStack()) {
      copy.topAccountStack().set(k, v)
    }
    for (const [k, v] of this.topCodeStack()) {
      copy.topCodeStack().set(k, v)
    }
    for (const [k, v] of this.topStorageStack()) {
      copy.topStorageStack().set(k, v)
    }
    for (const frame of this._undoStack) {
      copy._undoStack.push({
        accounts: new Map(frame.accounts),
        code: new Map(frame.code),
        storage: new Map(frame.storage),
      })
    }
    return copy
  }

  /**
   * Apply an EIP-7928 BAL onto this state. See {@link consumeBAL}.
   * Do not pass `expectedStateRoot` — this manager does not implement state roots.
   *
   * @remarks Experimental (Amsterdam): may change on patch releases.
   */
  async consumeBAL(
    bal: BALInput,
    optsOrExpectedStateRoot?: Uint8Array | import('@ethereumjs/common').ConsumeBALOptions,
  ): Promise<void> {
    return consumeBALUtil(this, bal, optsOrExpectedStateRoot)
  }

  async consumeBALBatch(
    accessLists: BALInput[],
    optsOrExpectedStateRoot?: Uint8Array | import('@ethereumjs/common').ConsumeBALOptions,
  ): Promise<void> {
    return consumeBALBatchUtil(this, accessLists, optsOrExpectedStateRoot)
  }

  // State root functionality not implemented
  getStateRoot(): Promise<Uint8Array> {
    throw EthereumJSErrorWithoutCode('Method not implemented.')
  }
  setStateRoot(): Promise<void> {
    throw EthereumJSErrorWithoutCode('Method not implemented.')
  }
  hasStateRoot(): Promise<boolean> {
    throw EthereumJSErrorWithoutCode('Method not implemented.')
  }
}
