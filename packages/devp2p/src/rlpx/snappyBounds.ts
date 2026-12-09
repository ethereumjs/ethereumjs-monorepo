/** Base RLPx control messages (HELLO, DISCONNECT, PING, PONG). */
export const MAX_RLPX_CONTROL_UNCOMPRESSED_BYTES = 64 * 1024

/** ETH / SNAP / other subprotocol payloads after Snappy decompress. */
export const MAX_RLPX_SUBPROTOCOL_UNCOMPRESSED_BYTES = 16 * 1024 * 1024

/** Encrypted RLPx frame body size from the 24-bit header (compressed ciphertext). */
export const MAX_RLPX_COMPRESSED_FRAME_BYTES = 16 * 1024 * 1024

/**
 * Parse the Snappy block uncompressed-length varint prefix without allocating output.
 * Returns `undefined` when the prefix is truncated or invalid.
 */
export function readSnappyUncompressedLength(compressed: Uint8Array): number | undefined {
  if (compressed.length === 0) return undefined
  let result = 0
  let shift = 0
  for (let i = 0; i < compressed.length && i < 5; i++) {
    const byte = compressed[i]!
    result |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      return result
    }
    shift += 7
    if (shift > 28) return undefined
  }
  return undefined
}
