import { EventEmitter } from 'node:events'

import { Mainnet } from '@ethereumjs/common'
import { FlatStateManager } from '@ethereumjs/statemanager'
import { assert, describe, it } from 'vitest'

import { createEthySandbox } from '../src/evm/sandbox.ts'
import { RpcBlockWindowStore } from '../src/rpc/blockWindowStore.ts'
import { dispatchRpcMethod } from '../src/rpc/methods.ts'
import {
  type RpcSecurityConfig,
  applyRpcRequestPreflight,
  corsOriginAllowed,
  describeRpcSecurityPosture,
  isLoopbackBindHost,
  parseRpcCorsCsv,
  parseRpcHostsCsv,
  rpcCorsResponseHeaders,
} from '../src/rpc/security.ts'
import { createSpine } from '../src/spine/createSpine.ts'

class MockRes extends EventEmitter {
  statusCode = 0
  headers: Record<string, string> = {}
  body = ''
  writeHead(code: number, headers: Record<string, string>) {
    this.statusCode = code
    this.headers = headers
  }
  end(chunk?: string) {
    if (chunk !== undefined) this.body = chunk
  }
}

const cfg: RpcSecurityConfig = {
  boundHost: '127.0.0.1',
  allowedHosts: ['127.0.0.1', 'localhost'],
  hostCheckDisabled: false,
  corsDomains: [],
  corsWildcard: false,
}

describe('[Ethy/security]: JSON-RPC preflight & CORS hardening', () => {
  it('rejects DNS-rebinding Host headers with 403', () => {
    const res = new MockRes()
    const out = applyRpcRequestPreflight(
      {
        method: 'POST',
        headers: {
          host: 'evil.example:8545',
          'content-type': 'application/json',
        },
      } as import('node:http').IncomingMessage,
      res as unknown as import('node:http').ServerResponse,
      cfg,
    )
    assert.equal(out, 'handled')
    assert.equal(res.statusCode, 403)
  })

  it('returns 403 for disallowed Origin and 415 for non-JSON Content-Type', () => {
    const resOrigin = new MockRes()
    assert.equal(
      applyRpcRequestPreflight(
        {
          method: 'POST',
          headers: {
            host: '127.0.0.1:8545',
            origin: 'https://evil.example',
            'content-type': 'application/json',
          },
        } as import('node:http').IncomingMessage,
        resOrigin as unknown as import('node:http').ServerResponse,
        cfg,
      ),
      'handled',
    )
    assert.equal(resOrigin.statusCode, 403)

    const resCt = new MockRes()
    assert.equal(
      applyRpcRequestPreflight(
        {
          method: 'POST',
          headers: {
            host: '127.0.0.1:8545',
            'content-type': 'text/plain',
          },
        } as import('node:http').IncomingMessage,
        resCt as unknown as import('node:http').ServerResponse,
        cfg,
      ),
      'handled',
    )
    assert.equal(resCt.statusCode, 415)
  })

  it('prevents port and suffix-domain CORS bypasses on explicit localhost rules', () => {
    const explicitPortCfg: RpcSecurityConfig = {
      ...cfg,
      corsDomains: ['http://localhost:5173'],
    }
    assert.equal(corsOriginAllowed('http://localhost:5173', explicitPortCfg), true)
    assert.equal(corsOriginAllowed('http://localhost:3000', explicitPortCfg), false)
    assert.equal(corsOriginAllowed('http://localhost:5173.evil.com', explicitPortCfg), false)

    const wildcardPortCfg: RpcSecurityConfig = {
      ...cfg,
      corsDomains: ['http://localhost:*', 'chrome-extension://*'],
    }
    assert.equal(corsOriginAllowed('http://localhost:5173', wildcardPortCfg), true)
    assert.equal(corsOriginAllowed('http://localhost:8545', wildcardPortCfg), true)
    assert.equal(corsOriginAllowed('http://localhost:5173.evil.com', wildcardPortCfg), false)
    assert.equal(corsOriginAllowed('chrome-extension://abcdefghijklmnop', wildcardPortCfg), true)
    assert.equal(corsOriginAllowed('chrome-extension://bad/path', wildcardPortCfg), false)
  })

  it('handles OPTIONS preflight and Vary: Origin for allowed origins', () => {
    const allowedCfg: RpcSecurityConfig = {
      ...cfg,
      corsDomains: ['http://localhost:5173'],
    }
    const res = new MockRes()
    const out = applyRpcRequestPreflight(
      {
        method: 'OPTIONS',
        headers: {
          host: 'localhost:8545',
          origin: 'http://localhost:5173',
        },
      } as import('node:http').IncomingMessage,
      res as unknown as import('node:http').ServerResponse,
      allowedCfg,
    )
    assert.equal(out, 'handled')
    assert.equal(res.statusCode, 204)
    assert.equal(res.headers['Access-Control-Allow-Origin'], 'http://localhost:5173')
    assert.equal(res.headers['Vary'], 'Origin')

    const postHeaders = rpcCorsResponseHeaders(
      {
        headers: { origin: 'http://localhost:5173' },
      } as import('node:http').IncomingMessage,
      allowedCfg,
    )
    assert.equal(postHeaders['Access-Control-Allow-Origin'], 'http://localhost:5173')
    assert.equal(postHeaders['Vary'], 'Origin')
  })

  it('allows CLI POST without Origin and describes posture accurately', () => {
    const res = new MockRes()
    assert.equal(
      applyRpcRequestPreflight(
        {
          method: 'POST',
          headers: {
            host: '127.0.0.1:8545',
            'content-type': 'application/json',
          },
        } as import('node:http').IncomingMessage,
        res as unknown as import('node:http').ServerResponse,
        cfg,
      ),
      'ok',
    )
    assert.equal(isLoopbackBindHost('127.0.0.1'), true)
    assert.equal(isLoopbackBindHost('::1'), true)
    assert.equal(isLoopbackBindHost('0.0.0.0'), false)
    assert.deepEqual(parseRpcHostsCsv(undefined, '127.0.0.1'), [
      'localhost',
      '127.0.0.1',
      '[::1]',
      '::1',
    ])
    assert.deepEqual(parseRpcCorsCsv('*'), { domains: [], wildcard: true })
    assert.deepEqual(describeRpcSecurityPosture(cfg), {
      bind: 'loopback',
      hosts: '127.0.0.1,localhost',
      cors: 'off',
    })
  })

  it('resolveStateTag returns error for unknown blockHash instead of head fallback', async () => {
    const spine = createSpine('mainnet', 2n)
    spine.headBlockNumber = 2n
    const blockWindow = new RpcBlockWindowStore(Mainnet, 'paris')
    const ctx = {
      spine,
      stateManager: new FlatStateManager(),
      chain: Mainnet,
      hardfork: 'paris',
      demo: false,
      blockWindow,
      sandbox: createEthySandbox({
        spine,
        stateManager: new FlatStateManager(),
        chain: Mainnet,
        hardfork: 'paris',
        blockWindow,
      }),
    }
    const out = await dispatchRpcMethod(ctx, 'eth_getBalance', [
      '0x0000000000000000000000000000000000000001',
      { blockHash: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
    ])
    assert.ok('error' in out && out.error !== undefined)
    if (!('error' in out) || out.error === undefined) return
    assert.equal(out.error.code, -32602)
    assert.match(out.error.message, /Unknown block hash/)
  })
})
