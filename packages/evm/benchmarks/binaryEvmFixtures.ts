import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import {
  Account,
  bigIntToBytes,
  createAddressFromString,
  hexToBytes,
  setLengthLeft,
} from '@ethereumjs/util'

import type { StateManagerInterface } from '@ethereumjs/common'

const OPCODES: Record<string, number> = {
  STOP: 0x00,
  ADD: 0x01,
  MUL: 0x02,
  SUB: 0x03,
  LT: 0x10,
  EQ: 0x14,
  ISZERO: 0x15,
  AND: 0x16,
  OR: 0x17,
  XOR: 0x18,
  SHL: 0x1b,
  SHR: 0x1c,
  CALLDATALOAD: 0x35,
  CALLDATACOPY: 0x37,
  CALLER: 0x33,
  POP: 0x50,
  MLOAD: 0x51,
  MSTORE: 0x52,
  MSTORE8: 0x53,
  SLOAD: 0x54,
  SSTORE: 0x55,
  JUMP: 0x56,
  JUMPI: 0x57,
  MCOPY: 0x5e,
  JUMPDEST: 0x5b,
  PUSH1: 0x60,
  PUSH2: 0x61,
  PUSH4: 0x63,
  PUSH20: 0x73,
  DUP1: 0x80,
  SWAP1: 0x90,
  KECCAK256: 0x20,
  LOG3: 0xa3,
  CALL: 0xf1,
  STATICCALL: 0xfa,
  REVERT: 0xfd,
  RETURN: 0xf3,
}

type AsmLine = { kind: 'label'; name: string } | { kind: 'op'; name: string; args: string[] }

function parseLine(raw: string): AsmLine | undefined {
  const line = raw.split('//')[0]?.trim() ?? ''
  if (line.length === 0) return undefined
  const labelOnly = /^([\w]+):$/.exec(line)
  if (labelOnly) {
    return { kind: 'label', name: labelOnly[1]! }
  }
  const labelOp = /^([\w]+):\s*(.+)$/.exec(line)
  if (labelOp) {
    const rest = labelOp[2]!.trim().split(/\s+/)
    return { kind: 'op', name: rest[0]!, args: rest.slice(1) }
  }
  const parts = line.split(/\s+/)
  return { kind: 'op', name: parts[0]!, args: parts.slice(1) }
}

function parseImmediate(arg: string): number {
  if (arg.startsWith('@')) {
    throw new Error(`Unresolved label ${arg}`)
  }
  if (arg.startsWith('0x') || arg.startsWith('0X')) {
    return Number(BigInt(arg))
  }
  return Number(arg)
}

function instructionSize(line: AsmLine, labels: Map<string, number>): number {
  if (line.kind === 'label') return 0
  const op = line.name.toUpperCase()
  if (op === 'PUSH1') return 2
  if (op === 'PUSH2') {
    const arg = line.args[0]!
    if (arg.startsWith('@')) return 3
    return 3
  }
  if (op === 'PUSH4') return 5
  if (op === 'PUSH20') return 21
  if (OPCODES[op] === undefined) throw new Error(`Unknown opcode ${op}`)
  return 1
}

/** Minimal one-instruction-per-line assembler with `PUSH2 @label` fixups. */
export function assemble(source: string): Uint8Array {
  const lines: AsmLine[] = []
  for (const raw of source.split('\n')) {
    const parsed = parseLine(raw)
    if (parsed !== undefined) lines.push(parsed)
  }

  const labels = new Map<string, number>()
  let pc = 0
  for (const line of lines) {
    if (line.kind === 'label') {
      labels.set(line.name, pc)
      continue
    }
    pc += instructionSize(line, labels)
  }

  const out: number[] = []
  for (const line of lines) {
    if (line.kind === 'label') continue
    const op = line.name.toUpperCase()
    const opcode = OPCODES[op]
    if (opcode === undefined) throw new Error(`Unknown opcode ${op}`)
    if (op === 'PUSH1') {
      out.push(opcode, parseImmediate(line.args[0]!))
      continue
    }
    if (op === 'PUSH2') {
      const arg = line.args[0]!
      const imm = arg.startsWith('@') ? labels.get(arg.slice(1)) : parseImmediate(arg)
      if (imm === undefined) throw new Error(`Unknown label ${arg}`)
      if (imm > 0xffff) throw new Error(`Label ${arg} address ${imm} does not fit PUSH2`)
      out.push(opcode, (imm >> 8) & 0xff, imm & 0xff)
      continue
    }
    if (op === 'PUSH4') {
      const imm = parseImmediate(line.args[0]!)
      out.push(opcode, (imm >> 24) & 0xff, (imm >> 16) & 0xff, (imm >> 8) & 0xff, imm & 0xff)
      continue
    }
    if (op === 'PUSH20') {
      const hex = line.args[0]!.replace(/^0x/i, '')
      if (hex.length !== 40) throw new Error(`PUSH20 requires 20-byte immediate`)
      out.push(opcode)
      for (let i = 0; i < 40; i += 2) {
        out.push(Number.parseInt(hex.slice(i, i + 2), 16))
      }
      continue
    }
    if (line.args.length > 0) throw new Error(`${op} does not take immediates`)
    out.push(opcode)
  }

  return Uint8Array.from(out)
}

const smokeCheck = assemble('PUSH1 0x01\nPUSH1 0x01\nADD\nSTOP')
const smokeWant = hexToBytes('0x600160010100')
if (smokeCheck.length !== smokeWant.length || smokeCheck.some((b, i) => b !== smokeWant[i])) {
  throw new Error('assemble smoke self-check failed')
}

export function pragueCommon(): Common {
  return new Common({ chain: Mainnet, hardfork: Hardfork.Prague })
}

export const TOKEN_ADDR = createAddressFromString('0x' + 'cc'.repeat(20))
export const CALLEE_ADDR = createAddressFromString('0x' + 'dd'.repeat(20))
export const CALLER_ADDR = createAddressFromString('0x' + 'ee'.repeat(20))

const ARITHMETIC_SOURCE = `
PUSH1 0x01
PUSH1 0x00
loop:
JUMPDEST
DUP1
PUSH2 0x1000
SWAP1
LT
ISZERO
PUSH2 @end
JUMPI
SWAP1
PUSH1 0x03
MUL
PUSH1 0x01
SUB
PUSH1 0xff
AND
PUSH1 0x01
SHL
PUSH1 0x01
SHR
PUSH1 0x07
XOR
SWAP1
PUSH1 0x01
ADD
PUSH2 @loop
JUMP
end:
JUMPDEST
STOP
`

function memorySource(expansion: string): string {
  return `
PUSH1 0x01
PUSH2 ${expansion}
MSTORE
PUSH2 0x0100
loop:
JUMPDEST
PUSH1 0xab
PUSH1 0x20
MSTORE8
PUSH1 0x40
MLOAD
PUSH1 0x60
MSTORE
PUSH1 0x20
PUSH1 0x80
PUSH1 0xa0
MCOPY
PUSH1 0x00
CALLDATALOAD
PUSH1 0xc0
MSTORE
PUSH1 0x20
PUSH1 0x00
PUSH1 0xe0
CALLDATACOPY
PUSH1 0x01
SWAP1
SUB
DUP1
PUSH2 @loop
JUMPI
POP
STOP
`
}

const KECCAK_64_SOURCE = `
PUSH1 0x01
PUSH1 0x20
MSTORE
PUSH2 0x0080
loop:
JUMPDEST
PUSH1 0x40
PUSH1 0x00
KECCAK256
POP
PUSH1 0x01
SWAP1
SUB
DUP1
PUSH2 @loop
JUMPI
POP
STOP
`

const KECCAK_1KIB_SOURCE = `
PUSH1 0x01
PUSH2 0x03E0
MSTORE
PUSH2 0x0040
loop:
JUMPDEST
PUSH2 0x0400
PUSH1 0x00
KECCAK256
POP
PUSH1 0x01
SWAP1
SUB
DUP1
PUSH2 @loop
JUMPI
POP
STOP
`

const TOKEN_SOURCE = `
PUSH1 0x00
CALLDATALOAD
PUSH1 0xe0
SHR
DUP1
PUSH4 0xa9059cbb
EQ
PUSH2 @transfer
JUMPI
DUP1
PUSH4 0x70a08231
EQ
PUSH2 @balanceOf
JUMPI
POP
PUSH1 0x00
PUSH1 0x00
REVERT
transfer:
JUMPDEST
POP
PUSH1 0x24
CALLDATALOAD
DUP1
PUSH1 0x00
SLOAD
ADD
PUSH1 0x00
SSTORE
PUSH1 0x01
SLOAD
PUSH1 0x01
ADD
PUSH1 0x01
SSTORE
PUSH1 0x00
MSTORE
PUSH1 0x00
PUSH1 0x00
CALLER
PUSH1 0x20
PUSH1 0x00
LOG3
PUSH4 0x70a08231
PUSH1 0xe0
SHL
PUSH1 0x20
MSTORE
PUSH1 0x00
PUSH1 0x00
PUSH1 0x04
PUSH1 0x20
PUSH1 0x00
PUSH20 ${CALLEE_ADDR.toString()}
PUSH2 0xffff
CALL
ISZERO
PUSH2 @callFailed
JUMPI
STOP
callFailed:
JUMPDEST
PUSH1 0x00
PUSH1 0x00
REVERT
balanceOf:
JUMPDEST
POP
PUSH1 0x00
SLOAD
PUSH1 0x00
MSTORE
PUSH1 0x20
PUSH1 0x00
RETURN
`

const CALLEE_SOURCE = `
PUSH4 0x70a08231
PUSH1 0xe0
SHL
PUSH1 0x00
MSTORE
PUSH1 0x20
PUSH1 0x20
PUSH1 0x04
PUSH1 0x00
PUSH20 ${TOKEN_ADDR.toString()}
PUSH2 0xffff
STATICCALL
ISZERO
PUSH2 @staticFailed
JUMPI
PUSH1 0x00
SLOAD
PUSH1 0x01
ADD
PUSH1 0x00
SSTORE
STOP
staticFailed:
JUMPDEST
PUSH1 0x00
PUSH1 0x00
REVERT
`

export const ARITHMETIC_CODE = assemble(ARITHMETIC_SOURCE)
export const MEMORY_4K_CODE = assemble(memorySource('0x0FE0'))
export const MEMORY_32K_CODE = assemble(memorySource('0x7FE0'))
export const KECCAK_64_CODE = assemble(KECCAK_64_SOURCE)
export const KECCAK_1KIB_CODE = assemble(KECCAK_1KIB_SOURCE)
export const TOKEN_CODE = assemble(TOKEN_SOURCE)
export const CALLEE_CODE = assemble(CALLEE_SOURCE)

/** 128 bytes of 0x11 call data prefix for memory workloads. */
export const MEMORY_CALLDATA = new Uint8Array(128).fill(0x11)

/** ERC-20 transfer(address,uint256) with trailing 0x01 words. */
export const TRANSFER_CALLDATA = (() => {
  const data = new Uint8Array(68)
  data.set(hexToBytes('0xa9059cbb'), 0)
  data[35] = 0x01
  data[67] = 0x01
  return data
})()

export async function runStable(
  stateManager: StateManagerInterface,
  body: () => Promise<void>,
): Promise<void> {
  await stateManager.checkpoint()
  stateManager.originalStorageCache.clear()
  try {
    await body()
  } finally {
    await stateManager.revert()
  }
}

export async function setupContractState(stateManager: StateManagerInterface): Promise<void> {
  await stateManager.putAccount(CALLER_ADDR, new Account(0n, 10n ** 18n))
  await stateManager.putAccount(TOKEN_ADDR, new Account(1n, 0n))
  await stateManager.putAccount(CALLEE_ADDR, new Account(1n, 0n))
  await stateManager.putCode(TOKEN_ADDR, TOKEN_CODE)
  await stateManager.putCode(CALLEE_ADDR, CALLEE_CODE)
  const slot0 = setLengthLeft(bigIntToBytes(1000n), 32)
  await stateManager.putStorage(TOKEN_ADDR, new Uint8Array(32), slot0)
}
