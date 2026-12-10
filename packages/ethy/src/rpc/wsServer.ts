import type * as http from 'node:http'
import type { Duplex } from 'node:stream'

import { type RpcSecurityConfig, corsOriginAllowed, hostAllowed } from './security.ts'
import type { RpcSubscriptionHub } from './subscriptions.ts'
import type { JsonRpcResponse } from './types.ts'
import {
  type WsParserState,
  createWsParserState,
  encodeServerCloseFrame,
  encodeServerPingFrame,
  encodeServerPongFrame,
  encodeServerTextFrame,
  pushWsBytes,
  secWebSocketAccept,
} from './wsCodec.ts'

export const MAX_WS_CLIENTS = 32
export const MAX_WS_QUEUE_BYTES = 1_048_576
export const WS_PING_INTERVAL_MS = 25_000
export const WS_IDLE_CLOSE_MS = 60_000
const BODY_MAX_BYTES = 1_048_576
const BATCH_MAX = 64

export type WsRpcDispatch = (rawBody: unknown) => Promise<JsonRpcResponse | JsonRpcResponse[]>

export type AttachWebSocketRpcOpts = {
  enabled: boolean
  security: RpcSecurityConfig
  dispatch: WsRpcDispatch
  subscriptions: RpcSubscriptionHub
  onClientCount?: (count: number) => void
}

type WsClient = {
  id: string
  socket: Duplex
  parser: WsParserState
  queueBytes: number
  lastActivityMs: number
}

let nextClientSeq = 1

function writeHttpAndDestroy(socket: Duplex, statusLine: string): void {
  socket.write(`${statusLine}\r\nConnection: close\r\n\r\n`)
  socket.destroy()
}

function headerValue(headers: http.IncomingHttpHeaders, name: string): string | undefined {
  const raw = headers[name]
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) return raw[0]
  return undefined
}

function connectionHasUpgrade(raw: string | undefined): boolean {
  if (raw === undefined) return false
  return raw.toLowerCase().includes('upgrade')
}

function closeClient(clients: Map<string, WsClient>, id: string, code: number) {
  const c = clients.get(id)
  if (c === undefined) return
  try {
    c.socket.write(encodeServerCloseFrame(code))
  } catch {
    // ignore
  }
  c.socket.destroy()
  clients.delete(id)
}

export function attachWebSocketRpc(
  server: http.Server,
  opts: AttachWebSocketRpcOpts,
): { stop: () => void; sendToClient: (clientId: string, obj: unknown) => void } {
  const clients = new Map<string, WsClient>()
  const senders = new Map<string, (obj: unknown) => void>()
  let pingTimer: ReturnType<typeof setInterval> | undefined

  const updateCount = () => opts.onClientCount?.(clients.size)

  const stop = () => {
    if (pingTimer !== undefined) clearInterval(pingTimer)
    pingTimer = undefined
    for (const id of [...clients.keys()]) closeClient(clients, id, 1001)
    updateCount()
  }

  if (opts.enabled) {
    pingTimer = setInterval(() => {
      const now = Date.now()
      for (const [id, c] of clients) {
        if (now - c.lastActivityMs > WS_IDLE_CLOSE_MS) {
          closeClient(clients, id, 1001)
          opts.subscriptions.closeClient(id)
          continue
        }
        try {
          c.socket.write(encodeServerPingFrame(new Uint8Array(0)))
        } catch {
          closeClient(clients, id, 1008)
          opts.subscriptions.closeClient(id)
        }
      }
      updateCount()
    }, WS_PING_INTERVAL_MS)
    pingTimer.unref?.()
  }

  server.on('upgrade', (req, socket, _head) => {
    if (!opts.enabled) {
      socket.destroy()
      return
    }
    const url = req.url ?? '/'
    if (url !== '/' && !url.startsWith('/?')) {
      socket.destroy()
      return
    }
    if (!hostAllowed(req.headers.host, opts.security)) {
      writeHttpAndDestroy(socket, 'HTTP/1.1 403 Forbidden')
      return
    }
    const origin = req.headers.origin
    if (origin !== undefined && !corsOriginAllowed(origin, opts.security)) {
      writeHttpAndDestroy(socket, 'HTTP/1.1 403 Forbidden')
      return
    }
    const upgrade = headerValue(req.headers, 'upgrade')
    if (
      upgrade?.toLowerCase() !== 'websocket' ||
      !connectionHasUpgrade(headerValue(req.headers, 'connection'))
    ) {
      writeHttpAndDestroy(socket, 'HTTP/1.1 400 Bad Request')
      return
    }
    const wsKey = headerValue(req.headers, 'sec-websocket-key')
    if (wsKey === undefined || wsKey.length === 0) {
      writeHttpAndDestroy(socket, 'HTTP/1.1 400 Bad Request')
      return
    }
    if (clients.size >= MAX_WS_CLIENTS) {
      writeHttpAndDestroy(socket, 'HTTP/1.1 503 Service Unavailable')
      return
    }

    const accept = secWebSocketAccept(wsKey)
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )

    const clientId = `ws-${nextClientSeq++}`
    const client: WsClient = {
      id: clientId,
      socket,
      parser: createWsParserState(),
      queueBytes: 0,
      lastActivityMs: Date.now(),
    }
    clients.set(clientId, client)
    updateCount()

    const sendWireText = (obj: unknown) => {
      const text = JSON.stringify(obj)
      const payload = new TextEncoder().encode(text)
      const frame = encodeServerTextFrame(payload)
      const c = clients.get(clientId)
      if (c === undefined) return
      if (c.queueBytes + frame.length > MAX_WS_QUEUE_BYTES) {
        closeClient(clients, clientId, 1008)
        opts.subscriptions.closeClient(clientId)
        updateCount()
        return
      }
      c.queueBytes += frame.length
      c.socket.write(frame, () => {
        const cur = clients.get(clientId)
        if (cur !== undefined) cur.queueBytes = Math.max(0, cur.queueBytes - frame.length)
      })
    }

    senders.set(clientId, sendWireText)

    const processRpc = async (parsed: unknown) => {
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const body = parsed as { method?: string; params?: unknown; id?: unknown }
        if (body.method === 'eth_subscribe') {
          const params = Array.isArray(body.params) ? body.params : []
          const name = params[0]
          const filter = params[1]
          if (typeof name !== 'string') {
            sendWireText({
              jsonrpc: '2.0',
              id: body.id ?? null,
              error: { code: -32602, message: 'Invalid subscription name' },
            })
            return
          }
          const out = opts.subscriptions.subscribe(clientId, name, filter)
          if ('error' in out) {
            sendWireText({ jsonrpc: '2.0', id: body.id ?? null, error: out.error })
            return
          }
          sendWireText({ jsonrpc: '2.0', id: body.id ?? null, result: out.id })
          return
        }
        if (body.method === 'eth_unsubscribe') {
          const params = Array.isArray(body.params) ? body.params : []
          const subId = params[0]
          const ok =
            typeof subId === 'string' ? opts.subscriptions.unsubscribe(clientId, subId) : false
          sendWireText({ jsonrpc: '2.0', id: body.id ?? null, result: ok })
          return
        }
      }

      if (Array.isArray(parsed)) {
        if (parsed.length > BATCH_MAX) {
          sendWireText({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Batch size exceeds limit' },
          })
          return
        }
        const batch: JsonRpcResponse[] = await Promise.all(
          parsed.map((row) => opts.dispatch(row) as Promise<JsonRpcResponse>),
        )
        sendWireText(batch)
        return
      }

      const out = await opts.dispatch(parsed)
      sendWireText(out as JsonRpcResponse)
    }

    socket.on('data', (chunk: Buffer) => {
      const c = clients.get(clientId)
      if (c === undefined) return
      c.lastActivityMs = Date.now()
      const events = pushWsBytes(c.parser, new Uint8Array(chunk), BODY_MAX_BYTES)
      for (const ev of events) {
        if (ev.kind === 'protocolError') {
          closeClient(clients, clientId, ev.closeCode)
          opts.subscriptions.closeClient(clientId)
          updateCount()
          return
        }
        if (ev.kind === 'close') {
          closeClient(clients, clientId, 1000)
          opts.subscriptions.closeClient(clientId)
          updateCount()
          return
        }
        if (ev.kind === 'ping') {
          try {
            c.socket.write(encodeServerPongFrame(ev.payload))
          } catch {
            closeClient(clients, clientId, 1008)
            opts.subscriptions.closeClient(clientId)
            updateCount()
          }
          continue
        }
        if (ev.kind === 'pong') continue
        if (ev.kind === 'text') {
          const text = new TextDecoder().decode(ev.payload)
          let parsed: unknown
          try {
            parsed = JSON.parse(text)
          } catch {
            sendWireText({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: 'Parse error' },
            })
            continue
          }
          void processRpc(parsed)
        }
      }
    })

    socket.on('close', () => {
      opts.subscriptions.closeClient(clientId)
      senders.delete(clientId)
      clients.delete(clientId)
      updateCount()
    })

    socket.on('error', () => {
      opts.subscriptions.closeClient(clientId)
      senders.delete(clientId)
      clients.delete(clientId)
      updateCount()
    })
  })

  const sendToClient = (clientId: string, obj: unknown) => {
    senders.get(clientId)?.(obj)
  }

  return { stop, sendToClient }
}
