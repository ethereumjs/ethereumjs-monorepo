declare module '@chainsafe/snappy-stream' {
  import type { Writable } from 'node:stream'
  export function createCompressStream(): Writable
  export function createUncompressStream(options?: { asBuffer: boolean }): Writable
  const snappyStream: {
    createCompressStream: typeof createCompressStream
    createUncompressStream: typeof createUncompressStream
  }
  // biome-ignore lint/style/noDefaultExport: snappy-stream is a CommonJS module with a default export
  export default snappyStream
}
