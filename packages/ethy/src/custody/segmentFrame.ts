import { crc32Bytes } from './crc32.ts'

export const SEGMENT_FILE_MAGIC = new Uint8Array([0x45, 0x54, 0x59, 0x4e])
export const RECORD_FRAME_MAGIC = new Uint8Array([0x45, 0x54, 0x59, 0x52])

export const DUAL_HEADER_BYTES = 128
export const HEADER_SLOT_BYTES = 64
export const INDEX_HEADER_BYTES = 12
export const INDEX_RECORD_BYTES = 48

export type SegmentHeader = {
  generation: bigint
  payloadTail: bigint
  crc: number
}

export type TrieRecordFrame = {
  nsKind: number
  accountHash: Uint8Array
  pathKey: Uint8Array
  payload: Uint8Array
}

export function headerSlotOffset(gen: bigint): number {
  return (gen & 1n) === 0n ? 0 : HEADER_SLOT_BYTES
}

export function encodeHeaderSlot(gen: bigint, tail: bigint): Uint8Array {
  const slot = new Uint8Array(HEADER_SLOT_BYTES)
  slot.set(SEGMENT_FILE_MAGIC, 0)
  const view = new DataView(slot.buffer, slot.byteOffset, slot.byteLength)
  view.setBigUint64(4, gen, false)
  view.setBigUint64(12, tail, false)
  const crc = crc32Bytes(slot.subarray(0, 20))
  view.setUint32(20, crc, false)
  return slot
}

export function pickValidHeader(buf: Uint8Array): SegmentHeader | undefined {
  if (buf.length < DUAL_HEADER_BYTES) return undefined
  const candidates: SegmentHeader[] = []
  for (let off = 0; off < DUAL_HEADER_BYTES; off += HEADER_SLOT_BYTES) {
    const slot = buf.subarray(off, off + HEADER_SLOT_BYTES)
    if (!slot.subarray(0, 4).every((b, i) => b === SEGMENT_FILE_MAGIC[i])) continue
    const view = new DataView(slot.buffer, slot.byteOffset, slot.byteLength)
    const gen = view.getBigUint64(4, false)
    const tail = view.getBigUint64(12, false)
    const storedCrc = view.getUint32(20, false)
    const expect = crc32Bytes(slot.subarray(0, 20))
    if (storedCrc !== expect) continue
    candidates.push({ generation: gen, payloadTail: tail, crc: storedCrc })
  }
  if (candidates.length === 0) return undefined
  candidates.sort((a, b) =>
    a.generation < b.generation ? -1 : a.generation > b.generation ? 1 : 0,
  )
  return candidates[candidates.length - 1]
}

/** Initial 128-byte dual header: writes generation `gen` to its designated slot and zeroes the inactive slot. */
export function encodeDualHeader(gen: bigint, tail: bigint): Uint8Array {
  const out = new Uint8Array(DUAL_HEADER_BYTES)
  out.set(encodeHeaderSlot(gen, tail), headerSlotOffset(gen))
  return out
}

export function encodeRecordFrame(frame: TrieRecordFrame): Uint8Array {
  const pathLen = frame.pathKey.length
  const bodyLen = 1 + 32 + 1 + pathLen + 4 + frame.payload.length
  const body = new Uint8Array(bodyLen)
  let off = 0
  body[off++] = frame.nsKind
  body.set(frame.accountHash, off)
  off += 32
  body[off++] = pathLen
  body.set(frame.pathKey, off)
  off += pathLen
  new DataView(body.buffer, body.byteOffset + off, 4).setUint32(0, frame.payload.length, false)
  off += 4
  body.set(frame.payload, off)
  const crc = crc32Bytes(body)
  const out = new Uint8Array(4 + bodyLen + 4)
  out.set(RECORD_FRAME_MAGIC, 0)
  out.set(body, 4)
  new DataView(out.buffer, out.byteOffset + 4 + bodyLen, 4).setUint32(0, crc, false)
  return out
}

export function scanRecordFrames(
  buf: Uint8Array,
  payloadStart: number,
  payloadEnd: number,
  baseOffset = 0,
): Array<{ offset: number; length: number; frame: TrieRecordFrame }> {
  const out: Array<{ offset: number; length: number; frame: TrieRecordFrame }> = []
  let pos = payloadStart
  while (pos + 8 <= payloadEnd) {
    if (!buf.subarray(pos, pos + 4).every((b, i) => b === RECORD_FRAME_MAGIC[i])) break
    const bodyStart = pos + 4
    if (bodyStart + 38 > payloadEnd) break
    const nsKind = buf[bodyStart]!
    const accountHash = buf.subarray(bodyStart + 1, bodyStart + 33)
    const pathLen = buf[bodyStart + 33]!
    const payloadLenOff = bodyStart + 34 + pathLen
    if (payloadLenOff + 4 > payloadEnd) break
    const payloadLen = new DataView(buf.buffer, buf.byteOffset + payloadLenOff, 4).getUint32(
      0,
      false,
    )
    const frameEnd = payloadLenOff + 4 + payloadLen + 4
    if (frameEnd > payloadEnd) break
    const body = buf.subarray(bodyStart, payloadLenOff + 4 + payloadLen)
    const storedCrc = new DataView(
      buf.buffer,
      buf.byteOffset + payloadLenOff + 4 + payloadLen,
      4,
    ).getUint32(0, false)
    if (crc32Bytes(body) !== storedCrc) break
    const pathKey = buf.subarray(bodyStart + 34, bodyStart + 34 + pathLen)
    const payload = buf.subarray(payloadLenOff + 4, payloadLenOff + 4 + payloadLen)
    out.push({
      offset: baseOffset + pos,
      length: frameEnd - pos,
      frame: {
        nsKind,
        accountHash: new Uint8Array(accountHash),
        pathKey: new Uint8Array(pathKey),
        payload,
      },
    })
    pos = frameEnd
  }
  return out
}
