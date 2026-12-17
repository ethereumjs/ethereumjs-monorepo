import {
  BIGINT_2EXP96,
  KECCAK256_NULL_S,
  bigIntBitLength,
  bigIntByteLength,
  bytesToBigInt,
  bytesToHex,
  hexToBytes,
  readBigIntFromBytes32,
  writeBigIntToBytes32,
} from '@ethereumjs/util'

const bytesValue = new Uint8Array([97])
console.log(`bytesToBigInt: ${bytesToBigInt(bytesValue)}`)
console.log(`bytesToHex: ${bytesToHex(bytesValue)}`)
console.log(`hexToBytes length: ${hexToBytes('0x61').length}`)

// Zero-hex 32-byte word I/O and bit/byte length helpers
const word = new Uint8Array(32)
writeBigIntToBytes32(BIGINT_2EXP96, word)
console.log(`readBigIntFromBytes32: ${readBigIntFromBytes32(word)}`)
console.log(
  `BIGINT_2EXP96 length: ${bigIntBitLength(BIGINT_2EXP96)} bits (${bigIntByteLength(BIGINT_2EXP96)} bytes)`,
)

console.log(`KECCAK256 null hash: ${KECCAK256_NULL_S}`)
