import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { assert, describe, it } from 'vitest'

import {
  _resetBoundedDiskReadForTests,
  readSlabSliceBounded,
} from '../../src/serve/boundedDiskRead.ts'
import { readSlabSlice } from '../../src/serve/ethyProofDisk.ts'

describe('[Devp2p/boundedDiskRead]', () => {
  it('readSlabSlice reads a positioned slice from disk', () => {
    _resetBoundedDiskReadForTests()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-read-'))
    const file = path.join(dir, 'slab.bin')
    const body = Buffer.from([9, 8, 7, 6, 5, 4, 3, 2, 1])
    fs.writeFileSync(file, body)
    try {
      const slice = readSlabSlice(file, 2, 4)
      assert.deepEqual(slice, new Uint8Array([7, 6, 5, 4]))
      const slice2 = readSlabSliceBounded(file, 0, 3)
      assert.deepEqual(slice2, new Uint8Array([9, 8, 7]))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      _resetBoundedDiskReadForTests()
    }
  })
})
