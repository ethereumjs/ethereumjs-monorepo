import { FlatStateManager } from '@ethereumjs/statemanager'
import { bench, describe } from 'vitest'

import { createEVM } from '../src/index.ts'

import {
  ARITHMETIC_CODE,
  CALLER_ADDR,
  KECCAK_1KIB_CODE,
  KECCAK_64_CODE,
  MEMORY_32K_CODE,
  MEMORY_4K_CODE,
  MEMORY_CALLDATA,
  TOKEN_ADDR,
  TOKEN_CODE,
  TRANSFER_CALLDATA,
  pragueCommon,
  runStable,
  setupContractState,
} from './binaryEvmFixtures.ts'

import type { EVM } from '../src/index.ts'

const common = pragueCommon()

async function assertStableRunCode(
  evm: EVM,
  params: Parameters<NonNullable<EVM['runCode']>>[0],
  gasFloor: bigint,
): Promise<void> {
  await evm.runCode!(params)
  const a = await evm.runCode!(params)
  const b = await evm.runCode!(params)
  if (a.exceptionError !== undefined || b.exceptionError !== undefined) {
    throw new Error(`smoke failed: ${a.exceptionError ?? b.exceptionError}`)
  }
  if (a.executionGasUsed !== b.executionGasUsed) {
    throw new Error(`smoke gas mismatch: ${a.executionGasUsed} vs ${b.executionGasUsed}`)
  }
  if (a.executionGasUsed <= gasFloor) {
    throw new Error(`smoke gas floor: ${a.executionGasUsed} <= ${gasFloor}`)
  }
}

const simpleEvm = await createEVM({ common })
const flatState = new FlatStateManager({ common })
const flatEvm = await createEVM({ common, stateManager: flatState })

await assertStableRunCode(simpleEvm, { code: ARITHMETIC_CODE, gasLimit: 2_000_000n }, 10_000n)
await assertStableRunCode(
  simpleEvm,
  { code: MEMORY_4K_CODE, data: MEMORY_CALLDATA, gasLimit: 5_000_000n },
  5_000n,
)
await assertStableRunCode(
  simpleEvm,
  { code: MEMORY_32K_CODE, data: MEMORY_CALLDATA, gasLimit: 5_000_000n },
  5_000n,
)
await assertStableRunCode(simpleEvm, { code: KECCAK_64_CODE, gasLimit: 3_000_000n }, 5_000n)
await assertStableRunCode(simpleEvm, { code: KECCAK_1KIB_CODE, gasLimit: 3_000_000n }, 5_000n)

async function smokeContract(evm: EVM): Promise<void> {
  await setupContractState(evm.stateManager)
  const params = {
    code: TOKEN_CODE,
    to: TOKEN_ADDR,
    caller: CALLER_ADDR,
    data: TRANSFER_CALLDATA,
    gasLimit: 2_000_000n,
  }
  await runStable(evm.stateManager, async () => {
    const warmup = await evm.runCode!(params)
    if (warmup.exceptionError !== undefined) {
      throw new Error(`contract warmup failed: ${warmup.exceptionError.error}`)
    }
  })
  let gasA = 0n
  let gasB = 0n
  await runStable(evm.stateManager, async () => {
    const res = await evm.runCode!(params)
    if (res.exceptionError !== undefined) {
      throw new Error(`contract smoke A failed: ${res.exceptionError.error}`)
    }
    if ((res.logs?.length ?? 0) !== 1) {
      throw new Error(`contract smoke A expected 1 LOG3, got ${res.logs?.length ?? 0}`)
    }
    gasA = res.executionGasUsed
  })
  await runStable(evm.stateManager, async () => {
    const res = await evm.runCode!(params)
    if (res.exceptionError !== undefined) {
      throw new Error(`contract smoke B failed: ${res.exceptionError.error}`)
    }
    if ((res.logs?.length ?? 0) !== 1) {
      throw new Error(`contract smoke B expected 1 LOG3, got ${res.logs?.length ?? 0}`)
    }
    gasB = res.executionGasUsed
  })
  if (gasA !== gasB || gasA <= 5_000n) {
    throw new Error(`contract smoke gas ${gasA} vs ${gasB}`)
  }
}

await smokeContract(simpleEvm)
await smokeContract(flatEvm)

describe('binary-evm classic baseline', () => {
  bench('classic arithmetic loop', async () => {
    await simpleEvm.runCode!({ code: ARITHMETIC_CODE, gasLimit: 2_000_000n })
  })

  bench('classic memory copy 4kib', async () => {
    await simpleEvm.runCode!({
      code: MEMORY_4K_CODE,
      data: MEMORY_CALLDATA,
      gasLimit: 5_000_000n,
    })
  })

  bench('classic memory copy 32kib', async () => {
    await simpleEvm.runCode!({
      code: MEMORY_32K_CODE,
      data: MEMORY_CALLDATA,
      gasLimit: 5_000_000n,
    })
  })

  bench('classic keccak256 64b', async () => {
    await simpleEvm.runCode!({ code: KECCAK_64_CODE, gasLimit: 3_000_000n })
  })

  bench('classic keccak256 1kib', async () => {
    await simpleEvm.runCode!({ code: KECCAK_1KIB_CODE, gasLimit: 3_000_000n })
  })

  bench('classic erc20 simple', async () => {
    const params = {
      code: TOKEN_CODE,
      to: TOKEN_ADDR,
      caller: CALLER_ADDR,
      data: TRANSFER_CALLDATA,
      gasLimit: 2_000_000n,
    }
    await runStable(simpleEvm.stateManager, () => simpleEvm.runCode!(params))
  })

  bench('classic erc20 flat', async () => {
    const params = {
      code: TOKEN_CODE,
      to: TOKEN_ADDR,
      caller: CALLER_ADDR,
      data: TRANSFER_CALLDATA,
      gasLimit: 2_000_000n,
    }
    await runStable(flatEvm.stateManager, () => flatEvm.runCode!(params))
  })
})
