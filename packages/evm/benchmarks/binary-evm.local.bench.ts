import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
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
import { wasmCustomCrypto } from './wasmCustomCrypto.ts'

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
const binarySimpleEvm = await createEVM({ common, binary: true })
const binaryFlatEvm = await createEVM({
  common,
  binary: true,
  stateManager: new FlatStateManager({ common }),
})

const ARITHMETIC_PARAMS = { code: ARITHMETIC_CODE, gasLimit: 2_000_000n }
const MEMORY_4K_PARAMS = { code: MEMORY_4K_CODE, data: MEMORY_CALLDATA, gasLimit: 5_000_000n }
const MEMORY_32K_PARAMS = { code: MEMORY_32K_CODE, data: MEMORY_CALLDATA, gasLimit: 5_000_000n }
const KECCAK_64_PARAMS = { code: KECCAK_64_CODE, gasLimit: 3_000_000n }
const KECCAK_1KIB_PARAMS = { code: KECCAK_1KIB_CODE, gasLimit: 3_000_000n }
const TOKEN_PARAMS = {
  code: TOKEN_CODE,
  to: TOKEN_ADDR,
  caller: CALLER_ADDR,
  data: TRANSFER_CALLDATA,
  gasLimit: 2_000_000n,
}

for (const evm of [simpleEvm, binarySimpleEvm]) {
  await assertStableRunCode(evm, ARITHMETIC_PARAMS, 10_000n)
  await assertStableRunCode(evm, MEMORY_4K_PARAMS, 5_000n)
  await assertStableRunCode(evm, MEMORY_32K_PARAMS, 5_000n)
  await assertStableRunCode(evm, KECCAK_64_PARAMS, 5_000n)
  await assertStableRunCode(evm, KECCAK_1KIB_PARAMS, 5_000n)
}

/** The binary EVM must take the binary path and match classic gas on every workload. */
async function assertBinaryMatchesClassic(
  params: Parameters<NonNullable<EVM['runCode']>>[0],
): Promise<void> {
  const classic = await simpleEvm.runCode!(params)
  const binary = await binarySimpleEvm.runCode!(params)
  if (binary.runState?.interpreter !== undefined) {
    throw new Error('binary smoke: classic interpreter ran (DEBUG=ethjs set?)')
  }
  if (binary.executionGasUsed !== classic.executionGasUsed) {
    throw new Error(`binary smoke gas ${binary.executionGasUsed} vs ${classic.executionGasUsed}`)
  }
}

for (const params of [
  ARITHMETIC_PARAMS,
  MEMORY_4K_PARAMS,
  MEMORY_32K_PARAMS,
  KECCAK_64_PARAMS,
  KECCAK_1KIB_PARAMS,
]) {
  await assertBinaryMatchesClassic(params)
}

async function smokeContract(evm: EVM): Promise<void> {
  await setupContractState(evm.stateManager)
  const params = TOKEN_PARAMS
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
await smokeContract(binarySimpleEvm)
await smokeContract(binaryFlatEvm)

describe('binary-evm classic vs binary', () => {
  bench('classic arithmetic loop', async () => {
    await simpleEvm.runCode!(ARITHMETIC_PARAMS)
  })

  bench('binary arithmetic loop', async () => {
    await binarySimpleEvm.runCode!(ARITHMETIC_PARAMS)
  })

  bench('classic memory copy 4kib', async () => {
    await simpleEvm.runCode!(MEMORY_4K_PARAMS)
  })

  bench('binary memory copy 4kib', async () => {
    await binarySimpleEvm.runCode!(MEMORY_4K_PARAMS)
  })

  bench('classic memory copy 32kib', async () => {
    await simpleEvm.runCode!(MEMORY_32K_PARAMS)
  })

  bench('binary memory copy 32kib', async () => {
    await binarySimpleEvm.runCode!(MEMORY_32K_PARAMS)
  })

  bench('classic keccak256 64b', async () => {
    await simpleEvm.runCode!(KECCAK_64_PARAMS)
  })

  bench('binary keccak256 64b', async () => {
    await binarySimpleEvm.runCode!(KECCAK_64_PARAMS)
  })

  bench('classic keccak256 1kib', async () => {
    await simpleEvm.runCode!(KECCAK_1KIB_PARAMS)
  })

  bench('binary keccak256 1kib', async () => {
    await binarySimpleEvm.runCode!(KECCAK_1KIB_PARAMS)
  })

  bench('classic erc20 simple', async () => {
    await runStable(simpleEvm.stateManager, () => simpleEvm.runCode!(TOKEN_PARAMS))
  })

  bench('binary erc20 simple', async () => {
    await runStable(binarySimpleEvm.stateManager, () => binarySimpleEvm.runCode!(TOKEN_PARAMS))
  })

  bench('classic erc20 flat', async () => {
    await runStable(flatEvm.stateManager, () => flatEvm.runCode!(TOKEN_PARAMS))
  })

  bench('binary erc20 flat', async () => {
    await runStable(binaryFlatEvm.stateManager, () => binaryFlatEvm.runCode!(TOKEN_PARAMS))
  })
})

const wasmCustom = await wasmCustomCrypto()
const wasmCommon = new Common({
  chain: Mainnet,
  hardfork: Hardfork.Prague,
  customCrypto: wasmCustom,
})
const binaryWasmSimple = await createEVM({ common: wasmCommon, binary: true })
const binaryWasmFlat = await createEVM({
  common: wasmCommon,
  binary: true,
  stateManager: new FlatStateManager({ common: wasmCommon }),
})

await assertBinaryMatchesClassic(KECCAK_64_PARAMS)
{
  const wasm64 = await binaryWasmSimple.runCode!(KECCAK_64_PARAMS)
  const ref = await simpleEvm.runCode!(KECCAK_64_PARAMS)
  if (wasm64.exceptionError !== undefined || wasm64.executionGasUsed !== ref.executionGasUsed) {
    throw new Error('wasm keccak64 smoke mismatch')
  }
  if (wasm64.runState?.interpreter !== undefined) {
    throw new Error('wasm keccak64 smoke: classic interpreter ran')
  }
}
{
  const wasm1k = await binaryWasmSimple.runCode!(KECCAK_1KIB_PARAMS)
  const ref = await simpleEvm.runCode!(KECCAK_1KIB_PARAMS)
  if (wasm1k.exceptionError !== undefined || wasm1k.executionGasUsed !== ref.executionGasUsed) {
    throw new Error('wasm keccak1k smoke mismatch')
  }
  if (wasm1k.runState?.interpreter !== undefined) {
    throw new Error('wasm keccak1k smoke: classic interpreter ran')
  }
}

let pureJsContractSmokeGas = 0n
await smokeContract(binarySimpleEvm)
await runStable(binarySimpleEvm.stateManager, async () => {
  const res = await binarySimpleEvm.runCode!(TOKEN_PARAMS)
  if (res.exceptionError !== undefined) {
    throw new Error('pure-js binary contract smoke failed')
  }
  pureJsContractSmokeGas = res.executionGasUsed
})
await smokeContract(binaryWasmSimple)
await runStable(binaryWasmSimple.stateManager, async () => {
  const res = await binaryWasmSimple.runCode!(TOKEN_PARAMS)
  if (res.exceptionError !== undefined || res.executionGasUsed !== pureJsContractSmokeGas) {
    throw new Error(
      `wasm erc20 simple smoke gas ${res.executionGasUsed} vs ${pureJsContractSmokeGas}`,
    )
  }
})
await smokeContract(binaryWasmFlat)
await runStable(binaryWasmFlat.stateManager, async () => {
  const res = await binaryWasmFlat.runCode!(TOKEN_PARAMS)
  if (res.exceptionError !== undefined || res.executionGasUsed !== pureJsContractSmokeGas) {
    throw new Error(
      `wasm erc20 flat smoke gas ${res.executionGasUsed} vs ${pureJsContractSmokeGas}`,
    )
  }
})

describe('binary-evm wasm pairing', () => {
  bench('binary+wasm keccak256 64b', async () => {
    await binaryWasmSimple.runCode!(KECCAK_64_PARAMS)
  })

  bench('binary+wasm keccak256 1kib', async () => {
    await binaryWasmSimple.runCode!(KECCAK_1KIB_PARAMS)
  })

  bench('binary+wasm erc20 simple', async () => {
    await runStable(binaryWasmSimple.stateManager, async () => {
      await binaryWasmSimple.runCode!(TOKEN_PARAMS)
    })
  })

  bench('binary+wasm erc20 flat', async () => {
    await runStable(binaryWasmFlat.stateManager, async () => {
      await binaryWasmFlat.runCode!(TOKEN_PARAMS)
    })
  })
})
