import { sanitizeTerminalText } from '../tui/ansi.ts'

const DEFAULT_MAX_LEN = 512

const BIDI_AND_ZW = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu

export function sanitizeUntrustedOnChainText(raw: string, maxLen = DEFAULT_MAX_LEN): string {
  let out = sanitizeTerminalText(raw, { allowNewlines: false })
  out = out.replace(BIDI_AND_ZW, '')
  out = out.replace(/<\/untrusted_onchain_data>/gi, '')
  out = out.replace(/\r\n/g, '\n').replace(/[\n\t]+/g, ' ')
  out = out.replace(/\s+/g, ' ').trim()
  if (out.length > maxLen) {
    out = `${out.slice(0, maxLen - 1)}…`
  }
  return out
}

export function wrapUntrustedData(label: string, raw: string, maxLen?: number): string {
  const safeLabel = sanitizeUntrustedOnChainText(label, 64)
  const body = sanitizeUntrustedOnChainText(raw, maxLen)
  return `<untrusted_onchain_data field="${safeLabel}">${body}</untrusted_onchain_data>`
}
