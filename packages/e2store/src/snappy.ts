import { Writable } from 'node:stream'
import { concatBytes } from '@ethereumjs/util'

import { createCompressStream, createUncompressStream } from './snappy-stream/index.ts'
/**
 * Compress data with Snappy framed encoding (e2store wire format).
 *
 * @param uncompressedData Raw bytes to compress
 */
export async function compressData(uncompressedData: Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const compressedChunks: Uint8Array[] = []
    const writableStream = new Writable({
      write(chunk: Uint8Array, encoding: string, callback: () => void) {
        compressedChunks.push(new Uint8Array(chunk))
        callback()
      },
    })

    const compress = createCompressStream()

    compress.on('error', reject)
    writableStream.on('error', reject)
    writableStream.on('finish', () => {
      const totalLength = compressedChunks.reduce((sum, chunk) => sum + chunk.length, 0)
      const result = new Uint8Array(totalLength)
      let offset = 0
      for (const chunk of compressedChunks) {
        result.set(chunk, offset)
        offset += chunk.length
      }
      resolve(result)
    })

    compress.pipe(writableStream)

    compress.write(uncompressedData)
    compress.end()
  })
}

/** Decompress Snappy-framed e2store payload bytes. */
export async function decompressData(compressedData: Uint8Array) {
  const unsnappy = createUncompressStream({ asBuffer: true })
  const destroy = () => {
    unsnappy.destroy()
  }

  const data: Uint8Array = await new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    unsnappy.on('error', (err) => {
      destroy()
      reject(err)
    })
    unsnappy.on('data', (data: Uint8Array) => {
      chunks.push(data)
    })

    unsnappy.on('end', () => {
      destroy()
      resolve(concatBytes(...chunks))
    })
    unsnappy.write(compressedData)
    unsnappy.end()
  })
  return data
}
