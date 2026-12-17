---
name: release-round
description: Runs a coordinated EthereumJS npm release round in four human-gated checkpoints — scope/readiness/weighting map, release PR prep (root + package CHANGELOGs + bump + pre-verify), publish and post-verify, and optional announcements. Use when the user asks to prepare or ship a release, bump all @ethereumjs packages, write release notes, or publish to npm and GitHub.
---

# Release round

Versioning policy: [DEVELOPER.md](../../../DEVELOPER.md) § Releases. Invariants: [releases.mdc](../../rules/releases.mdc). Package manifest: [`scripts/release-packages.ts`](../../../scripts/release-packages.ts).

**Out of scope:** major (breaking) rounds, nightlies, fork `--scope` publishes (see `node scripts/release-npm.ts --help`).

## Workflow gates (mandatory)

Stop completely after each checkpoint — do not start the next phase in the same turn, even if the user said “let’s go” at the outset. Never commit, push, merge, or publish unless explicitly asked ([git.mdc](../../rules/git.mdc)).

| Phase | Agent does | Then **STOP** until human |
| --- | --- | --- |
| **1 — Scope, readiness & weighting map** | Mine commits + `## Unreleased` + open PRs, check CI/audit/security/semver, and propose a ~20-line **Weighting Map** | Human steers weights/caveats + **GO** for phase 2 |
| **2 — Prepare release PR** | Draft root `CHANGELOG.md` (round hub) + all active `packages/*/CHANGELOG.md` (promoting/clearing `## Unreleased`), `--bump-version`, update README hardfork status if needed, run `release-verify.ts --pre` | Human reviews, merges release PR to **`master`**, then **GO** for phase 3 |
| **3 — Publish & verify** | Hand off npm + GitHub publish commands (human runs from `master`); after human confirms, run `release-verify.ts --post` | Explicit **GO** for phase 4 (or stop here) |
| **4 — Announce (optional)** | Draft paste-ready Twitter/X + Discord kit centered on `v<version>` | Done (human posts) |

*(If the human prefers reviewing CHANGELOG prose before bumping versions, pause after CHANGELOG edits and run `--bump-version` + `--pre` on the next turn.)*

---

## Phase 1 — Scope, readiness, and Weighting Map

Require only a **short steer** from the human (2–5 lines — do not ask them to recall every commit):

- **Target version & bump type** (e.g. `10.2.0`, minor or patch)
- **Rough emphasis / headline vibe**
- **Round-specific exceptions** (held packages, blockers, known caveats)

Inspect concisely:

1. Commits/PRs since the last release tag (e.g. `@ethereumjs/vm@10.1.3`) and every existing `## Unreleased` section in `packages/*/CHANGELOG.md`.
2. Open PRs that look relevant to the stated emphasis.
3. Latest CI health, `npm audit --omit=dev`, and any version drift across `ACTIVE_PACKAGES`.
4. **Security & semver glance** ([security.mdc](../../rules/security.mdc)): flag S0/S1 changes (`tx`, `wallet`, `util`, `evm`, `vm`), any breaking or compatibility-sensitive changes, and first-time or re-activated publishes.
5. At most **three** “occasion to also…” suggestions — do not expand scope unless picked.

**Output:** concise readiness verdict (`green | yellow | red`), CI/security/semver flags, and a **~20-line proposed Weighting Map** so the human can steer in 2 lines before drafting:

- **Headline pillars** (ordered by weight, with owning packages & archetype)
- **Mid-size callouts** (notable changes that shouldn't be buried or forgotten)
- **Breaking / Security / Caveat flags**
- **Quiet packages** (maintenance-only)

Then **STOP** until the human confirms/adjusts the Weighting Map and gives GO for phase 2.

---

## Phase 2 — Prepare release PR

Read [changelog.md](./changelog.md) before editing CHANGELOGs.

1. Confirm target `<version>` and release date (default: today).
2. Draft the **round-level hub** in root `CHANGELOG.md` (`## <version> - YYYY-MM-DD`) following the approved Weighting Map.
3. Update every `ACTIVE_PACKAGES` `packages/<pkg>/CHANGELOG.md` (1-line link to the `v<version>` round hub, package-owned highlights only, promote & clear `## Unreleased`, cross-check against git log since last tag; apply include/omit rules from [releases.mdc](../../rules/releases.mdc)).
4. Refresh `README.md` § Hardfork status (and `packages/vm/README.md` if fork snapshot changed).
5. Bump versions + internal refs + `package-lock.json` (**bump only** — never combine with `--publish`):

```sh
node scripts/release-npm.ts --bump-version=<version>
```

6. Run deterministic pre-publish verification (manifest, versions, internal refs, lockfile, root + package CHANGELOGs, cleared `## Unreleased`, `tsc`, `build`, `dist-smoke`, public API snapshots, `examples:check`, `vm` classic + binary API tests):

```sh
node scripts/release-verify.ts --pre=<version>
```

Summarize changed files, headline themes, omitted internal PRs, and verification results — then **STOP**. The human reviews and lands the release PR on **`master`**, then gives GO for phase 3.

---

## Phase 3 — Publish and verify

Phase 3 runs from **`master`** after the release PR is merged, **npm first**, then GitHub.

Check with the human: `gh auth status` (or `GITHUB_TOKEN`) ready?

Give these commands (do **not** run them unless explicitly asked):

```sh
node scripts/release-npm.ts --publish=latest
node scripts/release-github.ts --version=<version>
```

(`release-github.ts` creates all per-package releases with `--latest=false` and the round hub `v<version>` from root `CHANGELOG.md` with `--latest=true`.)

**Two auth rules (do not get these wrong):**
- **Do not tell the human to run `npm login` beforehand.** `release-npm.ts` refuses to run `prepublishOnly` while logged in — it runs checks token-free, prompts interactive `npm login`, publishes with `--ignore-scripts`, and runs `npm logout` automatically.
- **Do not suggest `--otp=` by default.** Maintainers use interactive browser 2FA via `npm login` (accepting “skip follow-up checks” if offered). For resume flags or CI/token edge cases, point to `node scripts/release-npm.ts --help` and `node scripts/release-github.ts --help`.

**STOP** until the human confirms both npm and GitHub publishes succeeded.

Once confirmed, run post-publish verification (checks every active package on npm, every per-package GitHub release, the `v<version>` round hub marked Latest, and a fresh temp-dir `npm install @ethereumjs/vm@<version> --prefer-online` ESM + CJS smoke):

```sh
node scripts/release-verify.ts --post=<version>
```

Report any mismatches without attempting to mutate the registry, then **STOP** until GO for phase 4.

---

## Phase 4 — Announce (optional)

Read [announce.md](./announce.md) before drafting.

Confirm Twitter/X handle and Discord channel if unclear, then deliver a paste-ready kit centered on the `v<version>` release hub (Twitter/X, Discord, optional snippet PNGs via `npm run snippet:png`). Human posts manually.

---

If this procedure diverges from practice, update [DEVELOPER.md](../../../DEVELOPER.md) § Releases and the scripts first, then this skill.
