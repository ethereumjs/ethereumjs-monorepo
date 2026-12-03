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
      this.queueJournal({ t: 'acc', h: accountHashHex, b: null, e: epoch })
      return
    }
    if (binary.length !== BINARY_ACCOUNT_SIZE) return
    const copy = new Uint8Array(binary)
    this._accounts.set(accountHashHex, copy)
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
      this.queueJournal({ t: 'sto', k: storageKey, v: null, e: epoch })
      return
    }
    const copy = new Uint8Array(value)
    this._storage.set(storageKey, copy)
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

  pruneAccountsBeforeEpoch(_epoch: number): void {
    // Macro export truncation hook (WP-19): epoch-aware overlay drop lands with G:1,024 export.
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
      if (parsed.t === 'acc') {
        if (parsed.b === null) this._accounts.set(parsed.h, null)
        else {
          const bin = Buffer.from(parsed.b, 'hex')
          if (bin.length === BINARY_ACCOUNT_SIZE) this._accounts.set(parsed.h, new Uint8Array(bin))
        }
      } else if (parsed.t === 'sto') {
        if (parsed.v === null) this._storage.set(parsed.k, null)
        else this._storage.set(parsed.k, new Uint8Array(Buffer.from(parsed.v, 'hex')))
      }
    }
  }
}
