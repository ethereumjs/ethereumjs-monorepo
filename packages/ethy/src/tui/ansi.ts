export const RESET = '\x1b[0m'
export const BOLD = '\x1b[1m'
export const DIM = '\x1b[2m'
export const UNDERLINE = '\x1b[4m'

export const FG = {
  black: '\x1b[30m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  magenta: '\x1b[35m',
  red: '\x1b[31m',
} as const

export const BG = {
  cyan: '\x1b[46m',
} as const

/** Alternate screen buffer on / off. */
export const ALT_SCREEN_ON = '\x1b[?1049h'
export const ALT_SCREEN_OFF = '\x1b[?1049l'

export const CURSOR_HIDE = '\x1b[?25l'
export const CURSOR_SHOW = '\x1b[?25h'

/** 1-based cursor address, same as a terminal CUP. */
export function cursorTo(row: number, col: number): string {
  return `\x1b[${row};${col}H`
}

export function syncOutputBegin(): string {
  return '\x1b[?2026h'
}

export function syncOutputEnd(): string {
  return '\x1b[?2026l'
}

export function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, '')
}

const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g
const CSI_RE = /\x1b\[[ -?]*[ -/]*[@-~]/g
const C1_CSI_RE = /\x9b[ -?]*[ -/]*[@-~]/g
const C1_OSC_RE = /\x9d[^\x07\x9c]*(?:\x07|\x9c|$)/g
const DCS_RE = /\x1b[PX^_][\s\S]*?(?:\x1b\\|$)/g
const TWO_BYTE_ESC_RE = /\x1b[@-Z\\-_]/g
const C1_RE = /[\x80-\x9f]/g
const BIDI_OVERRIDE_RE = /[\u202A-\u202E\u2066-\u2069]/g

/** Strip terminal control sequences from untrusted text (preserves intentional Ethy SGR only when applied before styling). */
export function sanitizeTerminalText(raw: string, opts?: { allowNewlines?: boolean }): string {
  const allowNewlines = opts?.allowNewlines === true
  const out = raw
    .replace(OSC_RE, '')
    .replace(CSI_RE, '')
    .replace(C1_CSI_RE, '')
    .replace(C1_OSC_RE, '')
    .replace(DCS_RE, '')
    .replace(TWO_BYTE_ESC_RE, '')
    .replace(BIDI_OVERRIDE_RE, '')
    .replace(C1_RE, '')
  let cleaned = ''
  for (let i = 0; i < out.length; i++) {
    const code = out.charCodeAt(i)
    if (code === 0x1b) continue
    if (code < 0x20 && !(allowNewlines && code === 0x0a)) continue
    if (code === 0x7f) continue
    cleaned += out[i]
  }
  return cleaned
}

export function visibleWidth(s: string): number {
  return stripAnsi(s).length
}

export function padVisible(s: string, width: number): string {
  const vis = visibleWidth(s)
  if (vis >= width) return s
  return s + ' '.repeat(width - vis)
}

export function truncateVisible(s: string, max: number): string {
  const plain = stripAnsi(s)
  if (plain.length <= max) return s
  return plain.slice(0, Math.max(0, max - 1)) + '…'
}
