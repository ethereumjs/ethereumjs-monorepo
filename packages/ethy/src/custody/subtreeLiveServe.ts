import {
  type Devp2pWorkerClient,
  EthyMessageCodes,
  type EthyWitnessServeThrottle,
  ServeGovernor,
  type WorkerPeerSnapshot,
  allowWitnessServe,
} from '@ethereumjs/devp2p'
import { RLP } from '@ethereumjs/rlp'
import { bigIntToUnpaddedBytes, bytesToUnprefixedHex, intToUnpaddedBytes } from '@ethereumjs/util'

import { peerIdToBytes } from '../net/pivotHeader.ts'

import { buildLiveWitnessGroup } from './subtreeProofServer.ts'

import type { EthySpine } from '../spine/types.ts'
import type { StatyMultiProofGroup } from '../staty/multiProofVerify.ts'
import type { StateRootRing } from '../sync/stateRootRing.ts'
import type { SubtreeCustodyRegistry } from './subtreeCustodyRegistry.ts'
import type { WitnessBuildQuery } from './subtreeProofServer.ts'

const MAX_WITNESS_RESPONSE_BYTES = 512 * 1024
const MAX_LIVE_WITNESS_IN_FLIGHT = 4
const MAX_LIVE_WITNESS_QUEUE = 64
const MAX_WITNESS_THROTTLE_PEERS = 1024

const liveWitnessServeGovernor = new ServeGovernor()
const liveWitnessThrottles = new Map<string, EthyWitnessServeThrottle>()
let liveWitnessInFlight = 0
const liveWitnessWaiters: Array<() => void> = []

function scheduleLiveWitness(task: () => Promise<void>): void {
  const run = (): void => {
    liveWitnessInFlight += 1
    void task().finally(() => {
      liveWitnessInFlight -= 1
      const next = liveWitnessWaiters.shift()
      if (next !== undefined) next()
    })
  }
  if (liveWitnessInFlight < MAX_LIVE_WITNESS_IN_FLIGHT) run()
  else if (liveWitnessWaiters.length < MAX_LIVE_WITNESS_QUEUE) liveWitnessWaiters.push(run)
}

export function resetLiveWitnessServeLaneForTests(): void {
  liveWitnessThrottles.clear()
  liveWitnessInFlight = 0
  liveWitnessWaiters.length = 0
}

function fieldToBigInt(field: unknown): bigint | undefined {
  if (typeof field === 'bigint') return field
  if (field instanceof Uint8Array) {
    if (field.length === 0) return 0n
    let v = 0n
    for (const b of field) v = (v << 8n) + BigInt(b)
    return v
  }
  return undefined
}

function accountBucket(accountHash: Uint8Array): number {
  return accountHash[0]! >> 4
}

export function parseWitnessQueries(decoded: unknown):
  | {
      reqId: bigint
      minAnchor: bigint
      maxBytes: number
      queries: WitnessBuildQuery[]
    }
  | undefined {
  if (!Array.isArray(decoded) || decoded.length < 4) return undefined
  const reqId = fieldToBigInt(decoded[0])
  const minAnchor = fieldToBigInt(decoded[1])
  const rawMaxBytes = fieldToBigInt(decoded[2])
  const rawQueries = decoded[3]
  if (reqId === undefined || minAnchor === undefined || rawMaxBytes === undefined) return undefined
  if (!Array.isArray(rawQueries)) return undefined
  const maxBytes =
    rawMaxBytes <= 0n
      ? MAX_WITNESS_RESPONSE_BYTES
      : Number(
          rawMaxBytes > BigInt(MAX_WITNESS_RESPONSE_BYTES)
            ? BigInt(MAX_WITNESS_RESPONSE_BYTES)
            : rawMaxBytes,
        )
  const queries: WitnessBuildQuery[] = []
  for (const row of rawQueries) {
    if (!Array.isArray(row) || row.length < 1) continue
    const acct = row[0]
    if (!(acct instanceof Uint8Array) || acct.length !== 32) continue
    const slots: Uint8Array[] = []
    if (Array.isArray(row[1])) {
      for (const s of row[1]) {
        if (s instanceof Uint8Array && s.length === 32) slots.push(s)
      }
    }
    queries.push({ accountHash: acct, slotHashes: slots })
  }
  return { reqId, minAnchor, maxBytes, queries }
}

function cacheLiveWitnessGroup(
  client: Devp2pWorkerClient | undefined,
  anchorBlock: bigint,
  anchorStateRoot: Uint8Array,
  group: StatyMultiProofGroup,
): void {
  if (client === undefined || typeof client.putEthyWitness !== 'function') return
  const slotsByAccount = new Map<
    string,
    Array<{ slotHash: Uint8Array; slotValOrEmpty: Uint8Array }>
  >()
  for (const s of group.slots) {
    const key = bytesToUnprefixedHex(s.accountHash)
    let list = slotsByAccount.get(key)
    if (list === undefined) {
      list = []
      slotsByAccount.set(key, list)
    }
    list.push({ slotHash: s.slotHash, slotValOrEmpty: s.slotValOrEmpty })
  }
  for (const a of group.accounts) {
    const slots = slotsByAccount.get(bytesToUnprefixedHex(a.accountHash)) ?? []
    try {
      client.putEthyWitness({
        accountHash: a.accountHash,
        anchorBlock,
        anchorStateRoot,
        accountRlpOrEmpty: a.accountRlpOrEmpty,
        slots,
        proofNodes: group.proofNodes,
      })
    } catch {
      // Best-effort witness cache for worker re-serve.
    }
  }
}

/** Publish local `h_b` into the worker subtree book (`0x0d` / `0x0e` serve path). */
export function publishLocalSubtreeRoots(
  client: Devp2pWorkerClient,
  registry: SubtreeCustodyRegistry,
  anchorBlock: bigint,
): void {
  const entries = registry.localSubtreeGossipEntries(anchorBlock)
  if (entries.length === 0) return
  if (typeof client.putEthySubtreeRoots === 'function') {
    client.putEthySubtreeRoots(anchorBlock, entries)
  }
}

/** Main-thread `0x0b` → `0x0c` for armed custody buckets (WP-16f). */
export async function answerLiveGetStateWitness(
  registry: SubtreeCustodyRegistry,
  _spine: EthySpine,
  decoded: unknown,
  client?: Devp2pWorkerClient,
): Promise<Uint8Array | undefined> {
  const parsed = parseWitnessQueries(decoded)
  if (parsed === undefined) return undefined
  const anchorRec = registry.latestVerifiedAnchorAtOrAbove(parsed.minAnchor)
  if (anchorRec === undefined) {
    return RLP.encode([bigIntToUnpaddedBytes(parsed.reqId), []] as never)
  }
  const anchor = anchorRec.anchorBlock

  const groups: unknown[] = []
  const byBucket = new Map<number, WitnessBuildQuery[]>()
  const mask = registry.trieBucketsBitmask()
  for (const q of parsed.queries) {
    const b = accountBucket(q.accountHash)
    if ((mask & (1 << b)) === 0) continue
    const list = byBucket.get(b) ?? []
    list.push(q)
    byBucket.set(b, list)
  }

  for (const [b, qs] of byBucket) {
    const trie = registry.trie(b)
    if (trie === undefined) continue
    const group = await buildLiveWitnessGroup({
      anchorBlock: anchor,
      anchorStateRoot: anchorRec.stateRoot,
      rootNodeRlp: anchorRec.rootNodeRlp,
      trie,
      armed: true,
      anchorId: anchor,
      maxBytes: parsed.maxBytes,
      queries: qs,
    })
    if (group === undefined) continue
    cacheLiveWitnessGroup(client, anchor, anchorRec.stateRoot, group)
    const wireAccounts = group.accounts.map((a) => [a.accountHash, a.accountRlpOrEmpty])
    const wireSlots = group.slots.map((s) => [s.accountHash, s.slotHash, s.slotValOrEmpty])
    groups.push([
      bigIntToUnpaddedBytes(anchor),
      anchorRec.stateRoot,
      wireAccounts,
      wireSlots,
      group.proofNodes,
    ])
  }

  return RLP.encode([bigIntToUnpaddedBytes(parsed.reqId), groups] as never)
}

export function handleInboundLiveGetStateWitness(
  client: Devp2pWorkerClient,
  peerIdHex: string,
  payload: Uint8Array,
  registry: SubtreeCustodyRegistry,
  spine: EthySpine,
  peerIdToBytes: (hex: string) => Uint8Array,
  remoteBucketsBitmask: number,
): void {
  const peerKey = peerIdHex.toLowerCase()
  let throttle = liveWitnessThrottles.get(peerKey)
  if (throttle === undefined) {
    while (liveWitnessThrottles.size >= MAX_WITNESS_THROTTLE_PEERS) {
      const oldestPeer = liveWitnessThrottles.keys().next().value as string | undefined
      if (oldestPeer === undefined) break
      liveWitnessThrottles.delete(oldestPeer)
    }
    throttle = { windowStartMs: 0, count: 0 }
    liveWitnessThrottles.set(peerKey, throttle)
  } else {
    liveWitnessThrottles.delete(peerKey)
    liveWitnessThrottles.set(peerKey, throttle)
  }
  if (!allowWitnessServe(remoteBucketsBitmask, throttle)) return

  let decoded: unknown
  try {
    decoded = RLP.decode(payload)
  } catch {
    return
  }
  const parsed = parseWitnessQueries(decoded)
  if (parsed === undefined) return
  const allowed = liveWitnessServeGovernor.bytesAllowed(peerKey, false)
  const cappedMax = Math.min(parsed.maxBytes, allowed)
  if (cappedMax <= 0) {
    const empty = RLP.encode([bigIntToUnpaddedBytes(parsed.reqId), []] as never)
    client.sendEthyMessage(peerIdToBytes(peerIdHex), EthyMessageCodes.STATE_WITNESS, empty)
    return
  }
  const cappedDecoded: unknown = [
    bigIntToUnpaddedBytes(parsed.reqId),
    bigIntToUnpaddedBytes(parsed.minAnchor),
    intToUnpaddedBytes(cappedMax),
    parsed.queries.map((q) => [q.accountHash, q.slotHashes]),
  ]

  scheduleLiveWitness(async () => {
    const reply = await answerLiveGetStateWitness(registry, spine, cappedDecoded, client)
    if (reply === undefined) return
    liveWitnessServeGovernor.record(peerKey, reply.length)
    client.sendEthyMessage(peerIdToBytes(peerIdHex), EthyMessageCodes.STATE_WITNESS, reply)
  })
}

export function anchorBlockFromSubtreeGossip(payload: Uint8Array): bigint | undefined {
  let decoded: unknown
  try {
    decoded = RLP.decode(payload)
  } catch {
    return undefined
  }
  if (!Array.isArray(decoded) || decoded.length < 2) return undefined
  return fieldToBigInt(decoded[1])
}

export async function reactiveVerifyAnchorFromGossip(
  registry: SubtreeCustodyRegistry,
  ring: StateRootRing,
  payload: Uint8Array,
): Promise<void> {
  const anchor = anchorBlockFromSubtreeGossip(payload)
  if (anchor === undefined || anchor === 0n) return
  const root = ring.stateRootAt(Number(anchor))
  if (root === undefined) return
  await registry.verifyAnchor(anchor, root)
}

const pendingPullTimers = new Map<string, ReturnType<typeof setTimeout>>()
let pullReqSeq = 1n

export function clearPendingSubtreePullTimers(): void {
  for (const timer of pendingPullTimers.values()) {
    clearTimeout(timer)
  }
  pendingPullTimers.clear()
}

export function scheduleSubtreeRootsPull(
  client: Devp2pWorkerClient,
  registry: SubtreeCustodyRegistry,
  anchorBlock: bigint,
  peers: WorkerPeerSnapshot[],
  jitterMs = 1500,
): void {
  const key = anchorBlock.toString()
  if (pendingPullTimers.has(key)) return
  const initialMissing = registry.missingCustodyBucketsAtAnchor(anchorBlock)
  if (initialMissing === 0) return
  const timer = setTimeout(
    () => {
      pendingPullTimers.delete(key)
      let remaining = registry.missingCustodyBucketsAtAnchor(anchorBlock)
      if (remaining === 0) return
      let sent = 0
      for (const peer of peers) {
        if (remaining === 0 || sent >= 3) break
        const claimed = peer.ethyStatus?.trieBucketsBitmask
        if (claimed === undefined) continue
        const peerMask = Number.parseInt(claimed, 16)
        const askMask = peerMask & remaining
        if (askMask === 0) continue
        const reqId = pullReqSeq++
        const payload = RLP.encode([
          bigIntToUnpaddedBytes(reqId),
          bigIntToUnpaddedBytes(anchorBlock),
          intToUnpaddedBytes(askMask),
        ] as never)
        client.sendEthyMessage(peerIdToBytes(peer.id), EthyMessageCodes.GET_SUBTREE_ROOTS, payload)
        remaining &= ~askMask
        sent++
      }
    },
    jitterMs + Math.floor(Math.random() * 1500),
  )
  timer.unref?.()
  pendingPullTimers.set(key, timer)
}

export function noteInboundSubtreeRootsGossip(
  registry: SubtreeCustodyRegistry,
  peerIdHex: string,
  payload: Uint8Array,
): void {
  let decoded: unknown
  try {
    decoded = RLP.decode(payload)
  } catch {
    return
  }
  if (!Array.isArray(decoded) || decoded.length < 3) return
  const anchor = fieldToBigInt(decoded[1])
  const entries = decoded[2]
  if (anchor === undefined || !Array.isArray(entries)) return
  for (const row of entries) {
    if (!Array.isArray(row) || row.length < 2) continue
    const bField = row[0]
    const hash = row[1]
    // Canonical DevP2P RLP encodes bucket 0 as empty Uint8Array (0x80).
    let bucket: number | undefined
    if (bField instanceof Uint8Array) {
      if (bField.length === 0) bucket = 0
      else if (bField.length === 1) bucket = bField[0]!
    } else if (typeof bField === 'number') {
      bucket = bField
    }
    if (bucket === undefined || bucket < 0 || bucket > 15) continue
    if (!(hash instanceof Uint8Array)) continue
    if (hash.length !== 32 && hash.length !== 0) continue
    registry.notePeerSubtreeRoot(anchor, bucket, peerIdHex, hash)
  }
}

export function armLiveProofTransport(
  client: Devp2pWorkerClient,
  registry: SubtreeCustodyRegistry,
): void {
  if (registry.trieBucketsBitmask() !== 0) {
    client.setEthyLiveProofMode(true)
  } else {
    client.setEthyLiveProofMode(false)
  }
}
