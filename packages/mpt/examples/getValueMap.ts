import { createMPT } from '@ethereumjs/mpt'
import { bigIntToBytes, hexToBytes } from '@ethereumjs/util'

import type { PrefixedHexString } from '@ethereumjs/util'

const main = async () => {
  const trie = await createMPT({})
  const entries: [Uint8Array, PrefixedHexString][] = [
    [bigIntToBytes(1n), `0x${'0a'.repeat(32)}`],
    [bigIntToBytes(2n), `0x${'0b'.repeat(32)}`],
    [bigIntToBytes(3n), `0x${'0c'.repeat(32)}`],
  ]

  // Add values to the trie
  for (const entry of entries) {
    await trie.put(entry[0], hexToBytes(entry[1]))
  }

  // Dump all the leaf node values to an object
  const dump = await trie.getValueMap()
  console.log(`All leaf values: ${Object.keys(dump.values).length} entries`)

  const selectiveDump = await trie.getValueMap(1n, 2)
  console.log(`Selective dump: ${Object.keys(selectiveDump.values).length} entries`)
}

void main()
