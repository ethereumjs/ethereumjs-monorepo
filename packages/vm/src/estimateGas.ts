import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import { runTx } from './runTx.ts'

import type { EVMError } from '@ethereumjs/evm'
import type { TypedTransaction } from '@ethereumjs/tx'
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
}

function copyTxWithGasLimit(tx: TypedTransaction, gasLimit: bigint): TypedTransaction {
  const sender = tx.getSenderAddress()
  const descriptors: Record<PropertyKey, PropertyDescriptor> = {
    ...Object.getOwnPropertyDescriptors(tx),
  }
  delete descriptors.gasLimit
  delete descriptors.cache
  delete descriptors.getSenderAddress
  const copy = Object.create(Object.getPrototypeOf(tx)) as TypedTransaction
  Object.defineProperties(copy, descriptors)
  Object.defineProperties(copy, {
    gasLimit: { value: gasLimit, enumerable: true },
    cache: { value: {}, enumerable: true },
    getSenderAddress: { value: () => sender },
  })
  return copy
}

async function probeGas(vm: VM, opts: EstimateGasOpts, gasLimit: bigint): Promise<RunTxResult> {
  const runOpts = { ...opts }
  delete runOpts.gasCap
  await vm.stateManager.checkpoint()
  try {
    return await runTx(vm, {
      ...runOpts,
      tx: copyTxWithGasLimit(opts.tx, gasLimit),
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
 * intrinsic and calldata-floor gas are used as the lower bound.
 */
export async function estimateGas(vm: VM, opts: EstimateGasOpts): Promise<bigint> {
  const gasCap = opts.gasCap ?? opts.tx.gasLimit
  const minimum = opts.tx.getMinimumGasLimit()
  if (gasCap < minimum) {
    throw EthereumJSErrorWithoutCode(
      `gas cap ${gasCap} is below the transaction minimum gas ${minimum}`,
    )
  }

  const capResult = await probeGas(vm, opts, gasCap)
  const capError = executionError(capResult)
  if (capError !== undefined) throw capError

  let low = minimum
  let high = gasCap
  while (low < high) {
    const midpoint = low + (high - low) / 2n
    let result: RunTxResult
    try {
      result = await probeGas(vm, opts, midpoint)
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
