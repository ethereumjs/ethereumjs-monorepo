import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createEVM } from '@ethereumjs/evm'
import { bytesToBigInt, bytesToHex } from '@ethereumjs/util'

// Bytecode: loop `iterations` times doing ADD, MUL, XOR, MSTORE, MLOAD, then RETURN 32 bytes.
function buildComputeLoop(iterations: number): Uint8Array {
  const hi = (iterations >> 8) & 0xff
  const lo = iterations & 0xff
  return Uint8Array.from([
    0x61,
    hi,
    lo, // PUSH2 iterations   [count]
    0x60,
    0x01, // PUSH1 1            [acc=1, count]
    0x5b, // JUMPDEST (pc=5)    [acc, count]
    0x81, // DUP2               [count, acc, count]
    0x15, // ISZERO
    0x60,
    0x24, // PUSH1 36 (done)
    0x57, // JUMPI
    0x60,
    0x03, // PUSH1 3            [3, acc, count]
    0x02, // MUL                [acc*3, count]
    0x60,
    0x07, // PUSH1 7            [7, acc*3, count]
    0x01, // ADD                [acc', count]
    0x81, // DUP2               [count, acc', count]
    0x18, // XOR                [acc'', count]
    0x80, // DUP1
    0x60,
    0x00, // PUSH1 0
    0x52, // MSTORE             mem[0] = acc''
    0x50, // POP
    0x60,
    0x00, // PUSH1 0
    0x51, // MLOAD              [acc'', count]
    0x90, // SWAP1              [count, acc'']
    0x60,
    0x01, // PUSH1 1
    0x90, // SWAP1
    0x03, // SUB                [count-1, acc'']
    0x90, // SWAP1              [acc'', count-1]
    0x60,
    0x05, // PUSH1 5 (loop)
    0x56, // JUMP
    0x5b, // JUMPDEST (pc=36)   [acc, 0]
    0x60,
    0x00, // PUSH1 0
    0x52, // MSTORE
    0x60,
    0x20, // PUSH1 32
    0x60,
    0x00, // PUSH1 0
    0xf3, // RETURN
  ])
}

const main = async () => {
  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
  const code = buildComputeLoop(1_500)
  const opts = { code, gasLimit: 10_000_000n }

  const classicEvm = await createEVM({ common, binary: false })
  const binaryEvm = await createEVM({ common, binary: true })

  // Warm up both engines so JIT compilation settles before timing
  for (let i = 0; i < 5; i++) {
    await classicEvm.runCode(opts)
    await binaryEvm.runCode(opts)
  }

  const runs = 25
  let t0 = performance.now()
  let classicRes = await classicEvm.runCode(opts)
  for (let i = 1; i < runs; i++) classicRes = await classicEvm.runCode(opts)
  const classicMs = performance.now() - t0

  t0 = performance.now()
  let binaryRes = await binaryEvm.runCode(opts)
  for (let i = 1; i < runs; i++) binaryRes = await binaryEvm.runCode(opts)
  const binaryMs = performance.now() - t0

  if (classicRes.exceptionError !== undefined || binaryRes.exceptionError !== undefined) {
    throw classicRes.exceptionError ?? binaryRes.exceptionError
  }

  const match =
    classicRes.executionGasUsed === binaryRes.executionGasUsed &&
    bytesToHex(classicRes.returnValue) === bytesToHex(binaryRes.returnValue)

  console.log(`Result value : ${bytesToBigInt(binaryRes.returnValue)}`)
  console.log(`Gas used     : ${binaryRes.executionGasUsed} (classic === binary: ${match})`)
  console.log(`Classic EVM  : ${classicMs.toFixed(1)} ms (${runs} runs)`)
  console.log(
    `Binary EVM   : ${binaryMs.toFixed(1)} ms (${runs} runs) -> ${(classicMs / binaryMs).toFixed(1)}x faster`,
  )

  // Automatic fallback: attaching a `step` listener routes frames to the classic interpreter
  let tracedSteps = 0
  const onStep = () => {
    tracedSteps++
  }
  binaryEvm.events.on('step', onStep)
  await binaryEvm.runCode({ code: Uint8Array.from([0x60, 0x02, 0x60, 0x03, 0x01, 0x00]) })
  binaryEvm.events.off('step', onStep)
  console.log(`Fallback trace: captured ${tracedSteps} steps while listener attached`)
}

void main()
