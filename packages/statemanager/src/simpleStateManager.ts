import {
  Account,
  Address,
  EthereumJSErrorWithoutCode,
  accountToBinaryAccount,
  binaryAccountToAccount,
  bytesToBigInt,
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
const ADDR_KEY_CACHE_MAX = 4096

const SMALL_SLOT_HEX: readonly PrefixedHexString[] = Array.from(
  { length: 256 },
  (_, i) => `0x${'00'.repeat(31)}${i.toString(16).padStart(2, '0')}` as PrefixedHexString,
)

function cloneAccount(account: Account): Account {
  return Object.assign(Object.create(Object.getPrototypeOf(account)), account)
}

function slotBytesToHex(slotBytes32: Uint8Array): PrefixedHexString {
  if (slotBytes32.length === 32) {
    let upper = 0
    for (let i = 0; i < 31; i++) upper |= slotBytes32[i]!
    if (upper === 0) return SMALL_SLOT_HEX[slotBytes32[31]!]!
  }
  return bytesToHex(slotBytes32)
}

type UndoFrame = {
  accounts?: Map<PrefixedHexString, Account | undefined | typeof UNDO_ABSENT>
  code?: Map<PrefixedHexString, Uint8Array | typeof UNDO_ABSENT>
  storage?: Map<string, Uint8Array | typeof UNDO_ABSENT>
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
  private readonly _addrKeyCache = new Map<bigint, PrefixedHexString>()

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
    const addrId = bytesToBigInt(addressBytes)
    const cached = this._addrKeyCache.get(addrId)
    if (cached !== undefined) return cached
    const hex = bytesToHex(addressBytes)
    this._addrKeyCache.set(addrId, hex)
    if (this._addrKeyCache.size > ADDR_KEY_CACHE_MAX) {
      const oldest = this._addrKeyCache.keys().next().value as bigint
      this._addrKeyCache.delete(oldest)
    }
    return hex
  }

  private storageKey(addressBytes: Uint8Array, slotBytes32: Uint8Array): string {
    return `${this.accountKey(addressBytes)}_${slotBytesToHex(slotBytes32)}`
  }

  private snapshotAccount(key: PrefixedHexString): void {
    const frame = this._undoStack[this._undoStack.length - 1]
    if (frame === undefined) return
    let map = frame.accounts
    if (map === undefined) {
      map = new Map()
      frame.accounts = map
    } else if (map.has(key)) {
      return
    }
    const live = this.topAccountStack()
    if (live.has(key)) {
      map.set(key, live.get(key))
    } else {
      map.set(key, UNDO_ABSENT)
    }
  }

  private snapshotCode(key: PrefixedHexString): void {
    const frame = this._undoStack[this._undoStack.length - 1]
    if (frame === undefined) return
    let map = frame.code
    if (map === undefined) {
      map = new Map()
      frame.code = map
    } else if (map.has(key)) {
      return
    }
    const live = this.topCodeStack()
    if (live.has(key)) {
      map.set(key, live.get(key)!)
    } else {
      map.set(key, UNDO_ABSENT)
    }
  }

  private snapshotStorage(key: string): void {
    const frame = this._undoStack[this._undoStack.length - 1]
    if (frame === undefined) return
    let map = frame.storage
    if (map === undefined) {
      map = new Map()
      frame.storage = map
    } else if (map.has(key)) {
      return
    }
    const live = this.topStorageStack()
    if (live.has(key)) {
      map.set(key, live.get(key)!)
    } else {
      map.set(key, UNDO_ABSENT)
    }
  }

  private commitUndoStack(): void {
    if (this._undoStack.length === 0) return
    const frame = this._undoStack.pop()!
    const parent = this._undoStack[this._undoStack.length - 1]
    if (parent === undefined) return
    if (frame.accounts !== undefined) {
      const parentMap = (parent.accounts ??= new Map())
      for (const [k, v] of frame.accounts) {
        if (!parentMap.has(k)) parentMap.set(k, v)
      }
    }
    if (frame.code !== undefined) {
      const parentMap = (parent.code ??= new Map())
      for (const [k, v] of frame.code) {
        if (!parentMap.has(k)) parentMap.set(k, v)
      }
    }
    if (frame.storage !== undefined) {
      const parentMap = (parent.storage ??= new Map())
      for (const [k, v] of frame.storage) {
        if (!parentMap.has(k)) parentMap.set(k, v)
      }
    }
  }

  private revertUndoFrame(): void {
    const frame = this._undoStack.pop()
    if (frame === undefined) return
    if (frame.accounts !== undefined) {
      const accounts = this.topAccountStack()
      for (const [k, v] of frame.accounts) {
        if (v === UNDO_ABSENT) accounts.delete(k)
        else accounts.set(k, v)
      }
    }
    if (frame.code !== undefined) {
      const code = this.topCodeStack()
      for (const [k, v] of frame.code) {
        if (v === UNDO_ABSENT) code.delete(k)
        else code.set(k, v)
      }
    }
    if (frame.storage !== undefined) {
      const storage = this.topStorageStack()
      for (const [k, v] of frame.storage) {
        if (v === UNDO_ABSENT) storage.delete(k)
        else storage.set(k, v)
      }
    }
  }

  async getAccount(address: Address): Promise<Account | undefined> {
    const account = this.topAccountStack().get(address.toString())
    return account !== undefined ? cloneAccount(account) : undefined
  }

  async putAccount(address: Address, account?: Account | undefined): Promise<void> {
    const key = address.toString()
    this.snapshotAccount(key)
    this.topAccountStack().set(key, account !== undefined ? cloneAccount(account) : undefined)
  }

  async deleteAccount(address: Address): Promise<void> {
    const key = address.toString()
    this.snapshotAccount(key)
    this.topAccountStack().set(key, undefined)
    this.snapshotCode(key)
    this.topCodeStack().delete(key)
    await this.clearStorage(address)
  }

  async modifyAccountFields(address: Address, accountFields: AccountFields): Promise<void> {
    await modifyAccountFields(this, address, accountFields)
  }

  async getCode(address: Address): Promise<Uint8Array> {
    return this.topCodeStack().get(address.toString()) ?? EMPTY_STORAGE
  }

  async putCode(address: Address, value: Uint8Array): Promise<void> {
    const key = address.toString()
    this.snapshotCode(key)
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
    return (
      this.topStorageStack().get(`${address.toString()}_${slotBytesToHex(key)}`) ?? EMPTY_STORAGE
    )
  }

  async putStorage(address: Address, key: Uint8Array, value: Uint8Array): Promise<void> {
    const sk = `${address.toString()}_${slotBytesToHex(key)}`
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
    this._undoStack.push({})
  }
  async commit(): Promise<void> {
    this.commitUndoStack()
  }

  async revert(): Promise<void> {
    this.revertUndoFrame()
  }

  /** No-op: {@link SimpleStateManager} keeps state in memory maps only. */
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
        accounts: frame.accounts !== undefined ? new Map(frame.accounts) : undefined,
        code: frame.code !== undefined ? new Map(frame.code) : undefined,
        storage: frame.storage !== undefined ? new Map(frame.storage) : undefined,
      })
    }
    return copy
  }

  /**
   * Apply an EIP-7928 BAL onto this state. See {@link consumeBAL}.
   * Do not pass `expectedStateRoot` — this manager does not implement state roots.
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
