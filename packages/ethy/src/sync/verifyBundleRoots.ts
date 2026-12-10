import { verifyBlockBundleRoots } from '@ethereumjs/block'
import { Common } from '@ethereumjs/common'

import { ethyKeccak256 } from '../crypto/keccak.ts'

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
  const common = new Common({
    chain: opts.chain,
    customCrypto: { keccak256: ethyKeccak256 },
  })
  common.setHardfork(opts.hardfork)
  return verifyBlockBundleRoots({
    common,
    headerRlp: opts.headerRlp,
    bodyRlp: opts.bodyRlp,
    receiptsRlp: opts.receiptsEth69Rlp,
  })
}
