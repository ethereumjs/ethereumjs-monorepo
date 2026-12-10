/** Base RLPx control messages (HELLO, DISCONNECT, PING, PONG). */
export const MAX_RLPX_CONTROL_UNCOMPRESSED_BYTES = 64 * 1024

/** ETH / SNAP / other subprotocol payloads after Snappy decompress. */
export const MAX_RLPX_SUBPROTOCOL_UNCOMPRESSED_BYTES = 16 * 1024 * 1024

/** Encrypted RLPx frame body size from the 24-bit header (compressed ciphertext). */
export const MAX_RLPX_COMPRESSED_FRAME_BYTES = 16 * 1024 * 1024

/**
 * Parse the Snappy block uncompressed-length base-128 header (uint32) without allocating output.
 * Returns `undefined` when the prefix is truncated, overflows uint32, or is invalid.
 */
export function readSnappyUncompressedLength(compressed: Uint8Array): number | undefined {
  if (compressed.length === 0) return undefined
  let result = 0
  let shift = 0
  for (let i = 0; i < compressed.length && i < 5; i++) {
    const byte = compressed[i]!
    // Snappy uncompressed length is a 32-bit unsigned integer: byte 4 may only use bits 0..3
    // and must not carry a continuation bit.
    if (i === 4 && (byte & 0xf0) !== 0) return undefined
    result = (result | ((byte & 0x7f) << shift)) >>> 0
    if ((byte & 0x80) === 0) {
      return result
    }
    shift += 7
  }
  return undefined
}
