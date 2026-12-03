import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { KECCAK256_NULL, KECCAK256_RLP } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import {
  CONTRACT_SPILL_ROW_BYTES,
  ContractSpillFile,
  decodeContractSpillRow,
  encodeContractSpillRow,
} from '../src/sync/contractSpillFile.ts'

describe('contractSpillFile', () => {
  it('round-trips 96-byte custody contract rows', () => {
    const accountHash = new Uint8Array(32).fill(0x11)
    const codeHash = new Uint8Array(32).fill(0x22)
    const storageRoot = new Uint8Array(32).fill(0x33)
    const row = encodeContractSpillRow(accountHash, codeHash, storageRoot)
    assert.equal(row.length, CONTRACT_SPILL_ROW_BYTES)
    const decoded = decodeContractSpillRow(row)
    assert.equal(decoded.accountHash[0], 0x11)
    assert.equal(decoded.codeHash[0], 0x22)
    assert.equal(decoded.storageRoot[0], 0x33)
  })

  it('append and read batches from disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-spill-'))
    try {
      const file = new ContractSpillFile(path.join(dir, 'bucket-3.bin'))
      file.appendRow(
        encodeContractSpillRow(new Uint8Array(32).fill(0x40), KECCAK256_NULL, KECCAK256_RLP),
      )
      file.flush()
      assert.equal(file.remainingRows(), 1)
      const batch = file.readBatch(8)
      assert.equal(batch.length, 1)
      assert.equal(file.remainingRows(), 0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
