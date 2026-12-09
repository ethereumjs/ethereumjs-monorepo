import { createBlockHeader } from '@ethereumjs/block'
import { Common, Mainnet } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { createLegacyTx } from '@ethereumjs/tx'
import { KECCAK256_RLP } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { FlatStateManager } from '@ethereumjs/statemanager'
import { assertLlmBaseUrl } from '../src/ai/llmClient.ts'
import { assembleRootBranch } from '../src/custody/rootBranchAssembler.ts'
import { SandboxQueueSaturatedError, enqueueSandbox } from '../src/evm/queue.ts'
import { applyStateOverride } from '../src/evm/stateOverride.ts'
import { activeHardfork } from '../src/net/chainHardfork.ts'
import { initRpcTelemetry } from '../src/rpc/methods.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { verifyProvenStorageKind1Job } from '../src/sync/snapVerifyJob.ts'
import { verifyBundleRoots } from '../src/sync/verifyBundleRoots.ts'
import { decodeRawTxHex, validateRawTransaction } from '../src/txpool/validate.ts'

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

  it('verifyBundleRoots rejects forged transaction root', async () => {
    const common = new Common({ chain: Mainnet, hardfork: 'paris' })
    const tx = createLegacyTx({ gasLimit: 21_000n, gasPrice: 1n }, { common }).sign(
      new Uint8Array(32).fill(9),
    )
    const txs = [tx.serialize()]
    const bodyRlp = RLP.encode([txs, []])
    const header = createBlockHeader(
      { number: 1n, transactionsTrie: KECCAK256_RLP },
      { common },
    ).serialize()
    const receiptsRlp = RLP.encode([
      RLP.encode([new Uint8Array(), 21_000n, new Uint8Array(256), []]),
    ])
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

  it('enqueueSandbox rejects deep rpc lane with SandboxQueueSaturatedError', async () => {
    const waits: Array<Promise<unknown>> = []
    for (let i = 0; i < 36; i++) {
      waits.push(enqueueSandbox(() => new Promise(() => {}), { lane: 'rpc' }))
    }
    let rejected = false
    try {
      await enqueueSandbox(() => Promise.resolve(1), { lane: 'rpc' })
    } catch (e) {
      rejected = e instanceof SandboxQueueSaturatedError
    }
    assert.equal(rejected, true)
    void waits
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
