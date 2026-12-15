import { createEVM } from '@ethereumjs/evm'
import { type FlatStateManager, StateMissUnavailableError } from '@ethereumjs/statemanager'
import { type TypedTransaction, createTx } from '@ethereumjs/tx'
import { bytesToHex } from '@ethereumjs/util'
import { createAccessList, createVM, estimateGas } from '@ethereumjs/vm'

import { dataHex, quantityHex } from '../rpc/quantities.ts'

import { buildExecutionBlock, gasCapForContext } from './blockContext.ts'
import { type ParsedRpcCall, parseRpcTxObject } from './callParams.ts'
import {
  type EnqueueSandboxOpts,
  SandboxQueueSaturatedError,
  enqueueSandbox,
  resolveSandboxOpts,
} from './queue.ts'
import { formatExecutionReverted } from './revertReason.ts'
import { applyStateOverride } from './stateOverride.ts'

import type { ChainConfig } from '@ethereumjs/common'
import type { RpcBlockWindowStore } from '../rpc/blockWindowStore.ts'
import type { JsonRpcError } from '../rpc/types.ts'
import type { EthySpine } from '../spine/types.ts'

export type ExecutionOutcome = { result: unknown } | { error: JsonRpcError }

export type EthySandbox = {
  runEthCall: (
    tx: unknown,
    stateOverride?: unknown,
    laneOpts?: EnqueueSandboxOpts,
  ) => Promise<ExecutionOutcome>
  runEstimateGas: (
    tx: unknown,
    stateOverride?: unknown,
    laneOpts?: EnqueueSandboxOpts,
  ) => Promise<ExecutionOutcome>
  runCreateAccessList: (
    tx: unknown,
    stateOverride?: unknown,
    laneOpts?: EnqueueSandboxOpts,
  ) => Promise<ExecutionOutcome>
  runSimulateCall: (
    parsed: ParsedRpcCall,
    laneOpts?: EnqueueSandboxOpts,
  ) => Promise<{
    gasUsed: bigint
    returnData: Uint8Array
    logs: { address: string; topics: string[]; data: string }[]
    overlay: FlatStateManager
    execError?: JsonRpcError
  }>
}

function err(code: number, message: string, data?: unknown): { error: JsonRpcError } {
  return { error: { code, message, data } }
}

function mapThrownToRpc(e: unknown): { error: JsonRpcError } | undefined {
  if (e instanceof SandboxQueueSaturatedError) {
    return err(e.code, e.message)
  }
  if (e instanceof StateMissUnavailableError) {
    return err(-32000, 'State witness unavailable for open-world key; retry')
  }
  if (e instanceof Error && e.message.startsWith('State miss unavailable')) {
    return err(-32000, 'State witness unavailable for open-world key; retry')
  }
  if (e instanceof Error && e.message === 'EVM sandbox timed out') {
    return err(-32000, 'EVM sandbox timed out')
  }
  return undefined
}

async function prepareOverlay(
  root: FlatStateManager,
  stateOverride: unknown,
  laneOpts?: EnqueueSandboxOpts,
): Promise<{ overlay: FlatStateManager } | { error: JsonRpcError }> {
  const { resolutionPolicy } = resolveSandboxOpts(laneOpts)
  const overlay = root.shallowCopy({ resolutionPolicy }) as FlatStateManager
  try {
    const applied = await applyStateOverride(overlay, stateOverride)
    if ('error' in applied) return applied
    return { overlay }
  } catch (e) {
    const mapped = mapThrownToRpc(e)
    if (mapped !== undefined) return mapped
    throw e
  }
}

function buildUnsignedTx(
  parsed: ParsedRpcCall,
  common: ReturnType<typeof buildExecutionBlock>['common'],
  baseFee: bigint,
  gasLimitOverride?: bigint,
): { tx: TypedTransaction } | { error: JsonRpcError } {
  const gasLimit = gasLimitOverride ?? parsed.gasLimit ?? 30_000_000n
  const maxFee = parsed.maxFeePerGas ?? parsed.gasPrice ?? (baseFee > 0n ? baseFee : 1_000_000_000n)
  const maxPrio = parsed.maxPriorityFeePerGas ?? 0n
  const txData: Record<string, unknown> = {
    to: parsed.to?.toString(),
    data: parsed.data.length > 0 ? bytesToHex(parsed.data) : undefined,
    value: parsed.value,
    gasLimit,
    maxFeePerGas: maxFee,
    maxPriorityFeePerGas: maxPrio,
    type: 2,
  }
  if (parsed.accessList !== undefined && parsed.accessList.length > 0) {
    txData.accessList = parsed.accessList.map((row) => ({
      address: row.address.toString(),
      storageKeys: row.storageKeys.map((k) => bytesToHex(k)),
    }))
  }
  if (parsed.gasPrice !== undefined && parsed.maxFeePerGas === undefined) {
    txData.type = parsed.accessList !== undefined && parsed.accessList.length > 0 ? 1 : 0
    txData.gasPrice = parsed.gasPrice
    delete txData.maxFeePerGas
    delete txData.maxPriorityFeePerGas
  }
  try {
    const tx = createTx(txData as never, { common })
    return { tx }
  } catch (e: unknown) {
    return err(-32602, (e as Error).message)
  }
}

export function createEthySandbox(opts: {
  spine: EthySpine
  stateManager: FlatStateManager
  chain: ChainConfig
  hardfork: string | (() => string)
  blockWindow: RpcBlockWindowStore
}): EthySandbox {
  const { spine, stateManager, chain, blockWindow } = opts
  const currentHardfork =
    typeof opts.hardfork === 'function' ? opts.hardfork : () => opts.hardfork as string

  const catchSandboxError = (e: unknown): ExecutionOutcome => {
    const mapped = mapThrownToRpc(e)
    if (mapped !== undefined) return mapped
    return err(-32000, e instanceof Error ? e.message : 'evm error')
  }

  return {
    runEthCall(txObj, stateOverride, laneOpts) {
      return enqueueSandbox(async () => {
        try {
          const parsed = parseRpcTxObject(txObj)
          if ('error' in parsed) return parsed
          const prep = await prepareOverlay(stateManager, stateOverride, laneOpts)
          if ('error' in prep) return prep
          const liveHf = currentHardfork()
          const { block, common, baseFee } = buildExecutionBlock(spine, chain, liveHf, blockWindow)
          const gasLimit = gasCapForContext(blockWindow, chain, liveHf, parsed.parsed.gasLimit)
          let gasPrice = parsed.parsed.gasPrice ?? baseFee
          if (parsed.parsed.gasPrice === undefined && parsed.parsed.maxFeePerGas !== undefined) {
            const maxPrio = parsed.parsed.maxPriorityFeePerGas ?? 0n
            const cap = baseFee + maxPrio
            gasPrice = parsed.parsed.maxFeePerGas < cap ? parsed.parsed.maxFeePerGas : cap
          }
          const evm = await createEVM({ common, stateManager: prep.overlay })
          if (parsed.parsed.accessList !== undefined) {
            for (const row of parsed.parsed.accessList) {
              evm.journal.addAlwaysWarmAddress(row.address.toString())
              for (const slot of row.storageKeys) {
                evm.journal.addAlwaysWarmSlot(row.address.toString(), bytesToHex(slot))
              }
            }
          }
          const result = await evm.runCall({
            caller: parsed.parsed.from,
            to: parsed.parsed.to,
            data: parsed.parsed.data,
            value: parsed.parsed.value,
            gasLimit,
            gasPrice,
            block,
            skipBalance: true,
          })
          if (result.execResult.exceptionError !== undefined) {
            const rev = result.execResult.exceptionError.error
            if (rev === 'revert') {
              const msg = formatExecutionReverted(result.execResult.returnValue)
              return err(3, msg, dataHex(result.execResult.returnValue))
            }
            return err(-32000, rev)
          }
          return { result: dataHex(result.execResult.returnValue) }
        } catch (e) {
          return catchSandboxError(e)
        }
      }, laneOpts).catch(catchSandboxError)
    },

    runEstimateGas(txObj, stateOverride, laneOpts) {
      return enqueueSandbox(async () => {
        try {
          const parsed = parseRpcTxObject(txObj)
          if ('error' in parsed) return parsed
          const prep = await prepareOverlay(stateManager, stateOverride, laneOpts)
          if ('error' in prep) return prep
          const liveHf = currentHardfork()
          const { block, common, baseFee } = buildExecutionBlock(spine, chain, liveHf, blockWindow)
          const cap = gasCapForContext(blockWindow, chain, liveHf, parsed.parsed.gasLimit)
          const built = buildUnsignedTx(parsed.parsed, common, baseFee, cap)
          if ('error' in built) return built
          const vm = await createVM({ common, stateManager: prep.overlay })
          const gas = await estimateGas(vm, {
            tx: built.tx,
            sender: parsed.parsed.from,
            block,
            gasCap: cap,
            skipNonce: true,
            skipBalance: true,
            skipBlockGasLimitValidation: true,
          })
          return { result: quantityHex(gas) }
        } catch (e) {
          const revertErr = e as Error & { returnValue?: Uint8Array }
          if (revertErr instanceof Error && revertErr.message === 'revert') {
            const ret = revertErr.returnValue ?? new Uint8Array(0)
            return err(3, formatExecutionReverted(ret), dataHex(ret))
          }
          return catchSandboxError(e)
        }
      }, laneOpts).catch(catchSandboxError)
    },

    runCreateAccessList(txObj, stateOverride, laneOpts) {
      return enqueueSandbox(async () => {
        try {
          const parsed = parseRpcTxObject(txObj)
          if ('error' in parsed) return parsed
          const prep = await prepareOverlay(stateManager, stateOverride, laneOpts)
          if ('error' in prep) return prep
          const liveHf = currentHardfork()
          const { block, common, baseFee } = buildExecutionBlock(spine, chain, liveHf, blockWindow)
          const cap = gasCapForContext(blockWindow, chain, liveHf, parsed.parsed.gasLimit)
          const built = buildUnsignedTx(parsed.parsed, common, baseFee, cap)
          if ('error' in built) return built
          const vm = await createVM({ common, stateManager: prep.overlay })
          const generated = await createAccessList(vm, {
            tx: built.tx,
            sender: parsed.parsed.from,
            block,
            skipNonce: true,
            skipBalance: true,
            skipBlockGasLimitValidation: true,
          })
          if (generated.error !== undefined) {
            return mapThrownToRpc(generated.error) ?? err(-32000, generated.error.message)
          }
          return {
            result: {
              accessList: generated.accessList,
              gasUsed: quantityHex(generated.gasUsed),
            },
          }
        } catch (e) {
          return catchSandboxError(e)
        }
      }, laneOpts).catch(catchSandboxError)
    },

    runSimulateCall(parsed, laneOpts) {
      const simulateError = (e: unknown) => {
        const mapped = mapThrownToRpc(e)
        if (mapped !== undefined) {
          return {
            gasUsed: 0n,
            returnData: new Uint8Array(),
            logs: [],
            overlay: stateManager.shallowCopy() as FlatStateManager,
            execError: mapped.error,
          }
        }
        throw e
      }
      return enqueueSandbox(async () => {
        try {
          const prep = await prepareOverlay(stateManager, undefined, laneOpts)
          if ('error' in prep) {
            return {
              gasUsed: 0n,
              returnData: new Uint8Array(),
              logs: [],
              overlay: stateManager.shallowCopy() as FlatStateManager,
              execError: prep.error,
            }
          }
          const liveHf = currentHardfork()
          const { block, common, baseFee } = buildExecutionBlock(spine, chain, liveHf, blockWindow)
          const gasLimit = gasCapForContext(blockWindow, chain, liveHf)
          const gasPrice = baseFee
          const evm = await createEVM({ common, stateManager: prep.overlay })
          const result = await evm.runCall({
            caller: parsed.from,
            to: parsed.to,
            data: parsed.data,
            value: parsed.value,
            gasLimit,
            gasPrice,
            block,
            skipBalance: true,
          })
          const logs =
            result.execResult.logs?.map((row) => ({
              address: dataHex(row[0] ?? new Uint8Array()),
              topics: row[1]?.map((t) => dataHex(t)) ?? [],
              data: dataHex(row[2] ?? new Uint8Array()),
            })) ?? []
          if (result.execResult.exceptionError !== undefined) {
            const rev = result.execResult.exceptionError.error
            const execError =
              rev === 'revert'
                ? err(3, formatExecutionReverted(result.execResult.returnValue))
                : err(-32000, rev)
            return {
              gasUsed: result.execResult.executionGasUsed,
              returnData: result.execResult.returnValue,
              logs,
              overlay: prep.overlay,
              execError: execError.error,
            }
          }
          return {
            gasUsed: result.execResult.executionGasUsed,
            returnData: result.execResult.returnValue,
            logs,
            overlay: prep.overlay,
          }
        } catch (e) {
          return simulateError(e)
        }
      }, laneOpts).catch(simulateError)
    },
  }
}
