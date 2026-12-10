import {
  createBlockHeader,
  genTransactionsTrieRoot,
  genWithdrawalsTrieRoot,
} from '@ethereumjs/block'
import { Common, Mainnet } from '@ethereumjs/common'
import { MerklePatriciaTrie } from '@ethereumjs/mpt'
import { type Input, RLP } from '@ethereumjs/rlp'
import { createFeeMarket1559Tx, createLegacyTx } from '@ethereumjs/tx'
import { KECCAK256_RLP, concatBytes, createWithdrawal, intToUnpaddedBytes } from '@ethereumjs/util'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { FlatStateManager } from '@ethereumjs/statemanager'
import { assertLlmBaseUrl } from '../src/ai/llmClient.ts'
import { assembleRootBranch } from '../src/custody/rootBranchAssembler.ts'
import { SandboxQueueSaturatedError, enqueueSandbox } from '../src/evm/queue.ts'
import { applyStateOverride } from '../src/evm/stateOverride.ts'
import { activeHardfork } from '../src/net/chainHardfork.ts'
import { RpcBlockWindowStore } from '../src/rpc/blockWindowStore.ts'
import { dispatchRpcMethod, initRpcTelemetry } from '../src/rpc/methods.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { verifyProvenStorageKind1Job } from '../src/sync/snapVerifyJob.ts'
import { verifyBundleRoots } from '../src/sync/verifyBundleRoots.ts'
import { validateRawTransaction } from '../src/txpool/validate.ts'

describe('[Ethy/security]: proof bind and resource bounds (WP-21a)', () => {
  it('verifyBundleRoots accepts canonical empty paris pivot block', async () => {
    const common = new Common({ chain: Mainnet, hardfork: 'paris' })
    const header = createBlockHeader(
      {
        number: 17_000_000n,
        parentHash: new Uint8Array(32),
        stateRoot: Uint8Array.from({ length: 32 }, (_, i) => i),
        gasLimit: 30_000_000n,
        timestamp: 1_650_000_000n,
        difficulty: 0n,
      },
      { common, skipConsensusFormatValidation: true },
    )
    const out = await verifyBundleRoots({
      headerRlp: header.serialize(),
      bodyRlp: RLP.encode([[], []]),
      receiptsEth69Rlp: RLP.encode([]),
      chain: Mainnet,
      hardfork: 'paris',
    })
    assert.equal(out.ok, true)
  })

  it('verifyBundleRoots accepts net.spec pivot under active mainnet hardfork', async () => {
    const common = new Common({ chain: Mainnet, hardfork: 'paris' })
    const header = createBlockHeader(
      {
        number: 17_000_000n,
        parentHash: new Uint8Array(32),
        stateRoot: Uint8Array.from({ length: 32 }, (_, i) => i),
        gasLimit: 30_000_000n,
        timestamp: 1_650_000_000n,
        difficulty: 0n,
      },
      { common, skipConsensusFormatValidation: true },
    )
    const hf = activeHardfork(Mainnet)
    const out = await verifyBundleRoots({
      headerRlp: header.serialize(),
      bodyRlp: RLP.encode([[], []]),
      receiptsEth69Rlp: RLP.encode([]),
      chain: Mainnet,
      hardfork: hf,
    })
    if (!out.ok) assert.fail(`expected ok, got ${out.reason}`)
  })

  it('verifyBundleRoots accepts non-empty Shanghai block with legacy + EIP-1559 txs, withdrawals, and eth/69 no-bloom receipts', async () => {
    const common = new Common({ chain: Mainnet, hardfork: 'shanghai' })
    const key = new Uint8Array(32).fill(7)
    const legacyTx = createLegacyTx(
      { nonce: 0n, gasLimit: 21_000n, gasPrice: 1_000_000_000n },
      { common },
    ).sign(key)
    const eip1559Tx = createFeeMarket1559Tx(
      {
        nonce: 1n,
        gasLimit: 45_000n,
        maxFeePerGas: 2_000_000_000n,
        maxPriorityFeePerGas: 1_000_000_000n,
      },
      { common },
    ).sign(key)
    const withdrawal = createWithdrawal({
      index: 1n,
      validatorIndex: 42n,
      address: `0x${'ab'.repeat(20)}`,
      amount: 1000n,
    })

    const txTrie = new MerklePatriciaTrie({ common })
    const transactionsTrie = await genTransactionsTrieRoot([legacyTx, eip1559Tx], txTrie)
    const wtTrie = new MerklePatriciaTrie({ common })
    const withdrawalsRoot = await genWithdrawalsTrieRoot([withdrawal], wtTrie)

    // Construct canonical receipt trie (WITH 256-byte logsBloom) and wire eth/69 receipts (WITHOUT bloom)
    const logAddr = new Uint8Array(20).fill(0x22)
    const logTopic = new Uint8Array(32).fill(0x33)
    const logData = Uint8Array.from([0xde, 0xad])
    const bloom = new Uint8Array(256)
    for (const elem of [logAddr, logTopic]) {
      const h = keccak_256(elem)
      for (let i = 0; i < 3; i++) {
        const loc = ((h[i * 2]! << 8) | h[i * 2 + 1]!) & 2047
        bloom[255 - (loc >> 3)]! |= 1 << (loc & 7)
      }
    }
    const receiptTrie = new MerklePatriciaTrie({ common })
    const leaf0 = RLP.encode([
      intToUnpaddedBytes(1),
      intToUnpaddedBytes(21_000),
      new Uint8Array(256),
      [],
    ])
    const leaf1 = concatBytes(
      Uint8Array.from([2]),
      RLP.encode([
        intToUnpaddedBytes(1),
        intToUnpaddedBytes(66_000),
        bloom,
        [[logAddr, [logTopic], logData]],
      ]),
    )
    await receiptTrie.put(RLP.encode(0), leaf0)
    await receiptTrie.put(RLP.encode(1), leaf1)

    const header = createBlockHeader(
      {
        number: 17_100_000n,
        timestamp: 1_681_400_000n,
        gasLimit: 30_000_000n,
        transactionsTrie,
        withdrawalsRoot,
        receiptTrie: receiptTrie.root(),
      },
      { common, skipConsensusFormatValidation: true },
    )
    // Legacy tx is encoded as RLP list inside body[0], typed tx as Uint8Array
    const bodyRlp = RLP.encode([
      [legacyTx.raw(), eip1559Tx.serialize()],
      [],
      [withdrawal.raw()],
    ] as Input)
    // eth/69 (EIP-7642): [txType, status, cumulativeGas, logs] — no bloom!
    const receiptsEth69Rlp = RLP.encode([
      [new Uint8Array(0), intToUnpaddedBytes(1), intToUnpaddedBytes(21_000), []],
      [
        Uint8Array.from([2]),
        intToUnpaddedBytes(1),
        intToUnpaddedBytes(66_000),
        [[logAddr, [logTopic], logData]],
      ],
    ] as Input)

    const ok = await verifyBundleRoots({
      headerRlp: header.serialize(),
      bodyRlp,
      receiptsEth69Rlp,
      chain: Mainnet,
      hardfork: 'shanghai',
    })
    if (!ok.ok) assert.fail(`expected valid eth/69 bundle, got ${ok.reason}`)

    // Missing withdrawals on Shanghai+ header must be rejected
    const missingWithdrawals = await verifyBundleRoots({
      headerRlp: header.serialize(),
      bodyRlp: RLP.encode([[legacyTx.raw(), eip1559Tx.serialize()], []] as Input),
      receiptsEth69Rlp,
      chain: Mainnet,
      hardfork: 'shanghai',
    })
    assert.equal(missingWithdrawals.ok, false)

    // Tampered eth/69 receipt log must fail receiptsRoot verification
    const badReceipts = RLP.encode([
      [new Uint8Array(0), intToUnpaddedBytes(1), intToUnpaddedBytes(21_000), []],
      [
        Uint8Array.from([2]),
        intToUnpaddedBytes(1),
        intToUnpaddedBytes(66_000),
        [[new Uint8Array(20).fill(0x99), [logTopic], logData]],
      ],
    ] as Input)
    const tamperedReceipt = await verifyBundleRoots({
      headerRlp: header.serialize(),
      bodyRlp,
      receiptsEth69Rlp: badReceipts,
      chain: Mainnet,
      hardfork: 'shanghai',
    })
    assert.equal(tamperedReceipt.ok, false)

    // Tampered ommers list must fail uncleHash verification
    const badOmmers = await verifyBundleRoots({
      headerRlp: header.serialize(),
      bodyRlp: RLP.encode([
        [legacyTx.raw(), eip1559Tx.serialize()],
        [header.raw()],
        [withdrawal.raw()],
      ] as Input),
      receiptsEth69Rlp,
      chain: Mainnet,
      hardfork: 'shanghai',
    })
    assert.equal(badOmmers.ok, false)
  })

  it('verifyBundleRoots rejects forged transaction root', async () => {
    const common = new Common({ chain: Mainnet, hardfork: 'paris' })
    const tx = createLegacyTx({ gasLimit: 21_000n, gasPrice: 1n }, { common }).sign(
      new Uint8Array(32).fill(9),
    )
    const bodyRlp = RLP.encode([[tx.raw()], []] as Input)
    const header = createBlockHeader(
      { number: 1n, transactionsTrie: KECCAK256_RLP },
      { common },
    ).serialize()
    const receiptsRlp = RLP.encode([
      [new Uint8Array(0), intToUnpaddedBytes(1), intToUnpaddedBytes(21_000), []],
    ] as Input)
    const out = await verifyBundleRoots({
      headerRlp: header,
      bodyRlp,
      receiptsEth69Rlp: receiptsRlp,
      chain: Mainnet,
      hardfork: 'paris',
    })
    assert.equal(out.ok, false)
  })

  it('empty storage slab requires empty trie or exclusion proof', async () => {
    const emptyRoot = KECCAK256_RLP
    const ok = await verifyProvenStorageKind1Job({
      storageRoot: emptyRoot,
      originSlotHash: new Uint8Array(32),
      slotsSlab64B: new Uint8Array(0),
      proofNodes: [],
      hasRightHint: false,
    })
    assert.equal(ok.ok, true)

    const forged = await verifyProvenStorageKind1Job({
      storageRoot: new Uint8Array(32).fill(1),
      originSlotHash: new Uint8Array(32),
      slotsSlab64B: new Uint8Array(0),
      proofNodes: [],
      hasRightHint: false,
    })
    assert.equal(forged.ok, false)
  })

  it('initRpcTelemetry uses null-prototype methodStats', () => {
    const spine = createSpine('mainnet', 1n)
    initRpcTelemetry(spine, true)
    const stats = spine.rpc!.methodStats
    assert.equal(Object.getPrototypeOf(stats), null)
    stats.__proto__ = { calls: 1, errors: 0, lastLatencyMs: 1 }
    assert.equal(({} as Record<string, unknown>).calls, undefined)
  })

  it('stateOverride enforces account and code caps', async () => {
    const sm = new FlatStateManager()
    const many: Record<string, { balance: string }> = {}
    for (let i = 0; i < 65; i++) many[`0x${i.toString(16).padStart(40, '0')}`] = { balance: '0x0' }
    const tooMany = await applyStateOverride(sm, many)
    assert.ok('error' in tooMany)

    const hugeCode = await applyStateOverride(sm, {
      '0x0000000000000000000000000000000000000001': { code: `0x${'00'.repeat(49_153)}` },
    })
    assert.ok('error' in hugeCode)
  })

  it('enqueueSandbox rejects deep rpc lane and reserves a concurrency slot for identity', async () => {
    let releaseAll!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseAll = resolve
    })
    const waits: Array<Promise<unknown>> = []
    // 3 active RPC slots + 32 queued = 35 full; 36th must fail fast with SandboxQueueSaturatedError
    for (let i = 0; i < 35; i++) {
      waits.push(enqueueSandbox(() => gate, { lane: 'rpc', timeoutMs: 5_000 }))
    }
    let rejected = false
    try {
      await enqueueSandbox(() => Promise.resolve(1), { lane: 'rpc' })
    } catch (e) {
      rejected = e instanceof SandboxQueueSaturatedError
    }
    assert.equal(rejected, true)

    // Despite RPC saturation, identity lane must execute immediately via reserved 4th slot
    const idResult = await enqueueSandbox(() => Promise.resolve('ok-identity'), {
      lane: 'identity',
      timeoutMs: 1_000,
    })
    assert.equal(idResult, 'ok-identity')

    // Drain all pending RPC promises cleanly
    releaseAll()
    await Promise.allSettled(waits)
  })

  it('eth_getLogs rejects >4 topic positions and nested topic arrays >128', async () => {
    const spine = createSpine('mainnet', 1n)
    const sm = new FlatStateManager()
    const ctx = {
      spine,
      stateManager: sm,
      blockWindow: new RpcBlockWindowStore(Mainnet, 'paris'),
      chain: Mainnet,
      hardfork: 'paris',
      chainId: 1n,
      demo: false,
      sandbox: {} as never,
    }
    const tooDeep = await dispatchRpcMethod(ctx, 'eth_getLogs', [
      { topics: [null, null, null, null, null] },
    ])
    assert.ok('error' in tooDeep)

    const hugeNested = await dispatchRpcMethod(ctx, 'eth_getLogs', [
      { topics: [Array.from({ length: 129 }, () => `0x${'00'.repeat(32)}`)] },
    ])
    assert.ok('error' in hugeNested)
  })

  it('validateRawTransaction enforces raw byte cap', async () => {
    const sm = new FlatStateManager()
    const big = new Uint8Array(128 * 1024 + 1)
    const out = await validateRawTransaction(big, sm, Mainnet, 'paris', 1n)
    assert.ok('error' in out)
  })

  it('assembleRootBranch limits conflicting combinations', () => {
    const stateRoot = new Uint8Array(32).fill(0xab)
    const candidates = new Map()
    for (let b = 0; b < 16; b++) {
      const per = new Map<string, Uint8Array>()
      for (let k = 0; k < 6; k++) {
        const h = new Uint8Array(32)
        h[0] = b
        h[1] = k
        per.set(`peer-${b}-${k}`, h)
      }
      candidates.set(b, per)
    }
    const out = assembleRootBranch(candidates, stateRoot, (d) => d)
    assert.equal(out.ok, false)
    if (!out.ok) assert.equal(out.reason, 'conflict')
  })

  it('assertLlmBaseUrl rejects embedded credentials and accepts [::1]', () => {
    assert.throws(() => assertLlmBaseUrl('http://user:pass@127.0.0.1:11434', false))
    const u = assertLlmBaseUrl('http://[::1]:11434', false)
    assert.equal(u.hostname, '[::1]')
  })
})
