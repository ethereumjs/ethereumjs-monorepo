import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import {
  bigIntToBytes,
  bytesToBigInt,
  bytesToHex,
  createAddressFromString,
  generateAddress,
  generateAddress2,
  hexToBytes,
  isDebugEnabled,
  setLengthLeft,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createEVM } from '../../src/index.ts'
import { Stack } from '../../src/stack.ts'
import { RETURN_TOP, pushBigInt as p } from '../bytecodeHelpers.ts'

import { type AccountSetup, dumpState, enginePair, setupAccounts } from './enginePair.ts'

import type { Address, PrefixedHexString } from '@ethereumjs/util'
import type { Block, EVMResult, EVMRunCallOpts } from '../../src/types.ts'

/** `npm run coverage` sets `DEBUG=ethjs`, which routes `binary: true` to the classic interpreter. */
const BINARY_ACTIVE = !isDebugEnabled('ethjs')

const FORKS: Hardfork[] = [
  Hardfork.Chainstart,
  Hardfork.Homestead,
  Hardfork.TangerineWhistle,
  Hardfork.SpuriousDragon,
  Hardfork.Byzantium,
  Hardfork.Constantinople,
  Hardfork.Petersburg,
  Hardfork.Istanbul,
  Hardfork.Berlin,
  Hardfork.London,
  Hardfork.Paris,
  Hardfork.Shanghai,
  Hardfork.Cancun,
  Hardfork.Prague,
  Hardfork.Osaka,
]

const forkIndex = (fork: Hardfork) => FORKS.indexOf(fork)
const atLeast = (fork: Hardfork, min: Hardfork) => forkIndex(fork) >= forkIndex(min)

const MAX = 2n ** 256n - 1n
const MIN_NEG = 2n ** 255n
const neg = (x: bigint) => (2n ** 256n - x) & MAX

const CALLER = createAddressFromString('0xcc000000000000000000000000000000000000cc')
const TARGET = createAddressFromString('0x1000000000000000000000000000000000000001')
const OTHER = createAddressFromString('0x2000000000000000000000000000000000000002')
const THIRD = createAddressFromString('0x3000000000000000000000000000000000000003')
const MISSING = createAddressFromString('0x4000000000000000000000000000000000000004')
const COINBASE = createAddressFromString('0x5000000000000000000000000000000000000005')
const IDENTITY = createAddressFromString('0x0000000000000000000000000000000000000004')
const SHA256 = createAddressFromString('0x0000000000000000000000000000000000000002')

const TARGET_NONCE = 1n
const TARGET_BALANCE = 1000n
const PATTERN = 0x0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20n

const hex = (s: string) => hexToBytes(`0x${s}`)
const p20 = (address: Address) => `73${address.toString().slice(2)}`

/** Stores the top `n` stack words at memory 0, 32, … and returns them. */
function returnWords(n: number): string {
  let s = ''
  for (let i = 0; i < n; i++) s += `${p(BigInt(i * 32))}52`
  return `${s}${p(BigInt(n * 32))}${p(0n)}f3`
}

/** `RETURN(0, size)` */
const returnMemory = (size: number) => `${p(BigInt(size))}${p(0n)}f3`

type CallOpcode = 'f1' | 'f2' | 'f4' | 'fa'

function call(
  opcode: CallOpcode,
  to: Address | string,
  o: {
    gas?: bigint
    value?: bigint
    inOff?: number
    inLen?: number
    outOff?: number
    outLen?: number
  } = {},
): string {
  const withValue = opcode === 'f1' || opcode === 'f2'
  return [
    p(BigInt(o.outLen ?? 0)),
    p(BigInt(o.outOff ?? 0)),
    p(BigInt(o.inLen ?? 0)),
    p(BigInt(o.inOff ?? 0)),
    withValue ? p(o.value ?? 0n) : '',
    typeof to === 'string' ? to : p20(to),
    o.gas === undefined ? '5a' : p(o.gas),
    opcode,
  ].join('')
}

/** Places `code` right-aligned in the word at memory 0; returns the start offset. */
function codeToMemory(code: string): { prefix: string; offset: number; size: number } {
  const size = code.length / 2
  if (size > 32) throw new Error('codeToMemory(): code longer than one word')
  return { prefix: `${(0x5f + size).toString(16)}${code}${p(0n)}52`, offset: 32 - size, size }
}

/** `PUSH10 runtime, MSTORE at 0, RETURN(22, 10)` — runtime returns 42. */
const RUNTIME_42 = '602a60005260206000f3'
const INIT_42 = `69${RUNTIME_42}600052600a6016f3`

const FIXTURE_BLOCK: Block = {
  header: {
    number: 1000n,
    coinbase: COINBASE,
    timestamp: 1_700_000_000n,
    difficulty: 123_456n,
    prevRandao: hex('ab'.repeat(32)),
    gasLimit: 30_000_000n,
    baseFeePerGas: 7n,
    slotNumber: 99n,
    getBlobGasPrice: () => 3n,
  },
}

const BLOB_HASHES: PrefixedHexString[] = [`0x01${'cd'.repeat(31)}`, `0x01${'ef'.repeat(31)}`]

type DiffCase = {
  name: string
  code: string
  accounts?: AccountSetup[]
  /** Storage preset on `TARGET`. */
  storage?: [bigint, bigint][]
  data?: string
  value?: bigint
  gasLimit?: bigint
  isStatic?: boolean
  block?: Block
  blobVersionedHashes?: PrefixedHexString[]
  slots?: bigint[]
  addresses?: Address[]
  forks?: Hardfork[]
  eips?: number[]
  compareStack?: boolean
  check?: (res: EVMResult, fork: Hardfork, gasLimit: bigint) => void
}

async function runDiff(fork: Hardfork, c: DiffCase): Promise<void> {
  const common = new Common({ chain: Mainnet, hardfork: fork, eips: c.eips })
  const { classic, binary } = await enginePair(common)
  const accounts: AccountSetup[] = [
    { address: CALLER, balance: 10n ** 20n },
    {
      address: TARGET,
      nonce: TARGET_NONCE,
      balance: TARGET_BALANCE,
      code: hex(c.code),
      storage: c.storage,
    },
    ...(c.accounts ?? []),
  ]
  await setupAccounts(classic, accounts)
  await setupAccounts(binary, accounts)

  const gasLimit = c.gasLimit ?? 1_000_000n
  const opts = (): EVMRunCallOpts => ({
    caller: CALLER,
    origin: CALLER,
    to: TARGET,
    gasPrice: 10n,
    value: c.value ?? 0n,
    data: c.data === undefined ? undefined : hex(c.data),
    gasLimit,
    isStatic: c.isStatic,
    block: c.block,
    blobVersionedHashes: c.blobVersionedHashes,
  })
  const a = await classic.runCall(opts())
  const b = await binary.runCall(opts())

  assert.isDefined(a.execResult.runState?.interpreter, 'classic interpreter ran')
  if (BINARY_ACTIVE) {
    assert.isUndefined(b.execResult.runState?.interpreter, 'binary interpreter ran')
  }

  const x = a.execResult
  const y = b.execResult
  assert.strictEqual(y.exceptionError?.error, x.exceptionError?.error, 'exceptionError')
  assert.strictEqual(y.executionGasUsed, x.executionGasUsed, 'executionGasUsed')
  assert.strictEqual(y.gas, x.gas, 'gas')
  assert.strictEqual(y.gasRefund, x.gasRefund, 'gasRefund')
  assert.strictEqual(bytesToHex(y.returnValue), bytesToHex(x.returnValue), 'returnValue')
  assert.deepEqual(y.logs, x.logs, 'logs')
  assert.deepEqual(y.selfdestruct, x.selfdestruct, 'selfdestruct')
  assert.deepEqual(y.createdAddresses, x.createdAddresses, 'createdAddresses')
  assert.strictEqual(b.createdAddress?.toString(), a.createdAddress?.toString(), 'createdAddress')
  if (c.compareStack === true) {
    assert.deepEqual(y.runState?.stack.getStack(), x.runState?.stack.getStack(), 'stack')
  }

  const addresses = [CALLER, TARGET, ...accounts.slice(2).map((s) => s.address)]
  addresses.push(...(c.addresses ?? []))
  const slots = c.slots ?? [0n, 1n, 2n, 3n]
  assert.deepEqual(
    await dumpState(binary, addresses, slots),
    await dumpState(classic, addresses, slots),
    'state',
  )

  c.check?.(b, fork, gasLimit)
}

function defineCases(group: string, cases: DiffCase[]): void {
  describe(`binary differential: ${group}`, () => {
    for (const c of cases) {
      for (const fork of c.forks ?? FORKS) {
        it(`${fork} ${c.name}`, async () => {
          await runDiff(fork, c)
        })
      }
    }
  })
}

const errorOf = (res: EVMResult) => res.execResult.exceptionError?.error

// --- Arithmetic and bitwise ---

const PAIRS: [bigint, bigint][] = [
  [0n, 0n],
  [1n, 0n],
  [5n, 0n],
  [0n, 1n],
  [MAX, 1n],
  [MAX, MAX],
  [MIN_NEG, MAX],
  [neg(7n), 3n],
  [7n, neg(3n)],
  [neg(7n), neg(3n)],
  [neg(7n), 0n],
  [3n, MIN_NEG],
  [2n, 255n],
  [2n, 96n],
  [0n, 0x80n],
  [0n, 0x7fn],
  [1n, 0x8000n],
  [30n, MAX >> 8n],
  [31n, 0x80n],
  [32n, 0xffn],
  [255n, MIN_NEG],
  [256n, 1n],
  [257n, MAX],
]

const BINARY_OPS: [string, string][] = [
  ['ADD', '01'],
  ['MUL', '02'],
  ['SUB', '03'],
  ['DIV', '04'],
  ['SDIV', '05'],
  ['MOD', '06'],
  ['SMOD', '07'],
  ['EXP', '0a'],
  ['SIGNEXTEND', '0b'],
  ['LT', '10'],
  ['GT', '11'],
  ['SLT', '12'],
  ['SGT', '13'],
  ['EQ', '14'],
  ['AND', '16'],
  ['OR', '17'],
  ['XOR', '18'],
  ['BYTE', '1a'],
  ['SHL', '1b'],
  ['SHR', '1c'],
  ['SAR', '1d'],
]

const TRIPLES: [bigint, bigint, bigint][] = [
  [1n, 2n, 0n],
  [MAX, MAX, 0n],
  [MAX, MAX, 7n],
  [MAX, 2n, MAX],
  [10n, 10n, 8n],
  [MIN_NEG, MIN_NEG, 3n],
  [0n, 5n, 1n],
]

const UNARY_VALUES = [0n, 1n, 3n, 0x80n, 1n << 128n, 2n ** 200n, MIN_NEG, MAX]

defineCases('arithmetic and bitwise', [
  ...BINARY_OPS.map(([name, op]) => ({
    name,
    code: PAIRS.map(([a, b]) => `${p(b)}${p(a)}${op}`).join('') + returnWords(PAIRS.length),
  })),
  ...(
    [
      ['ADDMOD', '08'],
      ['MULMOD', '09'],
    ] as const
  ).map(([name, op]) => ({
    name,
    code:
      TRIPLES.map(([a, b, n]) => `${p(n)}${p(b)}${p(a)}${op}`).join('') +
      returnWords(TRIPLES.length),
  })),
  ...(
    [
      ['ISZERO', '15'],
      ['NOT', '19'],
      ['CLZ', '1e'],
    ] as const
  ).map(([name, op]) => ({
    name,
    code: UNARY_VALUES.map((v) => `${p(v)}${op}`).join('') + returnWords(UNARY_VALUES.length),
    check:
      name === 'CLZ'
        ? (res: EVMResult, fork: Hardfork) => {
            if (fork === Hardfork.Osaka) {
              assert.isUndefined(errorOf(res))
            } else {
              assert.include(errorOf(res), 'invalid opcode')
            }
          }
        : undefined,
  })),
  {
    name: 'EXP exponent 0 and 2**255',
    code: `${p(0n)}${p(3n)}0a${p(MIN_NEG)}${p(3n)}0a${p(MIN_NEG)}${p(0n)}0a${returnWords(3)}`,
  },
])

// --- PUSH / DUP / SWAP ---

let allPushes = ''
for (let n = 1; n <= 32; n++) {
  let bytes = ''
  for (let j = 0; j < n; j++) bytes += ((n * 7 + j) & 0xff).toString(16).padStart(2, '0')
  allPushes += `${(0x5f + n).toString(16)}${bytes}`
}

defineCases('push dup swap', [
  { name: 'PUSH1-PUSH32', code: allPushes + returnWords(32) },
  { name: 'PUSH1 truncated at last byte', code: '600160', compareStack: true },
  { name: 'PUSH32 truncated', code: '7f0102', compareStack: true },
  { name: 'DUP1 underflow', code: '80' },
  { name: 'SWAP1 underflow', code: '600190' },
  { name: 'DUP16 underflow', code: `${'6001'.repeat(15)}8f` },
  { name: 'DUP1 at 1023 items', code: `${'6001'.repeat(1023)}8000` },
  { name: 'DUP1 overflow at 1024', code: `${'6001'.repeat(1024)}80` },
  { name: 'PUSH overflow loop', code: '5b6001600056' },
  {
    name: 'DUP16 SWAP16',
    code: `${Array.from({ length: 17 }, (_, i) => p(BigInt(i + 1))).join('')}8f9f${returnWords(18)}`,
  },
])

// --- JUMP / JUMPI ---

defineCases('jump', [
  { name: 'JUMP valid', code: `600456fe5b6001${RETURN_TOP}` },
  { name: 'JUMP to non-JUMPDEST', code: '6003560000' },
  { name: 'JUMP into PUSH immediate', code: '60055600605b' },
  { name: 'JUMP out of range', code: `${p(MAX)}56` },
  { name: 'JUMPI condition 0 skips validation', code: `600060ff576001${RETURN_TOP}` },
  { name: 'JUMPI valid', code: `6001600757fefe5b6001${RETURN_TOP}` },
  { name: 'JUMPI invalid destination', code: '600160065700000000' },
])

// --- Memory and KECCAK256 ---

defineCases('memory', [
  {
    name: 'MSTORE MLOAD MSTORE8 MSIZE',
    code: `${p(PATTERN)}${p(0n)}52602a60405360005160305159${returnWords(3)}`,
  },
  {
    name: 'MCOPY overlap',
    code: `${p(PATTERN)}${p(0n)}52${p(32n)}${p(0n)}${p(4n)}5e${p(40n)}${p(8n)}${p(0n)}5e${returnMemory(96)}`,
  },
  {
    name: 'CALLDATACOPY past end',
    data: '010203',
    code: `${p(64n)}${p(1n)}${p(0n)}37${returnMemory(64)}`,
  },
  { name: 'CALLDATALOAD', data: '01020304', code: `600135${p(0xffn)}35${returnWords(2)}` },
  { name: 'CODECOPY', code: `${p(80n)}${p(0n)}${p(0n)}39${returnMemory(80)}` },
  { name: 'MLOAD huge offset', code: `${p(2n ** 64n)}51` },
  { name: 'MSTORE large offset', code: `${p(1n)}${p(2n ** 40n)}52` },
  { name: 'memory expansion 64KiB', code: `${p(1n)}${p(0x10000n)}5259${RETURN_TOP}` },
  { name: 'KECCAK256 empty', code: `6000600020${RETURN_TOP}` },
  { name: 'KECCAK256 32 bytes', code: `${p(PATTERN)}${p(0n)}52${p(32n)}${p(0n)}20${RETURN_TOP}` },
  { name: 'KECCAK256 huge size', code: `${p(2n ** 64n)}600020` },
])

// --- LOG ---

const logCode = (() => {
  let s = `${p(PATTERN)}${p(0n)}52`
  for (let n = 0; n <= 4; n++) {
    for (let t = n; t >= 1; t--) s += p(BigInt(0x1100 * t + n))
    s += `${p(BigInt(8 + n))}${p(BigInt(n))}${(0xa0 + n).toString(16)}`
  }
  return `${s}00`
})()

defineCases('log', [
  { name: 'LOG0-LOG4', code: logCode },
  {
    name: 'LOG0 static',
    code: '60006000a0',
    isStatic: true,
    check: (res, _fork, gasLimit) => {
      assert.include(errorOf(res), 'static state change')
      assert.strictEqual(res.execResult.gas, gasLimit - 6n)
    },
  },
  {
    name: 'LOG0 in static child',
    code: call('fa', OTHER, { gas: 50_000n }) + RETURN_TOP,
    accounts: [{ address: OTHER, code: hex('60006000a0') }],
  },
  { name: 'LOG1 topic underflow', code: '60006000a1' },
])

// --- SSTORE / SLOAD ---

const sstore = (key: bigint, value: bigint) => `${p(value)}${p(key)}55`
const sload = (key: bigint) => `${p(key)}54`

defineCases('storage', [
  {
    name: 'SSTORE SLOAD sequence',
    storage: [
      [2n, 5n],
      [3n, 7n],
    ],
    code:
      sstore(0n, 1n) +
      sstore(1n, 2n) +
      sload(0n) +
      sstore(2n, 0n) +
      sstore(3n, 8n) +
      sstore(3n, 7n) +
      sstore(0n, 0n) +
      sload(3n) +
      sload(0n) +
      returnWords(3),
    slots: [0n, 1n, 2n, 3n],
  },
  { name: 'SLOAD cold then warm', code: sload(0n) + sload(0n) + sload(5n) + returnWords(3) },
  {
    name: 'SSTORE clear many slots',
    storage: [
      [0n, 1n],
      [1n, 2n],
      [2n, 3n],
      [3n, 4n],
    ],
    code: [0n, 1n, 2n, 3n].map((k) => sstore(k, 0n)).join('') + sstore(4n, 9n),
    slots: [0n, 1n, 2n, 3n, 4n],
  },
  {
    name: 'SSTORE EIP-2200 stipend',
    code: sstore(0n, 1n),
    gasLimit: 2306n,
    check: (res, fork) => {
      assert.include(errorOf(res), 'out of gas')
      if (atLeast(fork, Hardfork.Istanbul)) assert.strictEqual(res.execResult.gas, 2300n)
    },
  },
  {
    name: 'SSTORE static',
    code: sstore(0n, 1n),
    isStatic: true,
  },
  {
    name: 'SSTORE out of gas',
    code: sstore(0n, 1n),
    gasLimit: 5000n,
  },
])

// --- Transient storage ---

const tstore = (key: bigint, value: bigint) => `${p(value)}${p(key)}5d`
const tload = (key: bigint) => `${p(key)}5c`

defineCases('transient storage', [
  { name: 'TSTORE TLOAD', code: tstore(1n, 42n) + tload(1n) + tload(2n) + returnWords(2) },
  {
    name: 'TSTORE static',
    code: tstore(1n, 42n),
    isStatic: true,
    check: (res, fork, gasLimit) => {
      if (atLeast(fork, Hardfork.Cancun)) {
        assert.include(errorOf(res), 'static state change')
        assert.strictEqual(res.execResult.gas, gasLimit - 6n - 100n)
      }
    },
  },
  {
    name: 'TSTORE revert undoes write',
    code: tstore(1n, 5n) + call('f4', OTHER, { gas: 50_000n }) + tload(1n) + returnWords(2),
    accounts: [{ address: OTHER, code: hex(`${tstore(1n, 99n)}60006000fd`) }],
  },
])

// --- CALL family ---

const INFO_CODE = `3433305a${returnWords(4)}`
const afterCall = `${p(128n)}52${returnMemory(160)}`
const otherInfo: AccountSetup = { address: OTHER, code: hex(INFO_CODE), balance: 10n }

const DEPTH_CODE = `${sload(0n)}600101${p(0n)}55${p(0n)}${p(0n)}${p(0n)}${p(0n)}${p(0n)}30${p(10_000n)}5a03f1${sload(0n)}${RETURN_TOP}`

defineCases('call', [
  {
    name: 'CALL value stipend',
    code: call('f1', OTHER, { gas: 50_000n, value: 1n, outLen: 128 }) + afterCall,
    accounts: [otherInfo],
  },
  {
    name: 'CALL value gas 0',
    code: call('f1', OTHER, { gas: 0n, value: 1n, outLen: 128 }) + afterCall,
    accounts: [otherInfo],
  },
  {
    name: 'CALLCODE value',
    code: call('f2', OTHER, { gas: 50_000n, value: 1n, outLen: 128 }) + afterCall,
    accounts: [otherInfo],
  },
  {
    name: 'DELEGATECALL',
    value: 3n,
    code: call('f4', OTHER, { gas: 50_000n, outLen: 128 }) + afterCall,
    accounts: [otherInfo],
  },
  {
    name: 'STATICCALL',
    code: call('fa', OTHER, { gas: 50_000n, outLen: 128 }) + afterCall,
    accounts: [otherInfo],
  },
  {
    name: 'STATICCALL child SSTORE',
    code: call('fa', OTHER, { gas: 50_000n }) + RETURN_TOP,
    accounts: [{ address: OTHER, code: hex(sstore(0n, 1n)) }],
  },
  {
    name: 'CALL new account with value',
    code: call('f1', MISSING, { gas: 0n, value: 1n }) + RETURN_TOP,
    addresses: [MISSING],
  },
  {
    name: 'CALL new account without value',
    code: call('f1', MISSING, { gas: 0n }) + RETURN_TOP,
    addresses: [MISSING],
  },
  {
    name: 'CALL cold then warm target',
    code: call('f1', OTHER, { gas: 1000n }) + call('f1', OTHER, { gas: 1000n }) + returnWords(2),
    accounts: [{ address: OTHER, code: hex('00') }],
  },
  {
    name: 'CALL insufficient balance',
    code: call('f1', OTHER, { gas: 1000n, value: TARGET_BALANCE + 1n }) + RETURN_TOP,
    accounts: [{ address: OTHER, code: hex('00') }],
  },
  {
    name: 'CALL EIP-7702 delegated target',
    code: call('f1', OTHER, { gas: 50_000n, outLen: 32 }) + `${p(32n)}52${returnMemory(64)}`,
    accounts: [
      { address: OTHER, code: hex(`ef0100${THIRD.toString().slice(2)}`) },
      { address: THIRD, code: hex(`6042${RETURN_TOP}`) },
    ],
  },
  {
    name: 'CALL IDENTITY precompile',
    code: `${p(PATTERN)}${p(0n)}52${call('f1', IDENTITY, { gas: 1000n, inLen: 32, outOff: 64, outLen: 32 })}${p(96n)}52${returnMemory(128)}`,
  },
  {
    name: 'CALL SHA256 precompile',
    code: `${p(PATTERN)}${p(0n)}52${call('fa', SHA256, { gas: 1000n, inLen: 32, outOff: 64, outLen: 32 })}${p(96n)}52${returnMemory(128)}`,
  },
  {
    name: 'CALL child out of gas',
    code: call('f1', OTHER, { gas: 5000n }) + `5a${returnWords(2)}`,
    accounts: [{ address: OTHER, code: hex('5b600056') }],
  },
  {
    name: 'CALL child revert and RETURNDATACOPY',
    code: `${call('f1', OTHER, { gas: 50_000n })}3d${p(0n)}${p(0n)}3e3d${p(64n)}52${p(32n)}52${returnMemory(96)}`,
    accounts: [{ address: OTHER, code: hex(`${p(PATTERN)}${p(0n)}52${p(32n)}${p(0n)}fd`) }],
  },
  {
    name: 'CALL depth 1024',
    code: DEPTH_CODE,
    gasLimit: 2n ** 52n,
    forks: [Hardfork.Chainstart, Hardfork.TangerineWhistle, Hardfork.Berlin, Hardfork.Osaka],
    check: (res) => {
      assert.isUndefined(errorOf(res))
      assert.strictEqual(bytesToBigInt(res.execResult.returnValue), 1025n)
    },
  },
  {
    name: 'RETURNDATACOPY past end',
    code: '600160006000' + '3e',
    gasLimit: 100n,
    check: (res, fork) => {
      if (atLeast(fork, Hardfork.Byzantium)) {
        assert.include(errorOf(res), 'out of gas')
        assert.strictEqual(res.execResult.gas, 91n)
      }
    },
  },
  {
    name: 'EXTCODECOPY EXTCODESIZE EXTCODEHASH',
    code: `${p(40n)}${p(0n)}${p(0n)}${p20(OTHER)}3c${p20(OTHER)}3b${p(64n)}52${p20(OTHER)}3f${p(96n)}52${p20(MISSING)}3f${p(128n)}52${returnMemory(160)}`,
    accounts: [otherInfo],
  },
  {
    name: 'BALANCE self other missing',
    code: `3031${p20(OTHER)}31${p20(MISSING)}3147${returnWords(4)}`,
    accounts: [otherInfo],
  },
])

// --- CREATE / CREATE2 / SELFDESTRUCT ---

const init42 = codeToMemory(INIT_42)
const create = (value: bigint, mem: { offset: number; size: number }) =>
  `${p(BigInt(mem.size))}${p(BigInt(mem.offset))}${p(value)}f0`
const create2 = (value: bigint, mem: { offset: number; size: number }, salt: bigint) =>
  `${p(salt)}${p(BigInt(mem.size))}${p(BigInt(mem.offset))}${p(value)}f5`

const CREATED = generateAddress(TARGET.bytes, bigIntToBytes(TARGET_NONCE))
const CREATED_ADDRESS = createAddressFromString(bytesToHex(CREATED))
const CREATED2 = createAddressFromString(
  bytesToHex(generateAddress2(TARGET.bytes, setLengthLeft(bigIntToBytes(7n), 32), hex(INIT_42))),
)
const efInit = codeToMemory('60ef60005360016000f3')
const sdSelfInit = codeToMemory('30ff')
const sdCallerInit = codeToMemory('33ff')
const revertInit = codeToMemory(`${p(0xdeadbeefn)}${p(0n)}52${p(32n)}${p(0n)}fd`)
const bigCodeInit = codeToMemory(`${p(0x6001n)}${p(0n)}f3`)

defineCases('create', [
  {
    name: 'CREATE success',
    code: init42.prefix + create(0n, init42) + RETURN_TOP,
    addresses: [CREATED_ADDRESS],
  },
  {
    name: 'CREATE with value',
    code: init42.prefix + create(5n, init42) + RETURN_TOP,
    addresses: [CREATED_ADDRESS],
  },
  {
    name: 'CREATE2 success',
    code: init42.prefix + create2(0n, init42, 7n) + RETURN_TOP,
    addresses: [CREATED2],
  },
  {
    name: 'CREATE2 collision',
    code: init42.prefix + create2(0n, init42, 7n) + create2(0n, init42, 7n) + returnWords(2),
    addresses: [CREATED2],
  },
  {
    name: 'CREATE initcode 49152 bytes',
    code: `${p(49152n)}${p(0n)}${p(0n)}f0${RETURN_TOP}`,
    addresses: [CREATED_ADDRESS],
  },
  {
    name: 'CREATE initcode 49153 bytes',
    code: `${p(49153n)}${p(0n)}${p(0n)}f0${RETURN_TOP}`,
    addresses: [CREATED_ADDRESS],
    check: (res, fork) => {
      if (atLeast(fork, Hardfork.Shanghai)) {
        assert.include(errorOf(res), 'initcode exceeds max initcode size')
      }
    },
  },
  {
    name: 'CREATE2 initcode 49153 bytes',
    code: `${p(1n)}${p(49153n)}${p(0n)}${p(0n)}f5${RETURN_TOP}`,
  },
  {
    name: 'CREATE EIP-3541 0xef',
    code: efInit.prefix + create(0n, efInit) + RETURN_TOP,
    addresses: [CREATED_ADDRESS],
  },
  {
    name: 'CREATE initcode REVERT',
    code: `${revertInit.prefix}${create(0n, revertInit)}3d${returnWords(2)}`,
    addresses: [CREATED_ADDRESS],
  },
  {
    name: 'CREATE code size limit',
    code: bigCodeInit.prefix + create(0n, bigCodeInit) + RETURN_TOP,
    gasLimit: 10_000_000n,
    addresses: [CREATED_ADDRESS],
  },
  {
    name: 'SELFDESTRUCT older contract',
    code: call('f1', OTHER, { gas: 50_000n }) + RETURN_TOP,
    accounts: [{ address: OTHER, code: hex('33ff'), balance: 777n }],
  },
  {
    name: 'SELFDESTRUCT same-transaction contract to self',
    code: sdSelfInit.prefix + create(5n, sdSelfInit) + RETURN_TOP,
    addresses: [CREATED_ADDRESS],
  },
  {
    name: 'SELFDESTRUCT same-transaction contract to creator',
    code: sdCallerInit.prefix + create(5n, sdCallerInit) + RETURN_TOP,
    addresses: [CREATED_ADDRESS],
  },
  {
    name: 'SELFDESTRUCT to new account',
    code: `${p20(MISSING)}ff`,
    addresses: [MISSING],
  },
  {
    name: 'SELFDESTRUCT static',
    code: `${p20(MISSING)}ff`,
    isStatic: true,
  },
])

// --- Halts ---

defineCases('halts', [
  {
    name: 'REVERT keeps gas and data',
    code: `${p(PATTERN)}${p(0n)}52${p(32n)}${p(0n)}fd`,
    forks: FORKS.slice(forkIndex(Hardfork.Byzantium)),
    check: (res) => {
      assert.strictEqual(errorOf(res), 'revert')
      assert.isTrue(res.execResult.gas! > 0n)
      assert.strictEqual(res.execResult.returnValue.length, 32)
    },
  },
  {
    name: 'RETURN',
    code: `6001${RETURN_TOP}`,
    check: (res) => assert.isUndefined(errorOf(res)),
  },
  { name: 'STOP', code: '600100', check: (res) => assert.isUndefined(errorOf(res)) },
  { name: 'implicit end', code: '6001', check: (res) => assert.isUndefined(errorOf(res)) },
  {
    name: 'INVALID 0xfe',
    code: 'fe',
    check: (res, _fork, gasLimit) => {
      assert.include(errorOf(res), 'invalid opcode')
      assert.strictEqual(res.execResult.gas, gasLimit)
      assert.strictEqual(res.execResult.executionGasUsed, gasLimit)
    },
  },
  {
    name: 'ADD empty stack',
    code: '01',
    gasLimit: 100n,
    check: (res) => {
      assert.include(errorOf(res), 'stack underflow')
      assert.strictEqual(res.execResult.gas, 97n)
    },
  },
  {
    name: 'ADD out of gas',
    code: '01',
    gasLimit: 2n,
    check: (res) => {
      assert.include(errorOf(res), 'out of gas')
      assert.strictEqual(res.execResult.gas, 0n)
    },
  },
  {
    name: 'MLOAD empty stack',
    code: '51',
    gasLimit: 100n,
    check: (res) => {
      assert.include(errorOf(res), 'stack underflow')
      assert.strictEqual(res.execResult.gas, 100n)
    },
  },
  { name: 'out of gas loop', code: '5b600056', gasLimit: 10_000n },
])

// --- Block and context opcodes ---

const blockCase = (name: string, code: string): DiffCase => ({
  name,
  code: code + RETURN_TOP,
  block: FIXTURE_BLOCK,
  blobVersionedHashes: BLOB_HASHES,
  value: 3n,
  data: '01020304',
})

defineCases('block and context', [
  blockCase('COINBASE', '41'),
  blockCase('TIMESTAMP', '42'),
  blockCase('NUMBER', '43'),
  blockCase('DIFFICULTY PREVRANDAO', '44'),
  blockCase('GASLIMIT', '45'),
  blockCase('CHAINID', '46'),
  blockCase('SELFBALANCE', '47'),
  blockCase('BASEFEE', '48'),
  blockCase('BLOBHASH 0', `${p(0n)}49`),
  blockCase('BLOBHASH 1', `${p(1n)}49`),
  blockCase('BLOBHASH out of range', `${p(2n)}49`),
  blockCase('BLOBBASEFEE', '4a'),
  blockCase('BLOCKHASH 999', `${p(999n)}40`),
  blockCase('BLOCKHASH 1000', `${p(1000n)}40`),
  blockCase('BLOCKHASH 0', `${p(0n)}40`),
  blockCase('ADDRESS', '30'),
  blockCase('ORIGIN', '32'),
  blockCase('CALLER', '33'),
  blockCase('CALLVALUE', '34'),
  blockCase('CALLDATASIZE', '36'),
  blockCase('CODESIZE', '38'),
  blockCase('GASPRICE', '3a'),
  blockCase('RETURNDATASIZE', '3d'),
  blockCase('PC', '600058'),
  blockCase('MSIZE', '59'),
  blockCase('GAS', '5a'),
  blockCase('PUSH0', '5f'),
])

defineCases('SLOTNUM', [
  {
    ...blockCase('SLOTNUM', '4b'),
    forks: [Hardfork.Prague, Hardfork.Osaka],
    eips: [7843],
    check: (res) => assert.isUndefined(errorOf(res)),
  },
  {
    ...blockCase('SLOTNUM without EIP-7843', '4b'),
    forks: [Hardfork.Osaka],
    check: (res) => assert.include(errorOf(res), 'invalid opcode'),
  },
])

describe('binary differential: default block BASEFEE', () => {
  it('both engines throw the same error', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.London })
    const { classic, binary } = await enginePair(common)
    const messages: string[] = []
    for (const evm of [classic, binary]) {
      try {
        await evm.runCode({ code: hex('48'), gasLimit: 100_000n })
        messages.push('no error')
      } catch (e: any) {
        messages.push(e.message)
      }
    }
    assert.strictEqual(messages[1], messages[0])
    assert.include(messages[1], 'Block has no Base Fee')
  })
})

// --- runCode initial pc and stack snapshot ---

describe('binary: initial program counter', () => {
  const cases = [
    { code: '005b6005565b', pc: 1, resultPC: 6 },
    { code: '005b6005565b', pc: -1, error: 'Internal error: program counter not in range' },
    { code: '00', pc: 3, error: 'Internal error: program counter not in range' },
    { code: '00', resultPC: 1 },
  ]
  for (const [i, c] of cases.entries()) {
    it(`case ${i}`, async () => {
      const evm = await createEVM({ binary: true })
      try {
        const res = await evm.runCode({ code: hex(c.code), pc: c.pc, gasLimit: 0xffffn })
        assert.isUndefined(c.error, 'should have thrown')
        assert.strictEqual(res.runState?.programCounter, c.resultPC)
      } catch (e: any) {
        assert.strictEqual(e.message, c.error)
      }
    })
  }
})

describe('binary: PUSH stack snapshot', () => {
  it('matches a classic Stack for PUSH1-PUSH32 with and without jumps', async () => {
    const evm = await createEVM({ binary: true })
    for (let pushN = 0x60; pushN <= 0x7f; pushN++) {
      const expected = new Stack(1024)
      expected.push(BigInt(`0x01${'00'.repeat(pushN - 0x60)}`))
      const plain = await evm.runCall({ data: hex(`${pushN.toString(16)}01`) })
      assert.deepEqual(plain.execResult.runState?.stack, expected, 'code without jumps')
      const jumped = await evm.runCall({ data: hex(`6003565b${pushN.toString(16)}01`) })
      assert.deepEqual(jumped.execResult.runState?.stack, expected, 'code with jumps')
    }
  })
})
