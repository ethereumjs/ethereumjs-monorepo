import * as fs from 'node:fs'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { createBlockHeader } from '@ethereumjs/block'
import { Common } from '@ethereumjs/common'
import { MerklePatriciaTrie, createMerkleProof, verifyMerkleProof } from '@ethereumjs/mpt'
import { RLP } from '@ethereumjs/rlp'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import { createLegacyTx } from '@ethereumjs/tx'
import {
  KECCAK256_NULL,
  KECCAK256_RLP,
  accountToBinaryAccount,
  bigIntToUnpaddedBytes,
  bytesToHex,
  concatBytes,
  createAccount,
  createAddressFromString,
  hexToBytes,
  privateToAddress,
  setLengthLeft,
} from '@ethereumjs/util'
import { Bloom } from '@ethereumjs/vm'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { assert, describe, it } from 'vitest'

import { ethyKeccak256 } from '../src/crypto/keccak.ts'
import { SubtreeCustodyRegistry } from '../src/custody/subtreeCustodyRegistry.ts'
import { createEthySandbox } from '../src/evm/sandbox.ts'
import { activeHardfork, chainConfigForNetwork } from '../src/net/chainHardfork.ts'
import { resolveDevNetwork } from '../src/net/networkConfig.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import {
  MAX_RPC_WINDOW_BYTES,
  RPC_BLOCK_WINDOW,
  RpcBlockWindowStore,
} from '../src/rpc/blockWindowStore.ts'
import { createRpcFilterHub } from '../src/rpc/filters.ts'
import { type RpcHandlerContext, dispatchRpcMethod } from '../src/rpc/methods.ts'
import { startJsonRpcServer } from '../src/rpc/server.ts'
import {
  createWsParserState,
  encodeClientTextFrame,
  encodeServerCloseFrame,
  encodeServerPingFrame,
  encodeServerPongFrame,
  encodeServerTextFrame,
  pushWsBytes,
  secWebSocketAccept,
} from '../src/rpc/wsCodec.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { materializeGenesisPivot } from '../src/sync/genesisBalBootstrap.ts'
import { createEthyTxPool } from '../src/txpool/pool.ts'

import type { CustodyStateResolver } from '../src/custody/custodyStateResolver.ts'
import type { AccountProofJSON } from '../src/rpc/proofRpc.ts'
import type { StatyMultiProofGroup } from '../src/staty/multiProofVerify.ts'

function buildCtx(): RpcHandlerContext {
  const spine = createSpine('sepolia', 11155111n)
  spine.phase = 'HEAD_FOLLOWING'
  spine.headBlockNumber = 100n
  const chain = chainConfigForNetwork('sepolia')
  const hardfork = activeHardfork(chain)
  const blockWindow = new RpcBlockWindowStore(chain, hardfork)
  const stateManager = createFlatStateManager({
    common: new Common({ chain, hardfork }),
  })
  const sandbox = createEthySandbox({
    spine,
    stateManager,
    chain,
    hardfork,
    blockWindow,
  })
  return { spine, stateManager, chain, hardfork, demo: false, blockWindow, sandbox }
}

function liveHardfork(hf: string | (() => string)): string {
  return typeof hf === 'function' ? hf() : hf
}

function createBlockHeaderFromNumber(
  n: bigint,
  common: Common,
  extra?: { excessBlobGas?: bigint; blobGasUsed?: bigint; baseFeePerGas?: bigint },
) {
  const data: Parameters<typeof createBlockHeader>[0] = {
    number: n,
    gasLimit: 30_000_000n,
  }
  if (extra?.excessBlobGas !== undefined) data.excessBlobGas = extra.excessBlobGas
  if (extra?.blobGasUsed !== undefined) data.blobGasUsed = extra.blobGasUsed
  if (extra?.baseFeePerGas !== undefined) data.baseFeePerGas = extra.baseFeePerGas
  return createBlockHeader(data, { common })
}

function noteMinimalBlock(
  window: RpcBlockWindowStore,
  chain: ReturnType<typeof chainConfigForNetwork>,
  hardfork: string | (() => string),
  n: bigint,
  extra?: { excessBlobGas?: bigint; blobGasUsed?: bigint; baseFeePerGas?: bigint },
) {
  const common = new Common({ chain, hardfork: liveHardfork(hardfork) })
  const header = createBlockHeaderFromNumber(n, common, extra)
  const headerRlp = header.serialize()
  window.noteBundle({
    blockNumber: n,
    headerRlp,
    bodyRlp: RLP.encode([[], []] as never),
    receiptsEth69Rlp: RLP.encode([] as never),
  })
  return header
}

function encodeClientControlFrame(
  opcode: number,
  payload: Uint8Array,
  mask: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(2 + 4 + payload.length)
  out[0] = 0x80 | (opcode & 0x0f)
  out[1] = 0x80 | payload.length
  out.set(mask, 2)
  for (let i = 0; i < payload.length; i++) out[6 + i] = payload[i]! ^ mask[i & 3]!
  return out
}

function findHeaderEnd(raw: Uint8Array): number {
  for (let i = 0; i + 3 < raw.length; i++) {
    if (raw[i] === 13 && raw[i + 1] === 10 && raw[i + 2] === 13 && raw[i + 3] === 10) {
      return i
    }
  }
  return -1
}

function decodeAllServerFrames(
  chunks: Uint8Array[],
): Array<{ opcode: number; payload: Uint8Array }> {
  const raw = concatBytes(...chunks)
  const headerEnd = findHeaderEnd(raw)
  const body = headerEnd >= 0 ? raw.subarray(headerEnd + 4) : raw
  const bodyView = new DataView(body.buffer, body.byteOffset, body.byteLength)
  const frames: Array<{ opcode: number; payload: Uint8Array }> = []
  let off = 0
  while (off + 2 <= body.length) {
    const b0 = body[off]!
    const b1 = body[off + 1]!
    // RFC 6455 §5.1: server-to-client frames MUST NOT set the MASK bit.
    assert.equal(b1 & 0x80, 0, 'server WS frame must not set MASK bit')
    const opcode = b0 & 0x0f
    let len = b1 & 0x7f
    let hdr = 2
    if (len === 126) {
      if (off + 4 > body.length) break
      len = (body[off + 2]! << 8) | body[off + 3]!
      hdr = 4
    } else if (len === 127) {
      if (off + 10 > body.length) break
      hdr = 10
      len = bodyView.getUint32(off + 6, false)
    }
    const start = off + hdr
    const end = start + len
    if (end > body.length) break
    frames.push({ opcode, payload: new Uint8Array(body.subarray(start, end)) })
    off = end
  }
  return frames
}

describe('rpcEcosystemInterop (WP-24 Track E)', () => {
  it('MetaMask-shaped block size/fields and feeHistory N+1 percentiles + Cancun blob ratio', async () => {
    const ctx = buildCtx()
    const common = new Common({ chain: ctx.chain, hardfork: liveHardfork(ctx.hardfork) })
    const pk = hexToBytes('0x1111111111111111111111111111111111111111111111111111111111111111')
    const tx0 = createLegacyTx(
      {
        nonce: 0n,
        gasPrice: 3_000_000_000n,
        gasLimit: 21_000n,
        to: '0x2222222222222222222222222222222222222222',
        value: 1n,
      },
      { common },
    ).sign(pk)
    const tx1 = createLegacyTx(
      {
        nonce: 1n,
        gasPrice: 9_000_000_000n,
        gasLimit: 42_000n,
        to: '0x3333333333333333333333333333333333333333',
        value: 2n,
      },
      { common },
    ).sign(pk)
    const hdr10 = createBlockHeaderFromNumber(10n, common, {
      baseFeePerGas: 1_000_000_000n,
      excessBlobGas: 0n,
      blobGasUsed: 393_216n,
    })
    const rawHeader = RLP.decode(hdr10.serialize())
    const bodyList = [[tx0.raw(), tx1.raw()], []]
    const expectedBlockSize = RLP.encode([rawHeader, ...bodyList, []] as never).length
    const receiptsRlp = RLP.encode([
      [new Uint8Array([0]), new Uint8Array([1]), bigIntToUnpaddedBytes(21_000n), []],
      [new Uint8Array([0]), new Uint8Array([1]), bigIntToUnpaddedBytes(63_000n), []],
    ] as never)
    ctx.blockWindow.noteBundle({
      blockNumber: 10n,
      headerRlp: hdr10.serialize(),
      bodyRlp: RLP.encode(bodyList as never),
      receiptsEth69Rlp: receiptsRlp,
    })
    noteMinimalBlock(ctx.blockWindow, ctx.chain, ctx.hardfork, 11n, {
      baseFeePerGas: 1_000_000_000n,
      excessBlobGas: 0n,
      blobGasUsed: 131_072n,
    })
    ctx.spine.headBlockNumber = 11n

    const block = await dispatchRpcMethod(ctx, 'eth_getBlockByNumber', ['0xa', false])
    const b = block.result as Record<string, unknown>
    assert.equal(b.totalDifficulty, '0x0')
    assert.isString(b.mixHash)
    assert.equal(b.size, `0x${expectedBlockSize.toString(16)}`)

    const byHashIdx = await dispatchRpcMethod(ctx, 'eth_getTransactionByBlockHashAndIndex', [
      bytesToHex(hdr10.hash()),
      '0x1',
    ])
    assert.equal((byHashIdx.result as { hash: string }).hash, bytesToHex(tx1.hash()))

    const feeBad = await dispatchRpcMethod(ctx, 'eth_feeHistory', ['0x1', '0xa', [50, 10]])
    assert.equal(feeBad.error?.code, -32602)

    const fee = await dispatchRpcMethod(ctx, 'eth_feeHistory', ['0x5', '0xb', [25, 75]])
    const hist = fee.result as {
      oldestBlock: string
      baseFeePerGas: string[]
      gasUsedRatio: number[]
      reward?: string[][]
      blobGasUsedRatio?: number[]
      baseFeePerBlobGas?: string[]
    }
    assert.equal(hist.oldestBlock, '0xa')
    assert.equal(hist.baseFeePerGas.length, 3)
    assert.equal(hist.gasUsedRatio.length, 2)
    assert.equal(hist.reward![0]![0], `0x${(2_000_000_000n).toString(16)}`)
    assert.equal(hist.reward![0]![1], `0x${(8_000_000_000n).toString(16)}`)
    const maxBlobGas = Number(hdr10.common.param('maxBlobGasPerBlock'))
    assert.isDefined(hist.blobGasUsedRatio)
    assert.closeTo(hist.blobGasUsedRatio![0]!, 393_216 / maxBlobGas, 1e-6)
    assert.equal(hist.baseFeePerBlobGas?.length, 3)
  })

  it('multi-tx receipt logIndex is block-wide monotonic and logsBloom is per-receipt', async () => {
    const ctx = buildCtx()
    const common = new Common({ chain: ctx.chain, hardfork: liveHardfork(ctx.hardfork) })
    const pk = hexToBytes('0x2222222222222222222222222222222222222222222222222222222222222222')
    const tx0 = createLegacyTx(
      {
        nonce: 0n,
        gasPrice: 2_000_000_000n,
        gasLimit: 50_000n,
        to: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        value: 0n,
      },
      { common },
    ).sign(pk)
    const tx1 = createLegacyTx(
      {
        nonce: 1n,
        gasPrice: 2_000_000_000n,
        gasLimit: 50_000n,
        to: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        value: 0n,
      },
      { common },
    ).sign(pk)
    const addrA = hexToBytes('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    const addrB = hexToBytes('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    const topic0 = hexToBytes(`0x${'11'.repeat(32)}`)
    const topic1 = hexToBytes(`0x${'22'.repeat(32)}`)
    const header = createBlockHeaderFromNumber(12n, common)
    const receiptsRlp = RLP.encode([
      [
        new Uint8Array([0]),
        new Uint8Array([1]),
        bigIntToUnpaddedBytes(25_000n),
        [[addrA, [topic0], new Uint8Array([0xaa])]],
      ],
      [
        new Uint8Array([0]),
        new Uint8Array([1]),
        bigIntToUnpaddedBytes(55_000n),
        [[addrB, [topic1], new Uint8Array([0xbb])]],
      ],
    ] as never)
    ctx.blockWindow.noteBundle({
      blockNumber: 12n,
      headerRlp: header.serialize(),
      bodyRlp: RLP.encode([[tx0.raw(), tx1.raw()], []] as never),
      receiptsEth69Rlp: receiptsRlp,
    })

    const rc0 = (
      await dispatchRpcMethod(ctx, 'eth_getTransactionReceipt', [bytesToHex(tx0.hash())])
    ).result as {
      logs: Array<{ logIndex: string }>
      logsBloom: string
    }
    const rc1 = (
      await dispatchRpcMethod(ctx, 'eth_getTransactionReceipt', [bytesToHex(tx1.hash())])
    ).result as {
      logs: Array<{ logIndex: string }>
      logsBloom: string
    }
    assert.equal(rc0.logs[0]!.logIndex, '0x0')
    assert.equal(rc1.logs[0]!.logIndex, '0x1')
    assert.notEqual(rc0.logsBloom, rc1.logsBloom)
    const bloom0 = new Bloom(hexToBytes(rc0.logsBloom as `0x${string}`))
    const bloom1 = new Bloom(hexToBytes(rc1.logsBloom as `0x${string}`))
    assert.isTrue(bloom0.check(addrA))
    assert.isFalse(bloom0.check(addrB))
    assert.isTrue(bloom1.check(addrB))
    assert.isFalse(bloom1.check(addrA))

    const allRc = (await dispatchRpcMethod(ctx, 'eth_getBlockReceipts', ['0xc'])).result as Array<{
      logs: Array<{ logIndex: string }>
    }>
    assert.equal(allRc[0]!.logs[0]!.logIndex, '0x0')
    assert.equal(allRc[1]!.logs[0]!.logIndex, '0x1')

    const logs = (
      await dispatchRpcMethod(ctx, 'eth_getLogs', [
        { fromBlock: '0xc', toBlock: '0xc', topics: [`0x${'22'.repeat(32).toUpperCase()}`] },
      ])
    ).result as Array<{ logIndex: string }>
    assert.equal(logs.length, 1)
    assert.equal(logs[0]!.logIndex, '0x1')
  })

  it('null-tolerant eth_call / eth_estimateGas and odd-length eth_getStorageAt slots', async () => {
    const ctx = buildCtx()
    noteMinimalBlock(ctx.blockWindow, ctx.chain, ctx.hardfork, 1n)
    ctx.spine.headBlockNumber = 1n
    const addr = createAddressFromString('0x1000000000000000000000000000000000000001')
    ctx.stateManager.putSnapBinaryAccountsBatch([
      {
        accountHash: keccak_256(addr.bytes),
        binaryAccount: accountToBinaryAccount(
          createAccount({ balance: 1_000_000_000_000_000_000n }),
        ),
        address: addr,
      },
    ])
    const slot1 = setLengthLeft(hexToBytes('0x01'), 32)
    await ctx.stateManager.putStorage(addr, slot1, hexToBytes('0x2a'))

    const storageZero = await dispatchRpcMethod(ctx, 'eth_getStorageAt', [
      addr.toString(),
      '0x0',
      'latest',
    ])
    assert.equal(storageZero.result, `0x${'00'.repeat(32)}`)
    const storageOne = await dispatchRpcMethod(ctx, 'eth_getStorageAt', [
      addr.toString(),
      '0x1',
      'latest',
    ])
    assert.equal(storageOne.result, `0x${'00'.repeat(31)}2a`)

    const callRes = await dispatchRpcMethod(ctx, 'eth_call', [
      {
        from: null,
        to: addr.toString(),
        gas: null,
        gasPrice: null,
        maxFeePerGas: '0x3b9aca00',
        maxPriorityFeePerGas: null,
        value: null,
        input: '0x',
        accessList: null,
      },
      'latest',
    ])
    assert.equal(callRes.result, '0x')

    const estRes = await dispatchRpcMethod(ctx, 'eth_estimateGas', [
      {
        from: addr.toString(),
        to: '0x2000000000000000000000000000000000000002',
        gas: null,
        gasPrice: '0x3b9aca00',
        value: '0x1',
        accessList: [
          {
            address: '0x2000000000000000000000000000000000000002',
            storageKeys: [`0x${'00'.repeat(32)}`],
          },
        ],
      },
      'latest',
    ])
    assert.isString(estRes.result)
    assert.isTrue(BigInt(estRes.result as string) > 21_000n)
  })

  it('eth_getProof: closed-world & open-world inclusion/exclusion/storage proofs + guardrails', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-wp24-proof-'))
    try {
      const ctx = buildCtx()
      const resolved = await resolveDevNetwork()
      const addrHex = '0x1234567890abcdef1234567890abcdef12345678'
      const absentHex = '0x9999999999999999999999999999999999999999'
      const slot1Hex = `0x${'00'.repeat(31)}01`
      type AllocTuple = [string, string?, Array<[string, string]>?, string?]
      type AllocEntry = string | AllocTuple
      const alloc: Record<string, AllocEntry> = {
        ...((resolved.genesisAlloc ?? {}) as Record<string, AllocEntry>),
        [addrHex]: ['0x4563918244f40000', '0x6000', [[slot1Hex, '0x2a']], '0x7'],
      }
      const store = SnapPivotStore.open({
        dataDir: tmpDir,
        network: 'dev',
        chainId: resolved.chainId,
        genesisHash: resolved.genesisHash,
        enabled: true,
      })
      const allBuckets = Array.from({ length: 16 }, (_, i) => i)
      const registry = new SubtreeCustodyRegistry({
        localPeerIdHex: 'aa'.repeat(32),
        buckets: allBuckets,
        snapStore: store,
      })
      // Compute true stateRoot via MPT over alloc
      const mpt = new MerklePatriciaTrie({
        useKeyHashing: false,
        useKeyHashingFunction: ethyKeccak256,
      })
      for (const [a, entry] of Object.entries(alloc)) {
        const addr = createAddressFromString(a)
        const accHash = ethyKeccak256(addr.bytes)
        let storageRoot = KECCAK256_RLP
        let codeHash = KECCAK256_NULL
        let balance = 0n
        let nonce = 0n
        if (typeof entry === 'string') {
          balance = BigInt(entry)
        } else {
          const [balHex, codeHex, storageEntries, nonceHex] = entry
          balance = BigInt(balHex)
          nonce = nonceHex !== undefined ? BigInt(nonceHex) : 0n
          if (codeHex !== undefined && codeHex !== '0x') {
            codeHash = ethyKeccak256(hexToBytes(codeHex as `0x${string}`))
          }
          if (storageEntries !== undefined && storageEntries.length > 0) {
            const st = new MerklePatriciaTrie({
              useKeyHashing: false,
              useKeyHashingFunction: ethyKeccak256,
            })
            for (const [k, v] of storageEntries) {
              const k32 = setLengthLeft(hexToBytes(k as `0x${string}`), 32)
              const valBytes = bigIntToUnpaddedBytes(BigInt(v))
              if (valBytes.length > 0) {
                await st.put(ethyKeccak256(k32), RLP.encode(valBytes))
              }
            }
            storageRoot = st.root()
          }
        }
        const acc = createAccount({ nonce, balance, storageRoot, codeHash })
        await mpt.put(accHash, acc.serialize())
      }
      const stateRoot = mpt.root()
      const mat = await materializeGenesisPivot({
        alloc: alloc as never,
        expectedStateRoot: stateRoot,
        genesisHash: new Uint8Array(32).fill(0x55),
        stateManager: ctx.stateManager,
        snapStore: store,
        registry,
        custodyBuckets: allBuckets,
        fullCustody: true,
      })
      assert.isTrue(mat.ok)
      const accHash = ethyKeccak256(createAddressFromString(addrHex).bytes)
      const slot1Hash = ethyKeccak256(setLengthLeft(hexToBytes('0x01'), 32))
      const targetTrie = registry.trie(accHash[0]! >> 4)!
      await targetTrie.applyStorageBatch(accHash, [
        { key: slot1Hash, value: RLP.encode(hexToBytes('0x2a')) },
      ])
      targetTrie.captureAnchor(0n)

      const common = new Common({ chain: ctx.chain, hardfork: liveHardfork(ctx.hardfork) })
      const hdr0 = createBlockHeader({ number: 0n, stateRoot, gasLimit: 30_000_000n }, { common })
      ctx.blockWindow.noteBundle({
        blockNumber: 0n,
        headerRlp: hdr0.serialize(),
        bodyRlp: RLP.encode([[], []] as never),
        receiptsEth69Rlp: RLP.encode([] as never),
      })
      ctx.spine.headBlockNumber = 0n
      ctx.stateProof = { registry, fullCustody: true }

      // 1. Guardrails: invalid address, >256 keys, non-anchor block
      const badAddr = await dispatchRpcMethod(ctx, 'eth_getProof', ['0xbad', [], '0x0'])
      assert.equal(badAddr.error?.code, -32602)
      const tooMany = await dispatchRpcMethod(ctx, 'eth_getProof', [
        addrHex,
        Array.from({ length: 257 }, () => '0x0'),
        '0x0',
      ])
      assert.equal(tooMany.error?.code, -32602)
      const nonAnchor = await dispatchRpcMethod(ctx, 'eth_getProof', [addrHex, [], '0x5'])
      assert.equal(nonAnchor.error?.code, -32000)
      assert.include(nonAnchor.error!.message, 'latestProofAnchorBlock')

      // 2. Closed-World inclusion + storage inclusion ('0x1') + storage exclusion ('0x2')
      const cwRes = await dispatchRpcMethod(ctx, 'eth_getProof', [addrHex, ['0x1', '0x2'], '0x0'])
      assert.isUndefined(cwRes.error, cwRes.error?.message)
      const proof = cwRes.result as AccountProofJSON
      assert.equal(proof.balance, '0x4563918244f40000')
      assert.equal(proof.nonce, '0x7')
      const verifiedAcc = await verifyMerkleProof(
        accHash,
        proof.accountProof.map((h) => hexToBytes(h as `0x${string}`)),
        { root: stateRoot, useKeyHashing: false, useKeyHashingFunction: ethyKeccak256 },
      )
      assert.isNotNull(verifiedAcc)
      assert.equal(proof.storageProof.length, 2)
      assert.equal(proof.storageProof[0]!.key, '0x1')
      assert.equal(proof.storageProof[0]!.value, '0x2a')
      const verifiedSlot1 = await verifyMerkleProof(
        slot1Hash,
        proof.storageProof[0]!.proof.map((h) => hexToBytes(h as `0x${string}`)),
        {
          root: hexToBytes(proof.storageHash as `0x${string}`),
          useKeyHashing: false,
          useKeyHashingFunction: ethyKeccak256,
        },
      )
      assert.isNotNull(verifiedSlot1)
      assert.equal(proof.storageProof[1]!.key, '0x2')
      assert.equal(proof.storageProof[1]!.value, '0x0')
      const slot2Hash = ethyKeccak256(setLengthLeft(hexToBytes('0x02'), 32))
      const verifiedSlot2 = await verifyMerkleProof(
        slot2Hash,
        proof.storageProof[1]!.proof.map((h) => hexToBytes(h as `0x${string}`)),
        {
          root: hexToBytes(proof.storageHash as `0x${string}`),
          useKeyHashing: false,
          useKeyHashingFunction: ethyKeccak256,
        },
      )
      assert.isNull(verifiedSlot2)

      // 3. Closed-World absent account exclusion proof
      const absentRes = await dispatchRpcMethod(ctx, 'eth_getProof', [absentHex, ['0x0'], '0x0'])
      assert.isUndefined(absentRes.error)
      const absentProof = absentRes.result as AccountProofJSON
      assert.equal(absentProof.balance, '0x0')
      const verifiedAbsent = await verifyMerkleProof(
        ethyKeccak256(createAddressFromString(absentHex).bytes),
        absentProof.accountProof.map((h) => hexToBytes(h as `0x${string}`)),
        { root: stateRoot, useKeyHashing: false, useKeyHashingFunction: ethyKeccak256 },
      )
      assert.isNull(verifiedAbsent)

      // 4. Open-World witness proof via CustodyStateResolver.fetchWitnessAtAnchor
      const owRegistry = new SubtreeCustodyRegistry({
        localPeerIdHex: 'bb'.repeat(32),
        buckets: [],
        snapStore: store,
      })
      owRegistry.noteVerifiedAnchorForTests(registry.verifiedAnchor(0n)!)
      const accNodes = await createMerkleProof(mpt, accHash)
      const accLeaf = (await mpt.get(accHash))!
      const witnessGroup: StatyMultiProofGroup = {
        anchorStateRoot: stateRoot,
        proofNodes: accNodes,
        accounts: [{ accountHash: accHash, accountRlpOrEmpty: accLeaf }],
        slots: [
          {
            accountHash: accHash,
            slotHash: slot1Hash,
            slotValOrEmpty: hexToBytes('0x2a'),
          },
        ],
      }
      // Include storage trie nodes in witnessGroup.proofNodes so extractEip1186ProofFromNodes succeeds
      for (const n of proof.storageProof[0]!.proof) {
        witnessGroup.proofNodes.push(hexToBytes(n as `0x${string}`))
      }
      const mockResolver = {
        fetchWitnessAtAnchor: async () => witnessGroup,
      } as unknown as CustodyStateResolver
      ctx.stateProof = { registry: owRegistry, resolver: mockResolver, fullCustody: false }
      const owRes = await dispatchRpcMethod(ctx, 'eth_getProof', [addrHex, ['0x1'], '0x0'])
      assert.isUndefined(owRes.error, owRes.error?.message)
      const owProof = owRes.result as AccountProofJSON
      assert.equal(owProof.balance, '0x4563918244f40000')
      assert.equal(owProof.storageProof[0]!.key, '0x1')
      assert.equal(owProof.storageProof[0]!.value, '0x2a')
      assert.isAbove(owProof.storageProof[0]!.proof.length, 0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('pending nonce, pending eth_getTransactionByHash, and takePendingRaw multi-tx drain', async () => {
    const ctx = buildCtx()
    noteMinimalBlock(ctx.blockWindow, ctx.chain, ctx.hardfork, 1n)
    ctx.spine.headBlockNumber = 1n
    const common = new Common({ chain: ctx.chain, hardfork: liveHardfork(ctx.hardfork) })
    const pk = hexToBytes('0x3333333333333333333333333333333333333333333333333333333333333333')
    const sender = createAddressFromString(bytesToHex(privateToAddress(pk)))
    ctx.stateManager.putSnapBinaryAccountsBatch([
      {
        accountHash: keccak_256(sender.bytes),
        binaryAccount: accountToBinaryAccount(
          createAccount({ balance: 10_000_000_000_000_000_000n, nonce: 0n }),
        ),
        address: sender,
      },
    ])
    const pool = createEthyTxPool({
      stateManager: ctx.stateManager,
      chain: ctx.chain,
      hardfork: ctx.hardfork,
      chainId: 11155111n,
      maintenanceMs: 0,
      getEthPeerIds: () => [],
      sendEth: () => {},
    })
    ctx.getPendingTx = (h) => pool.getPendingTx(h)
    ctx.pendingTransactionCount = (a, base) => pool.pendingTransactionCount(a, base)
    const raw0 = bytesToHex(
      createLegacyTx(
        {
          nonce: 0n,
          gasPrice: 2_000_000_000n,
          gasLimit: 21_000n,
          to: '0x4444444444444444444444444444444444444444',
          value: 1n,
        },
        { common },
      )
        .sign(pk)
        .serialize(),
    )
    const raw1 = bytesToHex(
      createLegacyTx(
        {
          nonce: 1n,
          gasPrice: 2_000_000_000n,
          gasLimit: 21_000n,
          to: '0x4444444444444444444444444444444444444444',
          value: 2n,
        },
        { common },
      )
        .sign(pk)
        .serialize(),
    )
    const h0 = ((await pool.submitRawTransactionHex(raw0)) as { result: string }).result
    await pool.submitRawTransactionHex(raw1)

    const pendingCount = await dispatchRpcMethod(ctx, 'eth_getTransactionCount', [
      sender.toString(),
      'pending',
    ])
    assert.equal(pendingCount.result, '0x2')

    const pendingTx = await dispatchRpcMethod(ctx, 'eth_getTransactionByHash', [h0])
    assert.equal((pendingTx.result as { blockHash: null }).blockHash, null)
    assert.equal((pendingTx.result as { hash: string }).hash, h0)

    const drained = pool.takePendingRaw()
    assert.equal(drained.length, 2)
    assert.equal(pool.pendingCount(), 0)
  })

  it('eth_getLogs case-insensitive topics and -32005 below window', async () => {
    const ctx = buildCtx()
    for (let n = 5n; n <= 7n; n++) {
      noteMinimalBlock(ctx.blockWindow, ctx.chain, ctx.hardfork, n)
    }
    const outRange = await dispatchRpcMethod(ctx, 'eth_getLogs', [
      { fromBlock: '0x1', toBlock: '0x6', topics: ['0xABCDEF'] },
    ])
    assert.equal(outRange.error?.code, -32005)
    const above = await dispatchRpcMethod(ctx, 'eth_getLogs', [
      { fromBlock: '0x20', toBlock: '0x20' },
    ])
    assert.deepEqual(above.result, [])
    const caseTopic = await dispatchRpcMethod(ctx, 'eth_getLogs', [
      { fromBlock: '0x5', toBlock: '0x7', topics: ['0xabcdef'] },
    ])
    assert.deepEqual(caseTopic.result, [])
  })

  it('HTTP eth_subscribe is -32601; filter polling drains changes', async () => {
    const ctx = buildCtx()
    const sub = await dispatchRpcMethod(ctx, 'eth_subscribe', ['newHeads'])
    assert.equal(sub.error?.code, -32601)
    const hub = createRpcFilterHub({
      chain: ctx.chain,
      hardfork: ctx.hardfork,
      collectWindowLogs: () => [],
    })
    ctx.filters = hub
    const id = await dispatchRpcMethod(ctx, 'eth_newBlockFilter', [])
    const filterId = id.result as string
    noteMinimalBlock(ctx.blockWindow, ctx.chain, ctx.hardfork, 11n)
    const stored = ctx.blockWindow.getByNumber(11n)!
    hub.onNewHead(stored)
    const changes = await dispatchRpcMethod(ctx, 'eth_getFilterChanges', [filterId])
    assert.isArray(changes.result)
    assert.equal((changes.result as unknown[]).length, 1)
    const expired = hub.getChanges(filterId, Date.now() + 6 * 60_000)
    assert.isTrue('error' in expired)
    if (!('error' in expired)) return
    assert.equal(expired.error.code, -32000)
  })

  it('256-block window floor and byte-cap eviction', () => {
    const chain = chainConfigForNetwork('sepolia')
    const hardfork = activeHardfork(chain)
    const window = new RpcBlockWindowStore(chain, hardfork)
    for (let i = 0n; i < 260n; i++) noteMinimalBlock(window, chain, hardfork, i)
    assert.equal(window.earliest(), 4n)
    const span = window.latest()! - window.earliest()! + 1n
    assert.isTrue(span <= BigInt(RPC_BLOCK_WINDOW))
    const big = new RpcBlockWindowStore(chain, hardfork)
    const hugeBody = new Uint8Array(2 * 1024 * 1024)
    const common = new Common({ chain, hardfork: liveHardfork(hardfork) })
    for (let i = 0n; i < 20n; i++) {
      const header = createBlockHeaderFromNumber(i, common)
      big.noteBundle({
        blockNumber: i,
        headerRlp: header.serialize(),
        bodyRlp: hugeBody,
        receiptsEth69Rlp: RLP.encode([] as never),
      })
    }
    assert.isTrue(big.latest()! - big.earliest()! + 1n >= 16n)
    let bytes = 0
    for (let n = big.earliest()!; n <= big.latest()!; n++) {
      bytes += big.getByNumber(n)!.payloadBytes
    }
    assert.isAtMost(bytes, MAX_RPC_WINDOW_BYTES + 2 * 1024 * 1024)
  })

  it('RFC6455 codec: server frames unmasked, fragment assembly, unmasked & oversized client rejection', () => {
    const payload = new TextEncoder().encode('{"jsonrpc":"2.0","id":1}')
    // RFC 6455 §5.1: server frames MUST have MASK bit = 0
    assert.equal(encodeServerTextFrame(payload)[1]! & 0x80, 0)
    assert.equal(encodeServerCloseFrame(1000)[1]! & 0x80, 0)
    assert.equal(encodeServerPingFrame(new Uint8Array(0))[1]! & 0x80, 0)
    assert.equal(encodeServerPongFrame(new Uint8Array(0))[1]! & 0x80, 0)

    const state = createWsParserState()
    const mask = new Uint8Array([1, 2, 3, 4])
    const full = encodeClientTextFrame(payload, mask)
    const ev1 = pushWsBytes(state, full.subarray(0, 5), 1_048_576)
    assert.equal(ev1.length, 0)
    const ev2 = pushWsBytes(state, full.subarray(5), 1_048_576)
    assert.equal(ev2[0]?.kind, 'text')

    const unmaskedText = pushWsBytes(createWsParserState(), encodeServerTextFrame(payload), 1024)
    assert.equal(unmaskedText[0]?.kind, 'protocolError')
    const unmaskedPing = pushWsBytes(
      createWsParserState(),
      encodeServerPingFrame(new Uint8Array(0)),
      1024,
    )
    assert.equal(unmaskedPing[0]?.kind, 'protocolError')

    // Oversized payload length header rejected immediately before body arrives
    const hugeHeader = new Uint8Array([0x81, 0xfe, 0xff, 0xff, 1, 2, 3, 4])
    const tooBig = pushWsBytes(createWsParserState(), hugeHeader, 512)
    assert.deepEqual(tooBig[0], { kind: 'protocolError', closeCode: 1009 })
    assert.equal(secWebSocketAccept('dGhlIHNhbXBsZSBub25jZQ==').length, 28)
  })

  it('WebSocket origin/host 403, ping/pong, subscriptions, reorg removed:true, unsubscribe', async () => {
    const spine = createSpine('sepolia', 11155111n)
    const chain = chainConfigForNetwork('sepolia')
    const hardfork = activeHardfork(chain)
    const handle = await startJsonRpcServer({
      spine,
      stateManager: createFlatStateManager({ common: new Common({ chain, hardfork }) }),
      chain,
      hardfork,
      demo: true,
      host: '127.0.0.1',
      port: 0,
      portExplicit: true,
    })
    assert.isDefined(handle)
    const port = spine.rpc!.port

    // 1. Disallowed Origin -> 403
    const originRes = await new Promise<string>((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.write(
          `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: https://evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
        )
      })
      const buf: Uint8Array[] = []
      s.on('data', (d) => buf.push(new Uint8Array(d)))
      s.on('close', () => resolve(new TextDecoder().decode(concatBytes(...buf))))
      s.on('error', reject)
    })
    assert.include(originRes, '403 Forbidden')

    // 2. Disallowed Host -> 403
    const hostRes = await new Promise<string>((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.write(
          `GET / HTTP/1.1\r\nHost: evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
        )
      })
      const buf: Uint8Array[] = []
      s.on('data', (d) => buf.push(new Uint8Array(d)))
      s.on('close', () => resolve(new TextDecoder().decode(concatBytes(...buf))))
      s.on('error', reject)
    })
    assert.include(hostRes, '403 Forbidden')

    // 3. Valid upgrade + ping->pong + logs sub + noteReorg(removed:true) + unsubscribe
    const key = 'dGhlIHNhbXBsZSBub25jZQ=='
    const accept = secWebSocketAccept(key)
    const observed = await new Promise<{
      gotPong: boolean
      subId: string
      removedLog: boolean
      unsubscribeFirst: boolean
      unsubscribeSecond: boolean
    }>((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write(
          `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\n\r\n`,
        )
      })
      const chunks: Uint8Array[] = []
      let upgraded = false
      let gotPong = false
      let subId = ''
      let sentBlock = false
      let removedLog = false
      let sentUnsubscribe = false
      let unsubscribeFirst = false
      let unsubscribeSecond = false

      const sendPayload = (obj: unknown) => {
        socket.write(
          encodeClientTextFrame(
            new TextEncoder().encode(JSON.stringify(obj)),
            new Uint8Array([9, 8, 7, 6]),
          ),
        )
      }

      socket.on('data', (d) => {
        chunks.push(new Uint8Array(d))
        const rawText = new TextDecoder().decode(concatBytes(...chunks))
        if (!upgraded && rawText.includes('\r\n\r\n')) {
          assert.include(rawText, '101')
          assert.include(rawText, accept)
          upgraded = true
          socket.write(
            encodeClientControlFrame(
              0x9,
              new TextEncoder().encode('hi'),
              new Uint8Array([1, 2, 3, 4]),
            ),
          )
          sendPayload({ jsonrpc: '2.0', id: 1, method: 'eth_subscribe', params: ['logs', {}] })
          return
        }
        if (!upgraded) return
        const frames = decodeAllServerFrames(chunks)
        for (const f of frames) {
          if (f.opcode === 0xa && new TextDecoder().decode(f.payload) === 'hi') {
            gotPong = true
          }
          if (f.opcode !== 0x1) continue
          const msg = JSON.parse(new TextDecoder().decode(f.payload)) as {
            id?: number
            result?: unknown
            method?: string
            params?: { result?: { removed?: boolean } }
          }
          if (msg.id === 1 && typeof msg.result === 'string' && !sentBlock) {
            subId = msg.result
            sentBlock = true
            assert.equal(spine.rpc!.activeSubscriptions, 1)
            const common = new Common({ chain, hardfork })
            const hdr = createBlockHeaderFromNumber(20n, common)
            const addrA = hexToBytes('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
            const topic0 = hexToBytes(`0x${'33'.repeat(32)}`)
            const pk = hexToBytes(
              '0x4444444444444444444444444444444444444444444444444444444444444444',
            )
            const tx = createLegacyTx(
              {
                nonce: 0n,
                gasPrice: 1_000_000_000n,
                gasLimit: 21_000n,
                to: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              },
              { common },
            ).sign(pk)
            handle!.noteBundle({
              blockNumber: 20n,
              headerRlp: hdr.serialize(),
              bodyRlp: RLP.encode([[tx.raw()], []] as never),
              receiptsEth69Rlp: RLP.encode([
                [
                  new Uint8Array([0]),
                  new Uint8Array([1]),
                  bigIntToUnpaddedBytes(21_000n),
                  [[addrA, [topic0], new Uint8Array([1])]],
                ],
              ] as never),
            })
            handle!.noteReorg(19n)
          }
          if (msg.method === 'eth_subscription' && msg.params?.result?.removed === true) {
            removedLog = true
            if (!sentUnsubscribe) {
              sentUnsubscribe = true
              sendPayload({ jsonrpc: '2.0', id: 2, method: 'eth_unsubscribe', params: [subId] })
              sendPayload({ jsonrpc: '2.0', id: 3, method: 'eth_unsubscribe', params: [subId] })
            }
          }
          if (msg.id === 2) unsubscribeFirst = msg.result === true
          if (msg.id === 3) {
            unsubscribeSecond = msg.result === false
            socket.end()
            resolve({ gotPong, subId, removedLog, unsubscribeFirst, unsubscribeSecond })
          }
        }
      })
      socket.on('error', reject)
      socket.setTimeout(5000, () => {
        socket.destroy()
        reject(new Error('ws lifecycle test timed out'))
      })
    })
    assert.isTrue(observed.gotPong)
    assert.isTrue(observed.subId.startsWith('0x'))
    assert.isTrue(observed.removedLog)
    assert.isTrue(observed.unsubscribeFirst)
    assert.isTrue(observed.unsubscribeSecond)
    assert.equal(spine.rpc!.activeSubscriptions, 0)
    await handle!.stop()
  })

  it('ws disabled rejects upgrade with connection closed', async () => {
    const spine = createSpine('sepolia', 11155111n)
    const chain = chainConfigForNetwork('sepolia')
    const handle = await startJsonRpcServer({
      spine,
      stateManager: createFlatStateManager({
        common: new Common({ chain, hardfork: activeHardfork(chain) }),
      }),
      chain,
      hardfork: activeHardfork(chain),
      demo: true,
      host: '127.0.0.1',
      port: 0,
      portExplicit: true,
      wsEnabled: false,
    })
    const port = spine.rpc!.port
    await new Promise<void>((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write(
          `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
        )
      })
      socket.on('close', () => resolve())
      socket.on('error', () => resolve())
    })
    await handle!.stop()
  })
})
