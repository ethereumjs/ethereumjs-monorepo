# Release notes & CHANGELOG craft

Release notes serve **two readers with the same progressive-disclosure structure**: busy **humans** (skimming in 10 seconds, then diving into what they care about) and **coding agents** (pointed at a release URL to assess impact on a downstream repo).

Include/omit rules live in [releases.mdc](../../rules/releases.mdc).

## Hard invariants

- **Exact version header:** `## <version> - YYYY-MM-DD` (parsed by `release-github.ts` and `release-verify.ts`).
- **Promote & clear `## Unreleased`:** fold accumulated `## Unreleased` notes into the new version section, cross-check against squash commits/PRs since the last release tag, and remove (or empty) `## Unreleased`. `release-verify.ts --pre` fails if non-empty `## Unreleased` text remains.
- **Cover root + every active package** in `scripts/release-packages.ts`. Quiet packages still get a version section (`Maintenance release, no active changes`).

## Two-layer architecture

### 1. Root `CHANGELOG.md` — the round hub (`v<version>`, GitHub Latest)

Single entry point for the whole release round — what gets shared socially and what users hand to an AI agent. Structure by **progressive disclosure**, not a rigid template:

1. **10-second triage table** at the top: `Pillar | Packages | Status | Upgrade impact`.
2. **Weighted stories** for the round's real themes — ordered by weight from the Phase 1 Weighting Map, each shaped by its archetype (below). Skip prose for anything that doesn't earn it.
3. **Notable mid-size changes & caveats** — compact bullet list with real symbol names for changes that don't need a full story.
4. **Package index** — compact list linking each active package's `packages/<pkg>/CHANGELOG.md` (with a 1-line summary or `maintenance`).

*(For a quiet bugfix patch, the entire root entry can be 10 lines: triage table + 3 bullets + package index.)*

### 2. Per-package `packages/<pkg>/CHANGELOG.md` (`@ethereumjs/<pkg>@<version>`)

Lean, self-contained, and **package-owned** — never copy-paste a 200-word round essay into every package:

- **1-line round link** at the top: `Part of the [EthereumJS v<version>](https://github.com/ethereumjs/ethereumjs-monorepo/releases/tag/v<version>) release round.`
- **Package highlights / quick start** — *only* when this package owns a headline feature, new debut, migration, or caveat.
- **`### Changes`** — flat, scannable, PR-linked bullets (`[#NNNN](https://github.com/ethereumjs/ethereumjs-monorepo/pull/NNNN)`), grouped per user-facing change (or `Maintenance release, version sync for @ethereumjs/* <version>` for quiet packages).

## Weighting tiers & narrative archetypes

Match prose depth to actual significance — never pad minor items or flatten big milestones:

| Tier | When | Treatment |
| --- | --- | --- |
| **Headline** | Cross-library hardfork milestone, major opt-in architecture/perf track, new package debut | Dedicated section in root hub + focused API snippet in the owning package only |
| **Mid-size** | Useful new helpers, perf wins, input guards, RPC/API additions | 1–2 crisp bullets with real identifiers (root summary + owning package `Changes`) |
| **Quiet** | No user-facing changes in that package | Single maintenance line; zero filler |

Choose the **archetype** that fits each headline (combine or skip freely):

- **Hardfork / cross-library milestone** — spec release pin, testnet/mainnet schedule, which packages participate, and explicit impact on earlier hardforks.
- **New package debut** — what problem it solves, what works today, 5–8 line runnable quick start, explicit maturity boundary.
- **Opt-in feature / architecture** — why it exists, headline numbers/tradeoff, exact opt-in flag/export, honest caveats.
- **Breaking / security / re-activation caveat** — lead with what changed, who is affected, and the exact migration or review status.

## Agent-readiness contract

Every release note — root hub and package CHANGELOGs — must make downstream agent audits effortless:

1. **Real identifiers:** name exact exports, options, hardforks, and error codes (`createVM({ binary: true })`, `FlatStateManager`, `BinaryAccount`, `Hardfork.Amsterdam`) — never vague phrases like *"various improvements"*.
2. **Explicit status tags:** label maturity and risk plainly (`Stable`, `Experimental`, `New`, `Breaking`, `Under review`, `Security`).
3. **Explicit upgrade impact:** state clearly whether existing callers are unaffected (*"Drop-in on Osaka and earlier"*) or must act (*"Breaking in `@ethereumjs/e2store` if calling X"*).
4. **Flat greppable index:** keep per-package `### Changes` flat with PR links so agents can parse exact deltas without decoding prose.

Tone: concrete, curious, and honest — no hype banners. Good tone references in this repo: `packages/vm/CHANGELOG.md` (`10.1.3`) and `packages/block/CHANGELOG.md` (`10.1.2`).
