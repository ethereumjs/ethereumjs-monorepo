import { MapDB } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createBinaryTree } from '../src/constructors.ts'

describe('[BinaryTree]: createBinaryTree', () => {
  it('createBinaryTree() restores persisted root from db', async () => {
    const db = new MapDB<string, Uint8Array>()
    const emptyRoot = new Uint8Array(32)
    const tree1 = await createBinaryTree({ db, useRootPersistence: true, root: emptyRoot })
    assert.deepEqual(tree1.root(), emptyRoot)

    const tree2 = await createBinaryTree({ db, useRootPersistence: true })
    assert.deepEqual(tree2.root(), emptyRoot)
  })

  it('createBinaryTree() restores the root of the last write from db', async () => {
    const db = new MapDB<string, Uint8Array>()
    const value = new Uint8Array(32).fill(1)
    const tree1 = await createBinaryTree({ db, useRootPersistence: true })

    for (const byte of [1, 2]) {
      const stem = new Uint8Array(31).fill(byte)
      await tree1.put(stem, [0], [value])

      const tree2 = await createBinaryTree({ db, useRootPersistence: true })
      assert.deepEqual(tree2.root(), tree1.root())
      assert.deepEqual(await tree2.get(stem, [0]), [value])
    }
  })
})
