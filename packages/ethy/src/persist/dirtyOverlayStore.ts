import fs from 'node:fs'
import path from 'node:path'

import { BINARY_ACCOUNT_SIZE } from '@ethereumjs/util'

type JournalLine =
  | { t: 'acc'; h: string; b: string | null; e: number }
  | { t: 'sto'; k: string; v: string | null; e: number }

const FLUSH_EVERY_LINES = 16

/** In-memory dirty overlay keyed by account hash hex and `accountHex:slotHex` storage keys. */
export class DirtyOverlayStore {
  private readonly _accounts = new Map<string, Uint8Array | null>()
  private readonly _storage = new Map<string, Uint8Array | null>()
  private readonly _accountEpoch = new Map<string, number>()
  private readonly _storageEpoch = new Map<string, number>()
  private readonly journalPath?: string
  private readonly pendingLines: string[] = []

  constructor(journalPath?: string) {
    this.journalPath = journalPath
    if (journalPath !== undefined && fs.existsSync(journalPath)) {
      this.loadJournal(journalPath)
    }
  }

  putAccount(accountHashHex: string, binary: Uint8Array | undefined, epoch: number): void {
    if (binary === undefined) {
      this._accounts.set(accountHashHex, null)
      this._accountEpoch.set(accountHashHex, epoch)
      this.queueJournal({ t: 'acc', h: accountHashHex, b: null, e: epoch })
      return
    }
    if (binary.length !== BINARY_ACCOUNT_SIZE) return
    const copy = new Uint8Array(binary)
    this._accounts.set(accountHashHex, copy)
    this._accountEpoch.set(accountHashHex, epoch)
    this.queueJournal({
      t: 'acc',
      h: accountHashHex,
      b: Buffer.from(copy).toString('hex'),
      e: epoch,
    })
  }

  putStorage(storageKey: string, value: Uint8Array | undefined, epoch: number): void {
    if (value === undefined || value.length === 0) {
      this._storage.set(storageKey, null)
      this._storageEpoch.set(storageKey, epoch)
      this.queueJournal({ t: 'sto', k: storageKey, v: null, e: epoch })
      return
    }
    const copy = new Uint8Array(value)
    this._storage.set(storageKey, copy)
    this._storageEpoch.set(storageKey, epoch)
    this.queueJournal({
      t: 'sto',
      k: storageKey,
      v: Buffer.from(copy).toString('hex'),
      e: epoch,
    })
  }

  getAccount(accountHashHex: string): Uint8Array | undefined | 'tombstone' {
    if (!this._accounts.has(accountHashHex)) return undefined
    const row = this._accounts.get(accountHashHex)
    if (row === null) return 'tombstone'
    return row
  }

  getStorage(storageKey: string): Uint8Array | undefined | 'tombstone' {
    if (!this._storage.has(storageKey)) return undefined
    const row = this._storage.get(storageKey)
    if (row === null) return 'tombstone'
    return row
  }

  /** Drop overlay rows at or below the macro slab block (after successful G export). */
  pruneAccountsBeforeEpoch(maxInclusiveEpoch: number): void {
    for (const [key, epoch] of this._accountEpoch) {
      if (epoch <= maxInclusiveEpoch) {
        this._accounts.delete(key)
        this._accountEpoch.delete(key)
      }
    }
    for (const [key, epoch] of this._storageEpoch) {
      if (epoch <= maxInclusiveEpoch) {
        this._storage.delete(key)
        this._storageEpoch.delete(key)
      }
    }
    if (this.journalPath !== undefined) {
      this.rewriteJournal()
    }
  }

  flushJournal(): void {
    if (this.journalPath === undefined || this.pendingLines.length === 0) return
    fs.mkdirSync(path.dirname(this.journalPath), { recursive: true })
    fs.appendFileSync(this.journalPath, this.pendingLines.join(''))
    this.pendingLines.length = 0
  }

  private queueJournal(line: JournalLine): void {
    if (this.journalPath === undefined) return
    this.pendingLines.push(`${JSON.stringify(line)}\n`)
    if (this.pendingLines.length >= FLUSH_EVERY_LINES) this.flushJournal()
  }

  private loadJournal(filePath: string): void {
    const raw = fs.readFileSync(filePath, 'utf8')
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (trimmed.length === 0) continue
      let parsed: JournalLine
      try {
        parsed = JSON.parse(trimmed) as JournalLine
      } catch {
        continue
      }
      const epoch = parsed.e ?? 0
      if (parsed.t === 'acc') {
        this._accountEpoch.set(parsed.h, epoch)
        if (parsed.b === null) this._accounts.set(parsed.h, null)
        else {
          const bin = Buffer.from(parsed.b, 'hex')
          if (bin.length === BINARY_ACCOUNT_SIZE) this._accounts.set(parsed.h, new Uint8Array(bin))
        }
      } else if (parsed.t === 'sto') {
        this._storageEpoch.set(parsed.k, epoch)
        if (parsed.v === null) this._storage.set(parsed.k, null)
        else this._storage.set(parsed.k, new Uint8Array(Buffer.from(parsed.v, 'hex')))
      }
    }
  }

  private rewriteJournal(): void {
    if (this.journalPath === undefined) return
    const lines: string[] = []
    for (const [h, epoch] of this._accountEpoch) {
      const row = this._accounts.get(h)
      if (row === undefined) continue
      lines.push(
        JSON.stringify({
          t: 'acc',
          h,
          b: row === null ? null : Buffer.from(row).toString('hex'),
          e: epoch,
        }),
      )
    }
    for (const [k, epoch] of this._storageEpoch) {
      const row = this._storage.get(k)
      if (row === undefined) continue
      lines.push(
        JSON.stringify({
          t: 'sto',
          k,
          v: row === null ? null : Buffer.from(row).toString('hex'),
          e: epoch,
        }),
      )
    }
    fs.mkdirSync(path.dirname(this.journalPath), { recursive: true })
    const tmpPath = `${this.journalPath}.tmp.${process.pid}`
    fs.writeFileSync(tmpPath, lines.length > 0 ? `${lines.map((l) => `${l}\n`).join('')}` : '')
    fs.renameSync(tmpPath, this.journalPath)
    this.pendingLines.length = 0
  }
}
