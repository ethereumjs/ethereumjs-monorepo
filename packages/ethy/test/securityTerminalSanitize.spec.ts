import { assert, describe, it } from 'vitest'

import { clientFamilyFromClientId } from '../src/persist/peerBook.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { livePlazaDebugSections } from '../src/tools/livePlaza.ts'
import { sanitizeTerminalText } from '../src/tui/ansi.ts'
import { renderLiveHeadPlazaUIComponent } from '../src/tui/components/LiveHeadPlazaUIComponent.ts'

describe('[Ethy/security]: terminal escape sanitization', () => {
  it('sanitizeTerminalText() strips OSC 52, unterminated OSC, CSI, 8-bit CSI/OSC, DCS, and bidi overrides', () => {
    const poison =
      'ok \x1b]52;c;YWJj\x07\x1b[2J\x9b31m\x9d0;title\x9c\x1bP1$r\x1b\\mid \u202Eevil\x1b]0;unterminated'
    assert.equal(sanitizeTerminalText(poison), 'ok mid evil')
  })

  it('clientFamilyFromClientId() strips terminal escape sequences from peer HELLO clientId', () => {
    const fam = clientFamilyFromClientId('Geth\x1b]52;c;\x07\x1b[31m/v1.15.0')
    assert.equal(fam, 'Geth')
  })

  it('LiveHeadPlaza and /live debug sections neutralize OSC/CSI/RLO in graffiti and moments', () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.phase = 'HEAD_FOLLOWING'
    spine.economy = {
      hasBlocks: true,
      latestBlockNumber: 42,
      latestProposerGraffiti: 'Builder\x1b]52;c;eHl6\x07\u202E\x1b[2J',
      topContracts: [],
      moments: [
        {
          id: 'm1',
          kind: 'graffiti_note',
          badge: 'NOTE',
          timestampSec: 1_700_000_000,
          headline: 'Graffiti \x1b]0;PWN\x07\u202Ealert',
        },
      ],
    } as any

    const lines = renderLiveHeadPlazaUIComponent(spine, 100, 18, 0)
    const joined = lines.join('\n')
    assert.ok(!joined.includes('\x1b]52'))
    assert.ok(!joined.includes('\x1b]0;'))
    assert.ok(!joined.includes('\x1b[2J'))
    assert.ok(!joined.includes('\u202E'))

    const sections = livePlazaDebugSections(spine)
    const graffitiEntry = sections
      .flatMap((s) => s.entries)
      .find((e) => e.key === 'Proposer graffiti')
    assert.equal(graffitiEntry?.value, 'Builder')
  })
})
