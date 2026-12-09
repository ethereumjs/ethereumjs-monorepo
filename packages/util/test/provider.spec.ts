import { assert, describe, it, vi } from 'vitest'

import { fetchFromProvider, getProvider } from '../src/index.ts'

const providerUrl = 'https://myfakeprovider.com'
const fakeEthersProvider = {
  _getConnection(): any {
    const fakeConnection = {
      url: 'localhost:8545',
    }
    return fakeConnection
  },
}

describe('[Util]: getProvider', () => {
  it('normalizes string and ethers-style provider URLs', () => {
    assert.strictEqual(
      getProvider(providerUrl),
      providerUrl,
      'returned correct provider url string',
    )
    assert.strictEqual(
      getProvider(fakeEthersProvider),
      fakeEthersProvider._getConnection().url,
      'returned correct provider url string',
    )
    assert.throws(
      // @ts-expect-error -- Testing wrong input
      () => getProvider(1),
      'Must provide valid provider URL or Web3Provider',
      undefined,
      'throws correct error',
    )
  })
})

describe('[Util]: fetchFromProvider', () => {
  it('returns json.result when checkRpcError is false and envelope has error', async () => {
    vi.stubGlobal('fetch', async () => {
      return {
        json: async () => ({
          error: { code: -32000, message: 'fail' },
          result: '0x2',
        }),
        text: async () => 'ERROR',
        ok: true,
      }
    })
    const res = await fetchFromProvider(providerUrl, {
      method: 'eth_getBalance',
      params: ['0xabcd'],
    })
    assert.strictEqual(res, '0x2')
    vi.unstubAllGlobals()
  })

  it('throws when checkRpcError is true and envelope has error', async () => {
    vi.stubGlobal('fetch', async () => {
      return {
        json: async () => ({
          error: { code: -32000, message: 'fail' },
          result: null,
        }),
        text: async () => 'ERROR',
        ok: true,
      }
    })
    try {
      await fetchFromProvider(
        providerUrl,
        { method: 'eth_getBalance', params: ['0xabcd'] },
        { checkRpcError: true },
      )
      assert.fail('should throw')
    } catch (err: unknown) {
      assert.isTrue((err as Error).message.includes('JSONRPCError'))
    }
    vi.unstubAllGlobals()
  })

  it('returns the response of the jsonrpc request', async () => {
    vi.stubGlobal('fetch', async (_url: string, _req: any) => {
      return {
        json: async () => {
          return {
            result: '0x1',
          }
        },
        text: async () => {
          return 'ERROR'
        },
        ok: true,
      }
    })
    const res = await fetchFromProvider(providerUrl, {
      method: 'eth_getBalance',
      params: ['0xabcd'],
    })
    assert.strictEqual(res, '0x1', 'returned correct response')
    vi.unstubAllGlobals()
  })

  it('surfaces fetch errors when global fetch is unavailable', async () => {
    try {
      await fetchFromProvider(providerUrl, {
        method: 'eth_getBalance',
        params: ['0xabcd'],
      })
      assert.fail('should throw')
    } catch (err: any) {
      assert.isTrue(err.message.includes('fetch'), 'tried to fetch and failed')
    }
  })

  it('throws a formatted error when an error is returned from the RPC', async () => {
    vi.stubGlobal('fetch', async (_url: string, _req: any) => {
      return {
        text: async () => {
          return 'ERROR'
        },
        ok: false,
      }
    })
    try {
      await fetchFromProvider(providerUrl, {
        method: 'eth_getBalance',
        params: ['0xabcd'],
      })
      assert.fail('should throw')
    } catch (err: any) {
      assert.isTrue(err.message.includes('ERROR'), 'received a formatted RPC error')
      assert.isTrue(err.message.includes('eth_getBalance'), 'error is for correct method')
    }
    vi.unstubAllGlobals()
  })

  it('aborts the request when the timeout is exceeded', async () => {
    vi.stubGlobal('fetch', async (_url: string, req: any) => {
      // Simulate a slow provider by waiting until the signal aborts
      return new Promise((_resolve, reject) => {
        req.signal.addEventListener('abort', () => {
          reject(req.signal.reason)
        })
      })
    })
    try {
      await fetchFromProvider(
        providerUrl,
        { method: 'eth_getBalance', params: ['0xabcd'] },
        { timeout: 50 },
      )
      assert.fail('should throw')
    } catch (err: any) {
      assert.isTrue(
        err.name === 'TimeoutError' || err.name === 'AbortError',
        'throws a TimeoutError or AbortError',
      )
    }
    vi.unstubAllGlobals()
  })

  it('handles the corner case of res.text() failing because of a network error not receiving the full response', async () => {
    vi.stubGlobal('fetch', async (_url: string, _req: any) => {
      return {
        text: async () => {
          throw new Error('network dropped request halfway through')
        },
        ok: false,
      }
    })
    try {
      await fetchFromProvider(providerUrl, {
        method: 'eth_getBalance',
        params: ['0xabcd'],
      })
      assert.fail('should throw')
    } catch (err: any) {
      assert.isTrue(err.message.includes('Could not parse error'), 'received a formatted RPC error')
      assert.isTrue(err.message.includes('eth_getBalance'), 'error is for correct method')
    }
    vi.unstubAllGlobals()
  })
})
