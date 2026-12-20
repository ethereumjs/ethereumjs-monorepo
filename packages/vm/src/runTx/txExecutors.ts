import { TransactionType } from '@ethereumjs/tx'
import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import type { RunTxOpts, RunTxResult } from '../types.ts'
import type { VM } from '../vm.ts'

export type TxExecutor = (vm: VM, opts: RunTxOpts) => Promise<RunTxResult>

/**
 * EIP-8141 frame transactions decode but cannot be executed yet: fail loudly instead
 * of running them through the default (signature-based) executor.
 */
const unsupportedFrameTxExecutor: TxExecutor = async () => {
  throw EthereumJSErrorWithoutCode('EIP-8141 frame transaction execution is not supported yet')
}

/** Optional per-type executors (e.g. EIP-8141 frame txs on `new-eips`). */
export const TX_EXECUTORS: Map<number, TxExecutor> = new Map([
  [TransactionType.FrameEIP8141, unsupportedFrameTxExecutor],
])

export function resolveTxExecutor(txType: number, defaultExecutor: TxExecutor): TxExecutor {
  return TX_EXECUTORS.get(txType) ?? TX_EXECUTORS.get(TransactionType.Legacy) ?? defaultExecutor
}
