import { EthereumJSErrorWithoutCode } from './errors.ts'

/**
 * Read a `fetch` response body with a hard byte ceiling, canceling the stream on overflow.
 */
export async function readResponseBytesWithLimit(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!Number.isInteger(maxBytes) || maxBytes < 0) {
    throw EthereumJSErrorWithoutCode(`maxBytes must be a non-negative integer, got ${maxBytes}`)
  }
  const contentLength = res.headers?.get('content-length') ?? null
  if (contentLength !== null) {
    const len = Number(contentLength)
    if (Number.isFinite(len) && len > maxBytes) {
      throw EthereumJSErrorWithoutCode(`response body exceeds ${maxBytes} bytes`)
    }
  }
  if (res.body === null || res.body === undefined) {
    const bytes =
      typeof res.arrayBuffer === 'function'
        ? new Uint8Array(await res.arrayBuffer())
        : new TextEncoder().encode(await res.text())
    if (bytes.byteLength > maxBytes) {
      throw EthereumJSErrorWithoutCode(`response body exceeds ${maxBytes} bytes`)
    }
    return bytes
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value !== undefined) {
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel()
          throw EthereumJSErrorWithoutCode(`response body exceeds ${maxBytes} bytes`)
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    merged.set(c, off)
    off += c.byteLength
  }
  return merged
}
