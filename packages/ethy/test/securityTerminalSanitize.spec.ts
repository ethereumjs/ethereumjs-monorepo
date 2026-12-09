import { assert, describe, it } from 'vitest'

import { sanitizeTerminalText } from '../src/tui/ansi.ts'

describe('[Ethy/security]: terminal sanitize', () => {
  it('sanitizeTerminalText() strips OSC 52 and CSI clear', () => {
    const poison = 'ok\x1b]52;c;\x07\x1b[2Jevil'
    assert.equal(sanitizeTerminalText(poison), 'okevil')
  })

  it('sanitizeTerminalText() strips Unicode bidi overrides', () => {
    assert.equal(sanitizeTerminalText('a\u202Eevil'), 'aevil')
  })
})
