import { peekBlockHeaderRlp, verifyBlockBundleRoots } from '@ethereumjs/block'
import { Common } from '@ethereumjs/common'

import { ethyKeccak256 } from '../crypto/keccak.ts'
import { commonForBlock, hardforkForHeaderRlp } from '../net/chainHardfork.ts'

import type { ChainConfig } from '@ethereumjs/common'

export type VerifyBundleRootsOpts = {
  headerRlp: Uint8Array
  bodyRlp: Uint8Array
  receiptsEth69Rlp: Uint8Array
  chain: ChainConfig
  hardfork: string
}

export async function verifyBundleRoots(
  opts: VerifyBundleRootsOpts,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const peek = peekBlockHeaderRlp(opts.headerRlp)
  const common =
    peek !== undefined
      ? commonForBlock(opts.chain, peek.number, peek.timestamp, {
          fallbackHardfork: opts.hardfork,
          customCrypto: { keccak256: ethyKeccak256 },
        })
      : new Common({
          chain: opts.chain,
          hardfork: hardforkForHeaderRlp(opts.headerRlp, opts.chain, opts.hardfork),
          customCrypto: { keccak256: ethyKeccak256 },
        })
  return verifyBlockBundleRoots({
    common,
    headerRlp: opts.headerRlp,
    bodyRlp: opts.bodyRlp,
    receiptsRlp: opts.receiptsEth69Rlp,
  })
}
