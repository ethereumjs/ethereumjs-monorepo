import { createHash } from 'node:crypto'

export const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export type WsParserState = {
  buffer: Uint8Array
  fragOpcode: number | undefined
  fragChunks: Uint8Array[]
  fragLen: number
}

export type WsEvent =
  | { kind: 'text'; payload: Uint8Array }
  | { kind: 'ping'; payload: Uint8Array }
  | { kind: 'pong'; payload: Uint8Array }
  | { kind: 'close'; code: number }
  | { kind: 'protocolError'; closeCode: number }

export function createWsParserState(): WsParserState {
  return { buffer: new Uint8Array(0), fragOpcode: undefined, fragChunks: [], fragLen: 0 }
}

export function secWebSocketAccept(key: string): string {
  return createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64')
}

function appendBuffers(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b
  if (b.length === 0) return a
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

function readUInt64BE(buf: Uint8Array, off: number): bigint {
  let n = 0n
  for (let i = 0; i < 8; i++) n = (n << 8n) | BigInt(buf[off + i]!)
  return n
}

function unmask(data: Uint8Array, mask: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i++) out[i] = data[i]! ^ mask[i % 4]!
  return out
}

function isValidUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

function encodeLength(len: number, maskBit: number): Uint8Array {
  const first = maskBit
  if (len < 126) {
    return new Uint8Array([first | len])
  }
  if (len < 65536) {
    return new Uint8Array([first | 126, (len >> 8) & 0xff, len & 0xff])
  }
  const hi = Math.floor(len / 0x1_0000_0000)
  const lo = len >>> 0
  return new Uint8Array([
    first | 127,
    (hi >>> 24) & 0xff,
    (hi >>> 16) & 0xff,
    (hi >>> 8) & 0xff,
    hi & 0xff,
    (lo >>> 24) & 0xff,
    (lo >>> 16) & 0xff,
    (lo >>> 8) & 0xff,
    lo & 0xff,
  ])
}

export function encodeServerTextFrame(payload: Uint8Array): Uint8Array {
  const lenHdr = encodeLength(payload.length, 0x00)
  const out = new Uint8Array(1 + lenHdr.length + payload.length)
  out[0] = 0x81
  out.set(lenHdr, 1)
  out.set(payload, 1 + lenHdr.length)
  return out
}

export function encodeServerCloseFrame(code: number): Uint8Array {
  const body = new Uint8Array(2)
  body[0] = (code >> 8) & 0xff
  body[1] = code & 0xff
  const lenHdr = encodeLength(2, 0x00)
  const out = new Uint8Array(1 + lenHdr.length + 2)
  out[0] = 0x88
  out.set(lenHdr, 1)
  out.set(body, 1 + lenHdr.length)
  return out
}

export function encodeServerPingFrame(payload: Uint8Array): Uint8Array {
  const lenHdr = encodeLength(payload.length, 0x00)
  const out = new Uint8Array(1 + lenHdr.length + payload.length)
  out[0] = 0x89
  out.set(lenHdr, 1)
  out.set(payload, 1 + lenHdr.length)
  return out
}

export function encodeServerPongFrame(payload: Uint8Array): Uint8Array {
  const lenHdr = encodeLength(payload.length, 0x00)
  const out = new Uint8Array(1 + lenHdr.length + payload.length)
  out[0] = 0x8a
  out.set(lenHdr, 1)
  out.set(payload, 1 + lenHdr.length)
  return out
}

/** Test helper: masked client text frame (FIN). */
export function encodeClientTextFrame(payload: Uint8Array, maskKey: Uint8Array): Uint8Array {
  const masked = unmask(payload, maskKey)
  const lenHdr = encodeLength(payload.length, 0x80)
  const out = new Uint8Array(1 + lenHdr.length + 4 + masked.length)
  out[0] = 0x81
  out.set(lenHdr, 1)
  const maskOff = 1 + lenHdr.length
  out.set(maskKey, maskOff)
  out.set(masked, maskOff + 4)
  return out
}

export function pushWsBytes(
  state: WsParserState,
  chunk: Uint8Array,
  bodyMaxBytes: number,
): WsEvent[] {
  const events: WsEvent[] = []
  state.buffer = appendBuffers(state.buffer, chunk)

  const takeEvent = (ev: WsEvent) => {
    events.push(ev)
  }

  while (state.buffer.length >= 2) {
    const b0 = state.buffer[0]!
    const b1 = state.buffer[1]!
    const fin = (b0 & 0x80) !== 0
    const rsv = b0 & 0x70
    const opcode = b0 & 0x0f
    const masked = (b1 & 0x80) !== 0
    let payloadLen = b1 & 0x7f
    let hdrLen = 2
    if (payloadLen === 126) {
      if (state.buffer.length < 4) return events
      payloadLen = (state.buffer[2]! << 8) | state.buffer[3]!
      hdrLen = 4
    } else if (payloadLen === 127) {
      if (state.buffer.length < 10) return events
      const len64 = readUInt64BE(state.buffer, 2)
      if (len64 > BigInt(Number.MAX_SAFE_INTEGER)) {
        takeEvent({ kind: 'protocolError', closeCode: 1009 })
        state.buffer = new Uint8Array(0)
        return events
      }
      payloadLen = Number(len64)
      hdrLen = 10
    }
    if (
      opcode !== 0 &&
      opcode !== 1 &&
      opcode !== 2 &&
      opcode !== 8 &&
      opcode !== 9 &&
      opcode !== 0xa
    ) {
      takeEvent({ kind: 'protocolError', closeCode: 1002 })
      state.buffer = new Uint8Array(0)
      return events
    }
    if (rsv !== 0) {
      takeEvent({ kind: 'protocolError', closeCode: 1002 })
      state.buffer = new Uint8Array(0)
      return events
    }
    if (!masked) {
      takeEvent({ kind: 'protocolError', closeCode: 1002 })
      state.buffer = new Uint8Array(0)
      return events
    }
    if (opcode >= 8 && (!fin || payloadLen > 125)) {
      takeEvent({ kind: 'protocolError', closeCode: 1002 })
      state.buffer = new Uint8Array(0)
      return events
    }
    if (payloadLen > bodyMaxBytes) {
      takeEvent({ kind: 'protocolError', closeCode: 1009 })
      state.buffer = new Uint8Array(0)
      return events
    }
    const maskLen = 4
    const total = hdrLen + maskLen + payloadLen
    if (state.buffer.length < total) return events

    const payloadRaw = state.buffer.subarray(hdrLen + maskLen, total)
    let payload = payloadRaw
    if (masked) {
      const mask = state.buffer.subarray(hdrLen, hdrLen + 4)
      payload = unmask(payloadRaw, mask)
    }
    state.buffer = state.buffer.subarray(total)

    if (opcode === 0x8) {
      const code = payload.length >= 2 ? (payload[0]! << 8) | payload[1]! : 1000
      takeEvent({ kind: 'close', code })
      continue
    }
    if (opcode === 0x9) {
      takeEvent({ kind: 'ping', payload })
      continue
    }
    if (opcode === 0xa) {
      takeEvent({ kind: 'pong', payload })
      continue
    }
    if (opcode === 0x2) {
      takeEvent({ kind: 'protocolError', closeCode: 1003 })
      continue
    }

    const dataOpcode = opcode === 0 ? state.fragOpcode : opcode
    if (opcode === 0 && state.fragOpcode === undefined) {
      takeEvent({ kind: 'protocolError', closeCode: 1002 })
      continue
    }
    if (opcode !== 0 && opcode !== 1) {
      takeEvent({ kind: 'protocolError', closeCode: 1002 })
      continue
    }
    if (opcode === 1) {
      if (state.fragOpcode !== undefined) {
        takeEvent({ kind: 'protocolError', closeCode: 1002 })
        continue
      }
      state.fragOpcode = 1
      state.fragChunks = [payload]
      state.fragLen = payload.length
    } else {
      state.fragChunks.push(payload)
      state.fragLen += payload.length
    }
    if (state.fragLen > bodyMaxBytes) {
      takeEvent({ kind: 'protocolError', closeCode: 1009 })
      state.fragOpcode = undefined
      state.fragChunks = []
      state.fragLen = 0
      continue
    }
    if (!fin) continue
    let assembled = state.fragChunks[0]!
    for (let i = 1; i < state.fragChunks.length; i++) {
      assembled = appendBuffers(assembled, state.fragChunks[i]!)
    }
    state.fragOpcode = undefined
    state.fragChunks = []
    state.fragLen = 0
    if (!isValidUtf8(assembled)) {
      takeEvent({ kind: 'protocolError', closeCode: 1007 })
      continue
    }
    takeEvent({ kind: 'text', payload: assembled })
  }
  return events
}
