import { EthereumJSErrorWithoutCode, concatBytes } from '@ethereumjs/util'
import { sha256 } from '@noble/hashes/sha2.js'

const MAX_UINT256 = (1n << 256n) - 1n
const MAX_EPOCH_RECORDS = 8192
const EPOCH_TREE_DEPTH = 13 // 2^13 = 8192

export type HeaderRecordType = {
  blockHash: Uint8Array
  totalDifficulty: bigint
}

export type HeaderWithProof = {
  header: Uint8Array
  proof: Uint8Array
}

/** Minimal SSZ `uint256` (32-byte little-endian unsigned integer) codec. */
export const sszUint256 = {
  encode(value: bigint): Uint8Array {
    if (value < 0n || value > MAX_UINT256) {
      throw EthereumJSErrorWithoutCode(`uint256 out of range: ${value}`)
    }
    const out = new Uint8Array(32)
    let v = value
    for (let i = 0; i < 32; i++) {
      out[i] = Number(v & 0xffn)
      v >>= 8n
    }
    return out
  },
  decode(bytes: Uint8Array): bigint {
    if (bytes.length !== 32) {
      throw EthereumJSErrorWithoutCode(`Invalid uint256 length: expected 32, got ${bytes.length}`)
    }
    let result = 0n
    for (let i = 31; i >= 0; i--) {
      result = (result << 8n) | BigInt(bytes[i])
    }
    return result
  },
}

const ZERO_HASHES: Uint8Array[] = (() => {
  const hashes: Uint8Array[] = [new Uint8Array(32)]
  for (let i = 1; i <= EPOCH_TREE_DEPTH; i++) {
    hashes.push(sha256(concatBytes(hashes[i - 1], hashes[i - 1])))
  }
  return hashes
})()

function encodeLengthChunk(length: number): Uint8Array {
  const chunk = new Uint8Array(32)
  new DataView(chunk.buffer).setBigUint64(0, BigInt(length), true)
  return chunk
}

/** Era1 SSZ `HeaderRecord` container (`{ blockHash: Bytes32, totalDifficulty: uint256 }`). */
export const HeaderRecord = {
  encode(record: HeaderRecordType): Uint8Array {
    if (record.blockHash.length !== 32) {
      throw EthereumJSErrorWithoutCode(
        `Invalid blockHash length: expected 32, got ${record.blockHash.length}`,
      )
    }
    return concatBytes(record.blockHash, sszUint256.encode(record.totalDifficulty))
  },
  decode(bytes: Uint8Array): HeaderRecordType {
    if (bytes.length !== 64) {
      throw EthereumJSErrorWithoutCode(
        `Invalid HeaderRecord length: expected 64, got ${bytes.length}`,
      )
    }
    return {
      blockHash: bytes.slice(0, 32),
      totalDifficulty: sszUint256.decode(bytes.subarray(32, 64)),
    }
  },
  merkleRoot(record: HeaderRecordType): Uint8Array {
    return sha256(HeaderRecord.encode(record))
  },
}

/** Era1 SSZ `EpochAccumulator` (`List[HeaderRecord, 8192]`). */
export const EpochAccumulator = {
  encode(records: HeaderRecordType[]): Uint8Array {
    if (records.length > MAX_EPOCH_RECORDS) {
      throw EthereumJSErrorWithoutCode(
        `EpochAccumulator exceeds maximum length ${MAX_EPOCH_RECORDS}: got ${records.length}`,
      )
    }
    const out = new Uint8Array(records.length * 64)
    for (let i = 0; i < records.length; i++) {
      out.set(HeaderRecord.encode(records[i]), i * 64)
    }
    return out
  },
  decode(bytes: Uint8Array): HeaderRecordType[] {
    if (bytes.length % 64 !== 0) {
      throw EthereumJSErrorWithoutCode(
        `Invalid EpochAccumulator byte length: ${bytes.length} is not a multiple of 64`,
      )
    }
    const count = bytes.length / 64
    if (count > MAX_EPOCH_RECORDS) {
      throw EthereumJSErrorWithoutCode(
        `EpochAccumulator exceeds maximum length ${MAX_EPOCH_RECORDS}: got ${count}`,
      )
    }
    const records: HeaderRecordType[] = new Array(count)
    for (let i = 0; i < count; i++) {
      records[i] = HeaderRecord.decode(bytes.subarray(i * 64, (i + 1) * 64))
    }
    return records
  },
  merkleRoot(records: HeaderRecordType[]): Uint8Array {
    if (records.length > MAX_EPOCH_RECORDS) {
      throw EthereumJSErrorWithoutCode(
        `EpochAccumulator exceeds maximum length ${MAX_EPOCH_RECORDS}: got ${records.length}`,
      )
    }
    let level: Uint8Array[] = records.map((r) => HeaderRecord.merkleRoot(r))
    const pair = new Uint8Array(64)
    for (let depth = 0; depth < EPOCH_TREE_DEPTH; depth++) {
      if (level.length === 0) {
        return sha256(concatBytes(ZERO_HASHES[EPOCH_TREE_DEPTH], encodeLengthChunk(0)))
      }
      const nextLen = Math.ceil(level.length / 2)
      const next: Uint8Array[] = new Array(nextLen)
      const zero = ZERO_HASHES[depth]
      for (let i = 0; i < nextLen; i++) {
        const left = level[i * 2]
        const right = level[i * 2 + 1] ?? zero
        pair.set(left, 0)
        pair.set(right, 32)
        next[i] = sha256(pair)
      }
      level = next
    }
    const treeRoot = level[0] ?? ZERO_HASHES[EPOCH_TREE_DEPTH]
    return sha256(concatBytes(treeRoot, encodeLengthChunk(records.length)))
  },
}

const MAX_HEADER_LENGTH = 2048
const MAX_HEADER_PROOF_LENGTH = 1024

/** E2HS SSZ `HeaderWithProof` container (`{ header: ByteList[2048], proof: ByteList[1024] }`). */
export const sszHeaderWithProof = {
  encode(value: HeaderWithProof): Uint8Array {
    if (value.header.length > MAX_HEADER_LENGTH) {
      throw EthereumJSErrorWithoutCode(
        `Header exceeds max length ${MAX_HEADER_LENGTH}: got ${value.header.length}`,
      )
    }
    if (value.proof.length > MAX_HEADER_PROOF_LENGTH) {
      throw EthereumJSErrorWithoutCode(
        `Header proof exceeds max length ${MAX_HEADER_PROOF_LENGTH}: got ${value.proof.length}`,
      )
    }
    const out = new Uint8Array(8 + value.header.length + value.proof.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, 8, true)
    view.setUint32(4, 8 + value.header.length, true)
    out.set(value.header, 8)
    out.set(value.proof, 8 + value.header.length)
    return out
  },
  decode(bytes: Uint8Array): HeaderWithProof {
    if (bytes.length < 8) {
      throw EthereumJSErrorWithoutCode(
        `Invalid HeaderWithProof length: expected at least 8 bytes, got ${bytes.length}`,
      )
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const headerOffset = view.getUint32(0, true)
    const proofOffset = view.getUint32(4, true)
    if (headerOffset !== 8 || proofOffset < headerOffset || proofOffset > bytes.length) {
      throw EthereumJSErrorWithoutCode(
        `Invalid HeaderWithProof SSZ offsets: header=${headerOffset}, proof=${proofOffset}, length=${bytes.length}`,
      )
    }
    const header = bytes.slice(headerOffset, proofOffset)
    const proof = bytes.slice(proofOffset)
    if (header.length > MAX_HEADER_LENGTH) {
      throw EthereumJSErrorWithoutCode(
        `Header exceeds max length ${MAX_HEADER_LENGTH}: got ${header.length}`,
      )
    }
    if (proof.length > MAX_HEADER_PROOF_LENGTH) {
      throw EthereumJSErrorWithoutCode(
        `Header proof exceeds max length ${MAX_HEADER_PROOF_LENGTH}: got ${proof.length}`,
      )
    }
    return { header, proof }
  },
}
