# CHANGELOG craft (dual audience)

One `CHANGELOG.md` per active package serves **humans** (integrators, protocol devs) and **agents** (including `scripts/release-github.ts` and `scripts/release-verify.ts`). Do not maintain a separate machine changelog.

Include/omit rules live in [releases.mdc](../../rules/releases.mdc).

## Hard invariants

- **Exact version header:** `## <version> - YYYY-MM-DD` (required by `release-github.ts` and `release-verify.ts`).
- **Promote & clear `## Unreleased`:** fold accumulated `## Unreleased` bullets into the new version section, cross-check against squash commits/PRs since the last release tag, and remove (or empty) `## Unreleased`. `release-verify.ts --pre` fails if non-empty `## Unreleased` text remains.
- **Cover every active package** in `scripts/release-packages.ts`. Quiet packages still get a version section (`Maintenance release, no active changes`).
- **Real identifiers + PR links:** name actual exports, options, hardforks, and error codes (`createVM`, `Hardfork.Amsterdam`, `RunBlockOpts.blockAccessList`) and link PRs (`[#NNNN](https://github.com/ethereumjs/ethereumjs-monorepo/pull/NNNN)`). Group related PRs into one bullet per user-facing change.

## Shape & tone

Scale depth to the phase-1 emphasis — do not force a feature essay onto a quiet patch, and do not copy a 200-word fork walkthrough into packages with no API change.

- **Quiet patch:** short shared `### Release round overview` (2–3 sentences) + `### At a glance` + `### Changes`.
- **Feature / minor / fork round:**
  1. `### Release round overview` — 3–5 sentences, **same text in every active package**; link to `@ethereumjs/vm` for the full story.
  2. `### \`@ethereumjs/<pkg>\`` — one concrete paragraph on what *this* package owns in this round.
  3. `### At a glance` — scannable identifier bullets (or `Maintenance release, version sync for @ethereumjs/* <version>`).
  4. Optional themed section (only when explanation/migration/caveat is needed; short runnable snippet in the **owning** package only).
  5. `### Changes` — user-facing bullets with PR links.

**Reference examples in this repo:** `packages/vm/CHANGELOG.md` (`10.1.3` for a feature round) and `packages/block/CHANGELOG.md` (`10.1.2` for concise tone). Tone is concrete and honest — call out experimental status or re-activation caveats plainly without hype banners.
