import { assert, describe, it } from 'vitest'

import { readResponseBytesWithLimit } from '../src/httpBody.ts'

describe('[Util/HttpBody]: readResponseBytesWithLimit', () => {
  it('throws when Content-Length is above cap', async () => {
    const res = new Response('x', { headers: { 'content-length': '999' } })
    try {
      await readResponseBytesWithLimit(res, 10)
      assert.fail('expected throw')
    } catch {
      // expected
    }
  })

  it('cancels mid-stream when chunks exceed cap', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(8))
        controller.enqueue(new Uint8Array(8))
        controller.close()
      },
    })
    const res = new Response(stream)
    try {
      await readResponseBytesWithLimit(res, 10)
      assert.fail('expected throw')
    } catch {
      // expected
    }
  })

  it('rejects negative, fractional, and non-finite maxBytes', async () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      try {
        await readResponseBytesWithLimit(new Response('ok'), bad)
        assert.fail(`expected throw for maxBytes=${bad}`)
      } catch {
        // expected
      }
    }
  })
})
