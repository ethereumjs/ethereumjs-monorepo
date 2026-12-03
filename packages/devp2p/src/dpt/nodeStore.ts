import { readFileSync, writeFileSync } from 'node:fs'

export const MAX_STORED_NODES = 512
export const DEFAULT_NODE_STORE_FLUSH_DEBOUNCE_MS = 2_000

export type StoredNode = {
  id: string
  address: string
  udpPort: number
  tcpPort?: number | null
  lastPong?: number
  failCount: number
  /** Verified EIP-2124 forkHash (e.g. `0x6c1d9423`) when saved under a chain-scoped Common. */
  forkHash?: string
}

export interface NodeStore {
  get(id: string): StoredNode | undefined
  put(node: StoredNode): void
  remove(id: string): void
  list(): StoredNode[]
  flush?(): void
}

function evictWorstStoredNode(map: Map<string, StoredNode>): void {
  let worstKey: string | undefined
  let worstFail = -1
  let worstPong = Number.POSITIVE_INFINITY
  for (const [key, entry] of map) {
    const fail = entry.failCount
    const pong = entry.lastPong ?? 0
    if (fail > worstFail || (fail === worstFail && pong < worstPong)) {
      worstFail = fail
      worstPong = pong
      worstKey = key
    }
  }
  if (worstKey !== undefined) {
    map.delete(worstKey)
  }
}

export class MemoryNodeStore implements NodeStore {
  private readonly _map = new Map<string, StoredNode>()
  private readonly _maxNodes: number

  constructor(maxNodes: number = MAX_STORED_NODES) {
    this._maxNodes = maxNodes
  }

  get(id: string): StoredNode | undefined {
    return this._map.get(id)
  }

  put(node: StoredNode): void {
    if (!this._map.has(node.id) && this._map.size >= this._maxNodes) {
      evictWorstStoredNode(this._map)
    }
    this._map.set(node.id, node)
  }

  remove(id: string): void {
    this._map.delete(id)
  }

  list(): StoredNode[] {
    return [...this._map.values()]
  }
}

/** Optional persistence for lab daemons (bounded, debounced JSON object keyed by node id). */
export class JSONNodeStore implements NodeStore {
  private readonly _path: string
  private readonly _memory: MemoryNodeStore
  private readonly _flushDebounceMs: number
  private _dirty = false
  private _flushTimer: ReturnType<typeof setTimeout> | undefined

  constructor(path: string, opts?: { maxNodes?: number; flushDebounceMs?: number }) {
    this._path = path
    const maxNodes = opts?.maxNodes ?? MAX_STORED_NODES
    this._flushDebounceMs = opts?.flushDebounceMs ?? DEFAULT_NODE_STORE_FLUSH_DEBOUNCE_MS
    this._memory = new MemoryNodeStore(maxNodes)
    try {
      const raw = readFileSync(path, 'utf8')
      const obj = JSON.parse(raw) as Record<string, StoredNode>
      const entries = Object.values(obj)
      const trimmed = entries.length > maxNodes
      entries.sort((a, b) => a.failCount - b.failCount || (b.lastPong ?? 0) - (a.lastPong ?? 0))
      for (const node of entries.slice(0, maxNodes)) {
        this._memory.put(node)
      }
      if (trimmed) {
        this._scheduleFlush()
      }
    } catch {
      // fresh store
    }
  }

  get(id: string): StoredNode | undefined {
    return this._memory.get(id)
  }

  put(node: StoredNode): void {
    this._memory.put(node)
    this._scheduleFlush()
  }

  remove(id: string): void {
    if (this._memory.get(id) === undefined) return
    this._memory.remove(id)
    this._scheduleFlush()
  }

  list(): StoredNode[] {
    return this._memory.list()
  }

  flush(): void {
    if (this._flushTimer !== undefined) {
      clearTimeout(this._flushTimer)
      this._flushTimer = undefined
    }
    if (!this._dirty) return
    this._dirty = false
    const obj: Record<string, StoredNode> = {}
    for (const node of this._memory.list()) {
      obj[node.id] = node
    }
    try {
      writeFileSync(this._path, JSON.stringify(obj, null, 0))
    } catch {
      // ignore transient disk flush errors on background persistence
    }
  }

  private _scheduleFlush(): void {
    this._dirty = true
    if (this._flushDebounceMs <= 0) {
      this.flush()
      return
    }
    if (this._flushTimer !== undefined) return
    this._flushTimer = setTimeout(() => {
      this._flushTimer = undefined
      this.flush()
    }, this._flushDebounceMs)
    this._flushTimer.unref?.()
  }
}
