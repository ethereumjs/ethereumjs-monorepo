# Announcements (phase 4)

The human posts; the agent delivers paste-ready copy. No auto-posting.

## Inputs

1. Re-read the phase-1 emphasis and what actually shipped (`packages/vm/CHANGELOG.md` is the richest source).
2. Confirm Twitter/X handle (historically `@EFJavaScript` — do not assume) and Discord invite/channel (`https://discord.gg/TNwARpR`) if unclear.

## Narrative by release type

| Type | Arc | Shape |
| --- | --- | --- |
| Bugfix / maintenance | What broke → fixed in `<version>` → links | Single tweet + Discord note |
| Security-sensitive | Impact without drama → upgrade path (no exploit recipe) | Tweet + Discord detail |
| Minor / feature / fork | Hook → what's new → quick try → caveats → links | Short thread (4–7 tweets) + Discord post |

**One story, one audience.** Highlight the packages that carry the story rather than listing every package in the monorepo.

## Guardrails

- **Scannable tweets:** one beat per tweet, short lines with breathing room, stay under 280 chars (URLs count as 23), never abbreviate real API names, put links at the end, `🧵` only on tweet 1, no `1/N` numbering unless asked.
- **Code:** inline backticks for a symbol or 2–3 lines max; longer code goes in a **snippet PNG** (`npm run snippet:png` — see below) with descriptive alt text.
- **Links & honesty:** link `@ethereumjs/vm@<version>` GitHub release and `npm i @ethereumjs/vm@<version>`. Cite official Ethereum sources only (`eips.ethereum.org`, `blog.ethereum.org`, `ethereum-magicians.org`, `execution-specs` releases). Never over-promise production readiness on experimental features, and distinguish EthereumJS's **execution-layer** coverage (e.g. Amsterdam) from consensus-layer headliners (e.g. Glamsterdam / ePBS).

## Output kit

Deliver in one message:
1. **Twitter/X** — copy-paste tweet blocks + which PNG (if any) attaches to which tweet.
2. **Discord** — same facts with slightly more context (spec snapshot, fenced `npm i`).
3. **Optional third channel** (e.g. Ethereum Magicians) — only if the human asks or the emphasis warrants it.

**Optional snippet PNGs** (from `packages/*/examples/`):

```sh
npm run snippet:png -- --file=packages/vm/examples/runTxGasDimensions.ts \
  --lines=36-46 --title="Amsterdam: two gas dimensions" \
  --out=tmp/announce/amsterdam-gas.png
```
