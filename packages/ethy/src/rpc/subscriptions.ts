import { randomBytes } from 'node:crypto'
import { bytesToHex } from '@ethereumjs/util'

import { formatRpcBlock } from './formatBlock.ts'
import {
  type LogFilterSpec,
  matchingLogsFromBlock,
  removedLogsFromBlock,
  validateLogFilterObject,
} from './logFilter.ts'
import { quantityHex } from './quantities.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { EthyPhase } from '../spine/types.ts'
import type { StoredRpcBlock } from './blockWindowStore.ts'
import type { JsonRpcError } from './types.ts'

export const MAX_SUBS_PER_CLIENT = 16

export type SubscriptionNotify = (clientId: string, subscriptionId: string, result: unknown) => void

type SubRow = {
  clientId: string
  name: string
  logSpec?: LogFilterSpec
}

export type RpcSubscriptionHub = {
  subscribe(
    clientId: string,
    name: string,
    filter: unknown,
  ): { id: string } | { error: JsonRpcError }
  unsubscribe(clientId: string, id: string): boolean
  closeClient(clientId: string): void
  onNewHead(stored: StoredRpcBlock): void
  onReorg(removed: readonly StoredRpcBlock[]): void
  onPendingTx(hash: string): void
  onPhase(phase: EthyPhase): void
  activeCount(): number
}

export type CreateSubscriptionHubOpts = {
  chain: ChainConfig
  hardfork: string | (() => string)
  notify: SubscriptionNotify
  randomBytesFn?: (n: number) => Uint8Array
  localVerifiedBlockFn?: () => bigint | undefined
  bestPeerHeadFn?: () => bigint | undefined
  pivotBlockFn?: () => bigint | undefined
}

function liveHardfork(hf: string | (() => string)): string {
  return typeof hf === 'function' ? hf() : hf
}

function newHeadPayload(
  stored: StoredRpcBlock,
  chain: ChainConfig,
  hardfork: string,
): Record<string, unknown> | null {
  const block = formatRpcBlock(stored, chain, hardfork, false)
  if (block === null) return null
  const { transactions: _t, uncles: _u, ...head } = block
  return head
}

function syncingPayload(
  phase: EthyPhase,
  localBlock: bigint | undefined,
  bestPeer: bigint | undefined,
  pivot: bigint | undefined,
): false | Record<string, string> {
  if (phase === 'HEAD_FOLLOWING') return false
  const current = localBlock ?? 0n
  const highest = bestPeer ?? current
  const starting = pivot ?? 0n
  return {
    startingBlock: quantityHex(starting),
    currentBlock: quantityHex(current),
    highestBlock: quantityHex(highest),
  }
}

export function createRpcSubscriptionHub(opts: CreateSubscriptionHubOpts): RpcSubscriptionHub {
  const randomFn = opts.randomBytesFn ?? randomBytes
  const subs = new Map<string, SubRow>()
  let lastSyncingBody = ''

  const notifySubs = (name: string, result: unknown, logMatcher?: (row: SubRow) => boolean) => {
    for (const [id, row] of subs) {
      if (row.name !== name) continue
      if (logMatcher !== undefined && !logMatcher(row)) continue
      opts.notify(row.clientId, id, result)
    }
  }

  const subsForClient = (clientId: string) => {
    let n = 0
    for (const row of subs.values()) if (row.clientId === clientId) n++
    return n
  }

  return {
    subscribe(clientId, name, filter) {
      if (subsForClient(clientId) >= MAX_SUBS_PER_CLIENT) {
        return { error: { code: -32000, message: 'Too many subscriptions on this connection' } }
      }
      let logSpec: LogFilterSpec | undefined
      if (name === 'logs') {
        const v = validateLogFilterObject(filter ?? {})
        if ('error' in v) return { error: v.error }
        logSpec = v.spec
      } else if (name !== 'newHeads' && name !== 'newPendingTransactions' && name !== 'syncing') {
        return { error: { code: -32602, message: `Unknown subscription ${name}` } }
      }
      const id = bytesToHex(randomFn(16))
      subs.set(id, { clientId, name, logSpec })
      return { id }
    },
    unsubscribe(clientId, id) {
      const row = subs.get(id)
      if (row === undefined || row.clientId !== clientId) return false
      subs.delete(id)
      return true
    },
    closeClient(clientId) {
      for (const [id, row] of subs) {
        if (row.clientId === clientId) subs.delete(id)
      }
    },
    onNewHead(stored) {
      const hf = liveHardfork(opts.hardfork)
      const head = newHeadPayload(stored, opts.chain, hf)
      if (head !== null) {
        notifySubs('newHeads', head)
      }
      for (const [id, row] of subs) {
        if (row.name !== 'logs' || row.logSpec === undefined) continue
        for (const log of matchingLogsFromBlock(stored, opts.chain, hf, row.logSpec)) {
          opts.notify(row.clientId, id, log)
        }
      }
    },
    onReorg(removed) {
      const hf = liveHardfork(opts.hardfork)
      for (const stored of removed) {
        for (const [id, row] of subs) {
          if (row.name !== 'logs' || row.logSpec === undefined) continue
          for (const log of removedLogsFromBlock(stored, opts.chain, hf, row.logSpec)) {
            opts.notify(row.clientId, id, log)
          }
        }
      }
    },
    onPendingTx(hash) {
      notifySubs('newPendingTransactions', hash)
    },
    onPhase(phase) {
      const localFn = opts.localVerifiedBlockFn ?? (() => undefined)
      const payload = syncingPayload(
        phase,
        localFn(),
        opts.bestPeerHeadFn?.(),
        opts.pivotBlockFn?.(),
      )
      const json = JSON.stringify(payload)
      if (json === lastSyncingBody) return
      lastSyncingBody = json
      notifySubs('syncing', payload)
    },
    activeCount() {
      return subs.size
    },
  }
}
