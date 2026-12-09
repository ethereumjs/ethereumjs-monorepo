import { verifyBlockBundleRoots } from '@ethereumjs/block'
import type { ChainConfig } from '@ethereumjs/common'
import { Common } from '@ethereumjs/common'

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
  const common = new Common({ chain: opts.chain })
  common.setHardfork(opts.hardfork)
  return verifyBlockBundleRoots({
    common,
    headerRlp: opts.headerRlp,
    bodyRlp: opts.bodyRlp,
    receiptsRlp: opts.receiptsEth69Rlp,
  })
}
