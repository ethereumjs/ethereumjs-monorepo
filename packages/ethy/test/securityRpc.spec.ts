import { EventEmitter } from 'node:events'

import { assert, describe, it } from 'vitest'

import { type RpcSecurityConfig, applyRpcRequestPreflight } from '../src/rpc/security.ts'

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

describe('[Ethy/security]: JSON-RPC preflight', () => {
  it('applyRpcRequestPreflight() returns 403 for disallowed Origin', () => {
    const res = new MockRes()
    const out = applyRpcRequestPreflight(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1',
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
      } as import('node:http').IncomingMessage,
      res as unknown as import('node:http').ServerResponse,
      cfg,
    )
    assert.equal(out, 'handled')
    assert.equal(res.statusCode, 403)
  })

  it('applyRpcRequestPreflight() returns 415 for non-JSON Content-Type', () => {
    const res = new MockRes()
    const out = applyRpcRequestPreflight(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1',
          'content-type': 'text/plain',
        },
      } as import('node:http').IncomingMessage,
      res as unknown as import('node:http').ServerResponse,
      cfg,
    )
    assert.equal(out, 'handled')
    assert.equal(res.statusCode, 415)
  })

  it('applyRpcRequestPreflight() allows CLI POST without Origin', () => {
    const res = new MockRes()
    const out = applyRpcRequestPreflight(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1',
          'content-type': 'application/json',
        },
      } as import('node:http').IncomingMessage,
      res as unknown as import('node:http').ServerResponse,
      cfg,
    )
    assert.equal(out, 'ok')
  })
})
