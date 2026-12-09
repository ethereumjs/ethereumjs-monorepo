declare module 'snappyjs' {
  function uncompress(data: Uint8Array, maxLength?: number): Uint8Array
  function compress(data: Uint8Array): Uint8Array
}
