import * as fs from 'node:fs'
import * as path from 'node:path'

import { assert, describe, it } from 'vitest'

const FORBIDDEN = ['flatStateManager', 'beacon-light', 'rpc/server', 'llamaServerBin'] as const

function scanFile(rel: string): string {
  const abs = path.join(import.meta.dirname, '..', rel)
  return fs.readFileSync(abs, 'utf8')
}

describe('[Ethy/WP-22]: rendezvous import isolation', () => {
  it('rendezvous entrypoint does not import state, RPC, CL, or AI stacks', () => {
    const rendezvousSrc = scanFile('src/cli/rendezvous.ts')
    const mainSrc = scanFile('src/cli/main.ts')
    assert.include(mainSrc, 'if (cli.rendezvous)')
    assert.include(mainSrc, 'runRendezvous(cli)')
    for (const needle of FORBIDDEN) {
      assert.notInclude(rendezvousSrc, needle)
    }
  })
})
