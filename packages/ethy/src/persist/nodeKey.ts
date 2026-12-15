import * as fs from 'node:fs'
import * as path from 'node:path'
import { genPrivateKey } from '@ethereumjs/devp2p'
import { bytesToUnprefixedHex, hexToBytes } from '@ethereumjs/util'

import { writeFileAtomicDurable } from './atomicFile.ts'

export function readOrCreateNodeKey(
  dataDir: string | undefined,
  opts?: { persist?: boolean },
): Uint8Array {
  const persist = opts?.persist !== false
  if (dataDir !== undefined) {
    const keyPath = path.join(dataDir, 'node-key.txt')
    try {
      if (fs.existsSync(keyPath)) {
        const raw = fs.readFileSync(keyPath, 'utf8').trim().replace(/^0x/i, '')
        if (/^[0-9a-f]{64}$/i.test(raw)) {
          return hexToBytes(`0x${raw}`)
        }
      }
    } catch {
      /* fall through to generate */
    }
    if (persist) {
      try {
        const generated = genPrivateKey()
        fs.mkdirSync(dataDir, { recursive: true })
        writeFileAtomicDurable(keyPath, `${bytesToUnprefixedHex(generated)}\n`, {
          mode: 0o600,
          fsyncDir: true,
        })
        return generated
      } catch {
        return genPrivateKey()
      }
    }
  }
  return genPrivateKey()
}
