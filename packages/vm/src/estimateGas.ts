import { getMinimumGasLimit } from '@ethereumjs/tx'
import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import { runTx } from './runTx.ts'
import { withTxOverrides } from './txOverride.ts'

import type { EVMError } from '@ethereumjs/evm'
import type { TypedTransaction } from '@ethereumjs/tx'
import type { Address } from '@ethereumjs/util'
import type { RunTxOpts, RunTxResult } from './types.ts'
import type { VM } from './vm.ts'

/** Error thrown by {@link estimateGas} when the transaction fails even at `gasCap`. */
export type EstimateGasExecutionError = Error & {
  exceptionError?: EVMError
  returnValue?: Uint8Array
}

/** Options for {@link estimateGas}. */
export type EstimateGasOpts = Omit<RunTxOpts, 'tx' | 'reportAccessList'> & {
  tx: TypedTransaction
  /** Highest gas limit to probe; defaults to the transaction gas limit. */
  gasCap?: bigint
  /**
   * Sender to simulate from. Required for unsigned transactions (the usual
   * `eth_estimateGas` input); defaults to the recovered signer otherwise.
   */
  sender?: Address
}

async function probeGas(
  vm: VM,
  opts: EstimateGasOpts,
  sender: Address,
  gasLimit: bigint,
): Promise<RunTxResult> {
  const runOpts = { ...opts }
  delete runOpts.gasCap
  delete runOpts.sender
  await vm.stateManager.checkpoint()
  try {
    return await runTx(vm, {
      ...runOpts,
      tx: withTxOverrides(opts.tx, { gasLimit, sender }),
      skipBlockGasLimitValidation: true,
    })
  } finally {
    await vm.stateManager.revert()
  }
}

function executionError(result: RunTxResult): EstimateGasExecutionError | undefined {
  const exception = result.execResult.exceptionError
  if (exception === undefined) return undefined
  const err = EthereumJSErrorWithoutCode(exception.error) as EstimateGasExecutionError
  err.exceptionError = exception
  err.returnValue = result.execResult.returnValue
  return err
}

/**
 * Estimate the lowest transaction gas limit that executes successfully.
 *
 * Every binary-search probe is reverted, leaving VM state unchanged. Transaction
 * intrinsic and calldata-floor gas are used as the lower bound. Success is assumed to be
 * monotonic in the gas limit, so the result can exceed the gas a successful run reports as
 * used (refunds, the EIP-150 63/64 call rule).
 *
 * @throws An {@link EstimateGasExecutionError} carrying `returnValue` when the transaction
 * fails at `gasCap`, or the `runTx` validation error (nonce, balance, ...) at `gasCap`.
 */
export async function estimateGas(vm: VM, opts: EstimateGasOpts): Promise<bigint> {
  const sender = opts.sender ?? opts.tx.getSenderAddress()
  const gasCap = opts.gasCap ?? opts.tx.gasLimit
  const minimum = getMinimumGasLimit(opts.tx, sender)
  if (gasCap < minimum) {
    throw EthereumJSErrorWithoutCode(
      `gas cap ${gasCap} is below the transaction minimum gas ${minimum}`,
    )
  }

  const capResult = await probeGas(vm, opts, sender, gasCap)
  const capError = executionError(capResult)
  if (capError !== undefined) throw capError

  let low = minimum
  let high = gasCap
  while (low < high) {
    const midpoint = low + (high - low) / 2n
    let result: RunTxResult
    try {
      result = await probeGas(vm, opts, sender, midpoint)
    } catch {
      low = midpoint + 1n
      continue
    }
    if (executionError(result) === undefined) {
      high = midpoint
    } else {
      low = midpoint + 1n
    }
  }
  return high
}
