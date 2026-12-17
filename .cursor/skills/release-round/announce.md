# Announcements (phase 4)

The human posts; the agent delivers paste-ready copy. No auto-posting.

## Inputs

1. Re-read the phase-1 emphasis and the shipped round hub in root `CHANGELOG.md` (with owning package CHANGELOGs for details/snippets).
2. Confirm Twitter/X handle (historically `@EFJavaScript` — do not assume) and Discord invite/channel (`https://discord.gg/TNwARpR`) if unclear.

## Narrative by release type

| Type | Arc | Shape |
| --- | --- | --- |
| Bugfix / maintenance | What broke → fixed in `<version>` → links | Single tweet + Discord note |
| Security-sensitive | Impact without drama → upgrade path (no exploit recipe) | Tweet + Discord detail |
| Minor / multi-pillar / fork | Hook → weighted pillars → quick try → caveats → hub link | Short thread (4–7 tweets) + Discord post |

**One story, one audience.** Follow the Phase 1 weighting — highlight the headline pillars rather than listing every package in the monorepo.

## Guardrails

- **Scannable tweets:** one beat per tweet, short lines with breathing room, stay under 280 chars (URLs count as 23), never abbreviate real API names, put links at the end, `🧵` only on tweet 1, no `1/N` numbering unless asked.
- **Code:** inline backticks for a symbol or 2–3 lines max; longer code goes in a **snippet PNG** (`npm run snippet:png` — see below) with descriptive alt text.
- **Links & honesty:** link the round hub `https://github.com/ethereumjs/ethereumjs-monorepo/releases/tag/v<version>` as the primary URL (plus `npm i @ethereumjs/vm@<version>` or the featured package). Cite official Ethereum sources only (`eips.ethereum.org`, `blog.ethereum.org`, `ethereum-magicians.org`, `execution-specs` releases). Never over-promise production readiness on experimental features, and distinguish EthereumJS's **execution-layer** coverage (e.g. Amsterdam) from consensus-layer headliners (e.g. Glamsterdam / ePBS).

## Output kit

Deliver in one message:
1. **Twitter/X** — copy-paste tweet blocks + which PNG (if any) attaches to which tweet.
2. **Discord** — same facts with slightly more context (triage highlights, spec snapshot, fenced `npm i`).
3. **Optional third channel** (e.g. Ethereum Magicians) — only if the human asks or the emphasis warrants it.

**Optional snippet PNGs** (from `packages/*/examples/`):

```sh
npm run snippet:png -- --file=packages/vm/examples/runTxGasDimensions.ts \
  --lines=36-46 --title="Amsterdam: two gas dimensions" \
  --out=tmp/announce/amsterdam-gas.png
```
