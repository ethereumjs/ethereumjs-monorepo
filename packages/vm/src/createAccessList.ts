import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'

import { runTx } from './runTx.ts'
import { withTxOverrides } from './txOverride.ts'

import type { AccessList } from '@ethereumjs/tx'
import type { Address } from '@ethereumjs/util'
import type { RunTxOpts } from './types.ts'
import type { VM } from './vm.ts'

/** Result of EIP-2930 access-list generation. */
export type CreateAccessListResult = {
  accessList: AccessList
  gasUsed: bigint
  error?: Error
  returnValue?: Uint8Array
}

/** Options for {@link createAccessList}. */
export type CreateAccessListOpts = Omit<RunTxOpts, 'reportAccessList'> & {
  /** Sender to simulate from. Required for unsigned transactions. */
  sender?: Address
}

/**
 * Execute a transaction with warm-access reporting and return its EIP-2930 access list.
 *
 * Execution is reverted after reporting, so the VM state is unchanged. The list comes from
 * a single run; unlike Geth, this does not re-run until the list is stable.
 */
export async function createAccessList(
  vm: VM,
  opts: CreateAccessListOpts,
): Promise<CreateAccessListResult> {
  await vm.stateManager.checkpoint()
  try {
    const { sender, ...runOpts } = opts
    const tx = sender === undefined ? opts.tx : withTxOverrides(opts.tx, { sender })
    const result = await runTx(vm, { ...runOpts, tx, reportAccessList: true })
    const exception = result.execResult.exceptionError
    const output: CreateAccessListResult = {
      accessList: result.accessList ?? [],
      gasUsed: result.totalGasSpent,
    }
    if (exception !== undefined) {
      output.error = EthereumJSErrorWithoutCode(exception.error)
      output.returnValue = result.execResult.returnValue
    }
    return output
  } catch (error) {
    return {
      accessList: [],
      gasUsed: 0n,
      error: error instanceof Error ? error : EthereumJSErrorWithoutCode(String(error)),
    }
  } finally {
    await vm.stateManager.revert()
  }
}
