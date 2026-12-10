import type { ChainConfig } from '@ethereumjs/common'

import type { StoredRpcBlock } from './blockWindowStore.ts'
import { type RpcLog, collectLogsFromBlock } from './formatReceipt.ts'

export const MAX_LOG_FILTER_ADDRESSES = 64
export const MAX_LOG_FILTER_TOPIC_POSITIONS = 4
export const MAX_LOG_FILTER_TOPIC_RULES = 128

export type LogFilterSpec = {
  address?: string | string[]
  topics?: unknown[]
}

export type JsonRpcError = { code: number; message: string }

function topicRuleMatches(rule: unknown, logTopic: string | undefined): boolean {
  if (rule === null) return true
  const norm = (s: string) => s.toLowerCase()
  if (typeof rule === 'string') {
    return logTopic !== undefined && norm(logTopic) === norm(rule)
  }
  if (Array.isArray(rule)) {
    return rule.some(
      (t) => typeof t === 'string' && logTopic !== undefined && norm(t) === norm(logTopic),
    )
  }
  return false
}

export function validateLogFilterObject(
  filter: unknown,
): { spec: LogFilterSpec } | { error: JsonRpcError } {
  if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) {
    return { error: { code: -32602, message: 'Invalid filter object' } }
  }
  const f = filter as Record<string, unknown>
  if (Array.isArray(f.address) && f.address.length > MAX_LOG_FILTER_ADDRESSES) {
    return {
      error: {
        code: -32602,
        message: `Too many addresses (max ${MAX_LOG_FILTER_ADDRESSES})`,
      },
    }
  }
  if (typeof f.address === 'string' && f.address.length === 0) {
    return { error: { code: -32602, message: 'Invalid address' } }
  }
  if (Array.isArray(f.topics)) {
    if (f.topics.length > MAX_LOG_FILTER_TOPIC_POSITIONS) {
      return {
        error: { code: -32602, message: 'Too many topic positions (max 4)' },
      }
    }
    for (const rule of f.topics) {
      if (Array.isArray(rule) && rule.length > MAX_LOG_FILTER_TOPIC_RULES) {
        return {
          error: {
            code: -32602,
            message: `Too many topic rules (max ${MAX_LOG_FILTER_TOPIC_RULES})`,
          },
        }
      }
    }
  }
  const spec: LogFilterSpec = {}
  if (typeof f.address === 'string') spec.address = f.address
  else if (Array.isArray(f.address)) spec.address = f.address.map(String)
  if (Array.isArray(f.topics)) spec.topics = f.topics
  return { spec }
}

export function logMatchesFilter(log: RpcLog, spec: LogFilterSpec): boolean {
  if (spec.address !== undefined) {
    const want = spec.address
    if (Array.isArray(want)) {
      if (!want.map((a) => a.toLowerCase()).includes(log.address.toLowerCase())) return false
    } else if (log.address.toLowerCase() !== want.toLowerCase()) {
      return false
    }
  }
  if (spec.topics !== undefined && spec.topics.length > 0) {
    for (let i = 0; i < spec.topics.length; i++) {
      if (!topicRuleMatches(spec.topics[i], log.topics[i])) return false
    }
  }
  return true
}

export function matchingLogsFromBlock(
  stored: StoredRpcBlock,
  chain: ChainConfig,
  hardfork: string,
  spec: LogFilterSpec,
): RpcLog[] {
  const out: RpcLog[] = []
  for (const log of collectLogsFromBlock(stored, chain, hardfork)) {
    if (logMatchesFilter(log, spec)) out.push(log)
  }
  return out
}

export function removedLogsFromBlock(
  stored: StoredRpcBlock,
  chain: ChainConfig,
  hardfork: string,
  spec: LogFilterSpec,
): RpcLog[] {
  return matchingLogsFromBlock(stored, chain, hardfork, spec).map((log) => ({
    ...log,
    removed: true,
  }))
}
