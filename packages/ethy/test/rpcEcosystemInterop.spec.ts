import * as net from 'node:net'
import { createBlockHeader } from '@ethereumjs/block'
import { Common } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import { hexToBytes } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { createEthySandbox } from '../src/evm/sandbox.ts'
import { activeHardfork, chainConfigForNetwork } from '../src/net/chainHardfork.ts'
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
  pushWsBytes,
  secWebSocketAccept,
} from '../src/rpc/wsCodec.ts'
import { createSpine } from '../src/spine/createSpine.ts'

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

function noteMinimalBlock(
  window: RpcBlockWindowStore,
  chain: ReturnType<typeof chainConfigForNetwork>,
  hardfork: string | (() => string),
  n: bigint,
  extra?: { excessBlobGas?: bigint; blobGasUsed?: bigint },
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
}

function createBlockHeaderFromNumber(
  n: bigint,
  common: Common,
  extra?: { excessBlobGas?: bigint; blobGasUsed?: bigint },
) {
  const data: Parameters<typeof createBlockHeader>[0] = {
    number: n,
    gasLimit: 30_000_000n,
  }
  if (extra?.excessBlobGas !== undefined) data.excessBlobGas = extra.excessBlobGas
  if (extra?.blobGasUsed !== undefined) data.blobGasUsed = extra.blobGasUsed
  return createBlockHeader(data, { common })
}

function decodeServerTextPayload(chunks: Buffer[]): unknown {
  const raw = Buffer.concat(chunks)
  const headerEnd = raw.indexOf('\r\n\r\n')
  const body = headerEnd >= 0 ? raw.subarray(headerEnd + 4) : raw
  let off = 0
  while (off + 2 <= body.length) {
    const opcode = body[off]! & 0x0f
    let len = body[off + 1]! & 0x7f
    let hdr = 2
    if (len === 126) {
      len = (body[off + 2]! << 8) | body[off + 3]!
      hdr = 4
    } else if (len === 127) {
      hdr = 10
      len = body.readUInt32BE(off + 6)
    }
    const start = off + hdr
    const end = start + len
    if (end > body.length) break
    if (opcode === 1) return JSON.parse(body.subarray(start, end).toString('utf8'))
    off = end
  }
  return undefined
}

describe('rpcEcosystemInterop (WP-24 Track E)', () => {
  it('MetaMask-shaped block and feeHistory N+1 percentiles', async () => {
    const ctx = buildCtx()
    noteMinimalBlock(ctx.blockWindow, ctx.chain, ctx.hardfork, 10n)
    ctx.spine.headBlockNumber = 10n
    const block = await dispatchRpcMethod(ctx, 'eth_getBlockByNumber', ['0xa', false])
    assert.isObject(block.result)
    const b = block.result as Record<string, unknown>
    assert.equal(b.totalDifficulty, '0x0')
    assert.isString(b.mixHash)
    assert.isString(b.size)
    const feeBad = await dispatchRpcMethod(ctx, 'eth_feeHistory', ['0x1', '0xa', [50, 10]])
    assert.equal(feeBad.error?.code, -32602)
    const fee = await dispatchRpcMethod(ctx, 'eth_feeHistory', ['0x1', '0xa', [25, 75]])
    const hist = fee.result as {
      baseFeePerGas: string[]
      gasUsedRatio: number[]
      reward?: string[][]
    }
    assert.equal(hist.baseFeePerGas.length, hist.gasUsedRatio.length + 1)
    assert.isArray(hist.reward)
    assert.equal(hist.reward![0]!.length, 2)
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
    assert.ok('error' in expired)
    assert.equal(expired.error.code, -32000)
  })

  it('256-block window floor and byte-cap eviction', () => {
    const chain = chainConfigForNetwork('sepolia')
    const hardfork = activeHardfork(chain)
    const window = new RpcBlockWindowStore(chain, hardfork)
    for (let i = 0n; i < 260n; i++) noteMinimalBlock(window, chain, hardfork, i)
    assert.equal(window.earliest(), 4n)
    const span = window.latest()! - window.earliest()! + 1n
    assert.ok(span <= BigInt(RPC_BLOCK_WINDOW))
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
    assert.ok(big.latest()! - big.earliest()! + 1n >= 16n)
    let bytes = 0
    for (let n = big.earliest()!; n <= big.latest()!; n++) {
      bytes += big.getByNumber(n)!.payloadBytes
    }
    assert.isAtMost(bytes, MAX_RPC_WINDOW_BYTES + 2 * 1024 * 1024)
  })

  it('RFC6455 codec: fragment assembly and unmasked client rejection', () => {
    const state = createWsParserState()
    const payload = new TextEncoder().encode('{"jsonrpc":"2.0","id":1}')
    const mask = new Uint8Array([1, 2, 3, 4])
    const full = encodeClientTextFrame(payload, mask)
    const ev1 = pushWsBytes(state, full.subarray(0, 5), 1_048_576)
    assert.equal(ev1.length, 0)
    const ev2 = pushWsBytes(state, full.subarray(5), 1_048_576)
    assert.equal(ev2[0]?.kind, 'text')
    const bad = pushWsBytes(createWsParserState(), encodeServerTextFrameUnmasked(payload), 1024)
    assert.equal(bad[0]?.kind, 'protocolError')
    assert.equal(secWebSocketAccept('dGhlIHNhbXBsZSBub25jZQ==').length, 28)
  })

  it('WebSocket upgrade and JSON-RPC over loopback TCP', async () => {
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
    const key = 'dGhlIHNhbXBsZSBub25jZQ=='
    const accept = secWebSocketAccept(key)
    const res = await new Promise<unknown>((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write(
          `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\n\r\n`,
        )
      })
      const chunks: Buffer[] = []
      let upgraded = false
      socket.on('data', (d) => {
        chunks.push(Buffer.from(d))
        const text = Buffer.concat(chunks).toString('utf8')
        if (!upgraded && text.includes('\r\n\r\n')) {
          assert.include(text, '101')
          assert.include(text, accept)
          upgraded = true
          const frame = encodeClientTextFrame(
            new TextEncoder().encode(
              JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'eth_subscribe',
                params: ['newHeads'],
              }),
            ),
            new Uint8Array([9, 8, 7, 6]),
          )
          socket.write(frame)
          return
        }
        if (upgraded) {
          const json = decodeServerTextPayload(chunks)
          if (json !== undefined) {
            socket.end()
            resolve(json)
          }
        }
      })
      socket.on('error', reject)
      socket.setTimeout(4000, () => {
        socket.destroy()
        reject(new Error('ws subscribe timed out'))
      })
    })
    assert.isString((res as { result?: string }).result)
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

function encodeServerTextFrameUnmasked(payload: Uint8Array): Uint8Array {
  const len = payload.length
  const out = new Uint8Array(2 + len)
  out[0] = 0x81
  out[1] = len
  out.set(payload, 2)
  return out
}
