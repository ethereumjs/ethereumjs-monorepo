/**
 * RLPx rejects a message whose uncompressed data is larger than 16 MiB.
 * See https://github.com/ethereum/devp2p/blob/master/rlpx.md#message-encoding
 */
export const MAX_UNCOMPRESSED_MESSAGE_SIZE = 16 * 1024 * 1024

/**
 * Read the uncompressed length from the varint preamble of a snappy block.
 * Returns `undefined` when the preamble does not end within its 5 bytes.
 */
export function snappyUncompressedLength(data: Uint8Array): number | undefined {
  let length = 0
  for (let i = 0; i < 5 && i < data.length; i++) {
    const byte = data[i]
    length += (byte & 0x7f) * 2 ** (7 * i)
    if (byte < 0x80) return length
  }
  return undefined
}
