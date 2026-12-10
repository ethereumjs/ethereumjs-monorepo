import {
  type LogFilterSpec,
  matchingLogsFromBlock,
  removedLogsFromBlock,
  validateLogFilterObject,
} from './logFilter.ts'
import { dataHex } from './quantities.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { StoredRpcBlock } from './blockWindowStore.ts'
import type { RpcLog } from './formatReceipt.ts'
import type { JsonRpcError } from './types.ts'

export const MAX_FILTERS = 128
export const FILTER_TTL_MS = 5 * 60_000
export const MAX_FILTER_EVENTS = 2_048
const FILTER_SWEEP_MS = 60_000

type FilterKind = 'block' | 'pending' | 'log'

type FilterRow = {
  kind: FilterKind
  logSpec?: LogFilterSpec
  changes: unknown[]
  lastPollAt: number
}

export type RpcFilterHub = {
  newBlockFilter(): { id: string } | { error: JsonRpcError }
  newPendingTransactionFilter(): { id: string } | { error: JsonRpcError }
  newLogFilter(filter: unknown): { id: string } | { error: JsonRpcError }
  getChanges(id: string, nowMs: number): { result: unknown } | { error: JsonRpcError }
  getLogs(id: string): { result: unknown } | { error: JsonRpcError }
  uninstall(id: string): boolean
  onNewHead(stored: StoredRpcBlock): void
  onReorg(removed: readonly StoredRpcBlock[]): void
  onPendingTx(hash: string): void
  stop(): void
  activeCount(): number
}

export type CreateFilterHubOpts = {
  chain: ChainConfig
  hardfork: string | (() => string)
  collectWindowLogs: (spec: LogFilterSpec) => RpcLog[]
}

function liveHardfork(hf: string | (() => string)): string {
  return typeof hf === 'function' ? hf() : hf
}

function quantityId(n: number): string {
  return `0x${n.toString(16)}`
}

function queueEvent(row: FilterRow, ev: unknown) {
  row.changes.push(ev)
  if (row.changes.length > MAX_FILTER_EVENTS) {
    row.changes.shift()
  }
}

export function createRpcFilterHub(opts: CreateFilterHubOpts): RpcFilterHub {
  const filters = new Map<string, FilterRow>()
  let nextId = 1

  const sweep = (nowMs: number) => {
    for (const [id, row] of filters) {
      if (nowMs - row.lastPollAt > FILTER_TTL_MS) filters.delete(id)
    }
  }

  const sweepTimer = setInterval(() => sweep(Date.now()), FILTER_SWEEP_MS)
  sweepTimer.unref?.()

  const allocId = (): string | { error: JsonRpcError } => {
    if (filters.size >= MAX_FILTERS) {
      return { error: { code: -32000, message: 'Too many filters' } }
    }
    const id = quantityId(nextId++)
    return id
  }

  return {
    newBlockFilter() {
      const id = allocId()
      if (typeof id !== 'string') return id
      filters.set(id, {
        kind: 'block',
        changes: [],
        lastPollAt: Date.now(),
      })
      return { id }
    },
    newPendingTransactionFilter() {
      const id = allocId()
      if (typeof id !== 'string') return id
      filters.set(id, {
        kind: 'pending',
        changes: [],
        lastPollAt: Date.now(),
      })
      return { id }
    },
    newLogFilter(filter) {
      const v = validateLogFilterObject(filter)
      if ('error' in v) return { error: v.error }
      const id = allocId()
      if (typeof id !== 'string') return id
      filters.set(id, {
        kind: 'log',
        logSpec: v.spec,
        changes: [],
        lastPollAt: Date.now(),
      })
      return { id }
    },
    getChanges(id, nowMs) {
      sweep(nowMs)
      const row = filters.get(id)
      if (row === undefined) return { error: { code: -32000, message: 'filter not found' } }
      row.lastPollAt = nowMs
      const out = [...row.changes]
      row.changes.length = 0
      return { result: out }
    },
    getLogs(id) {
      const row = filters.get(id)
      if (row === undefined) return { error: { code: -32000, message: 'filter not found' } }
      if (row.kind !== 'log' || row.logSpec === undefined) {
        return { error: { code: -32000, message: 'filter not found' } }
      }
      return { result: opts.collectWindowLogs(row.logSpec) }
    },
    uninstall(id) {
      return filters.delete(id)
    },
    onNewHead(stored) {
      const hf = liveHardfork(opts.hardfork)
      const hash = dataHex(stored.blockHash)
      for (const row of filters.values()) {
        if (row.kind === 'block') queueEvent(row, hash)
        if (row.kind === 'log' && row.logSpec !== undefined) {
          for (const log of matchingLogsFromBlock(stored, opts.chain, hf, row.logSpec)) {
            queueEvent(row, log)
          }
        }
      }
    },
    onReorg(removed) {
      const hf = liveHardfork(opts.hardfork)
      for (const stored of removed) {
        for (const row of filters.values()) {
          if (row.kind !== 'log' || row.logSpec === undefined) continue
          for (const log of removedLogsFromBlock(stored, opts.chain, hf, row.logSpec)) {
            queueEvent(row, log)
          }
        }
      }
    },
    onPendingTx(hash) {
      for (const row of filters.values()) {
        if (row.kind === 'pending') queueEvent(row, hash)
      }
    },
    stop() {
      clearInterval(sweepTimer)
      filters.clear()
    },
    activeCount() {
      return filters.size
    },
  }
}
