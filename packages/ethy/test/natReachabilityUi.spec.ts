import { assert, describe, it } from 'vitest'

import { createSpine } from '../src/spine/createSpine.ts'
import { peersTableWidget } from '../src/tools/diagnose.ts'
import { stripAnsi } from '../src/tui/ansi.ts'
import { renderCockpit } from '../src/tui/cockpit.ts'
import { createInitialViewState } from '../src/tui/prompt.ts'

describe('[Ethy/WP-22]: NAT reachability UI', () => {
  it('cockpit Peers row and diagnose preface surface reachability', () => {
    const spine = createSpine('sepolia', 11155111n)
    spine.nat = {
      mode: 'auto',
      reachability: 'nat',
      externalIp: '203.0.113.42',
      inboundAccepted: 0,
    }
    const view = createInitialViewState()
    const cockpit = stripAnsi(renderCockpit(spine, view, 100).join('\n'))
    assert.include(cockpit, 'NAT')
    const widget = peersTableWidget(spine)
    if (widget.kind !== 'table') throw new Error('expected table widget')
    const reach = widget.preface?.find((e) => e.key === 'Reachability')?.value ?? ''
    assert.include(reach, 'NAT (outbound serving)')
    assert.include(reach, '203.0.113.42')

    // Auto-mode UPnP mapping still surfaces UPnP label via nat.source
    spine.nat = {
      mode: 'auto',
      reachability: 'port_mapped',
      source: 'igd',
      externalIp: '203.0.113.55',
      mappedTcpPort: 30303,
      inboundAccepted: 0,
    }
    const mappedWidget = peersTableWidget(spine)
    if (mappedWidget.kind !== 'table') throw new Error('expected table widget')
    const mappedLine = mappedWidget.preface?.find((e) => e.key === 'Reachability')?.value ?? ''
    assert.include(mappedLine, 'UPnP :30303')
  })
})
