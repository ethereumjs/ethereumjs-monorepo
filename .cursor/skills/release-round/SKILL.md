---
name: release-round
description: Runs a coordinated EthereumJS npm release round in four human-gated checkpoints — scope and readiness, release PR prep (CHANGELOG + bump + pre-verify), publish and post-verify, and optional announcements. Use when the user asks to prepare or ship a release, bump all @ethereumjs packages, write release notes, or publish to npm and GitHub.
---

# Release round

Versioning policy: [DEVELOPER.md](../../../DEVELOPER.md) § Releases. Invariants: [releases.mdc](../../rules/releases.mdc). Package manifest: [`scripts/release-packages.ts`](../../../scripts/release-packages.ts).

**Out of scope:** major (breaking) rounds, nightlies, fork `--scope` publishes (see `node scripts/release-npm.ts --help`).

## Workflow gates (mandatory)

Stop completely after each checkpoint — do not start the next phase in the same turn, even if the user said “let’s go” at the outset. Never commit, push, merge, or publish unless explicitly asked ([git.mdc](../../rules/git.mdc)).

| Phase | Agent does | Then **STOP** until human |
| --- | --- | --- |
| **1 — Scope & readiness** | Inspect commits since last tag, open PRs, `## Unreleased`, CI/audit, S0/S1 security & semver compatibility | Explicit **GO** for phase 2 |
| **2 — Prepare release PR** | Draft all active `CHANGELOG.md` files (promoting/clearing `## Unreleased`), `--bump-version`, update README hardfork status if needed, run `release-verify.ts --pre` | Human reviews, merges release PR to **`master`**, then **GO** for phase 3 |
| **3 — Publish & verify** | Hand off npm + GitHub publish commands (human runs from `master`); after human confirms, run `release-verify.ts --post` | Explicit **GO** for phase 4 (or stop here) |
| **4 — Announce (optional)** | Draft paste-ready Twitter/X + Discord kit | Done (human posts) |

*(If the human prefers reviewing CHANGELOG prose before bumping versions, pause after CHANGELOG edits and run `--bump-version` + `--pre` on the next turn.)*

---

## Phase 1 — Scope and readiness

Require from the human before assessing (ask if missing):

- **Target version & bump type** (e.g. `10.2.0`, minor or patch)
- **Emphasis / headline story** in a few sentences
- **Round-specific exceptions** (held packages, blockers, compatibility notes)

Inspect concisely:

1. Commits/PRs on `master` (or the release branch) since the last release tag (e.g. `@ethereumjs/vm@10.1.3`), plus existing `## Unreleased` sections in `packages/*/CHANGELOG.md`.
2. Open PRs that look relevant to the stated emphasis.
3. Latest CI health, `npm audit --omit=dev`, and any version drift across `ACTIVE_PACKAGES`.
4. **Security & semver glance** ([security.mdc](../../rules/security.mdc)): flag S0/S1 changes (`tx`, `wallet`, `util`, `evm`, `vm`) and any accidental breaking changes or first-time/re-activated package publishes.
5. At most **three** “occasion to also…” suggestions — do not expand scope unless picked.

Report readiness (`green | yellow | red`), goal fit, in-tree highlights, gaps/risks, security/semver flags, and verdict — then **STOP**.

---

## Phase 2 — Prepare release PR

Read [changelog.md](./changelog.md) before editing CHANGELOGs.

1. Confirm target `<version>` and release date (default: today).
2. Update every `ACTIVE_PACKAGES` `CHANGELOG.md` (promote & clear `## Unreleased`, cross-check against git log since last tag; apply include/omit rules from [releases.mdc](../../rules/releases.mdc)).
3. Refresh `README.md` § Hardfork status (and `packages/vm/README.md` if fork snapshot changed).
4. Bump versions + internal refs + `package-lock.json` (**bump only** — never combine with `--publish`):

```sh
node scripts/release-npm.ts --bump-version=<version>
```

5. Run deterministic pre-publish verification (metadata, internal refs, lockfile, CHANGELOG parsing, cleared `## Unreleased`, `tsc`, `build`, `dist-smoke`, public API snapshots, `examples:check`, `vm` classic + binary API tests):

```sh
node scripts/release-verify.ts --pre=<version>
```

Summarize changed files, headline themes per owning package, omitted internal PRs, and verification results — then **STOP**. The human reviews and lands the release PR on **`master`**, then gives GO for phase 3.

---

## Phase 3 — Publish and verify

Phase 3 runs from **`master`** after the release PR is merged, **npm first**, then GitHub.

Check with the human: `gh auth status` (or `GITHUB_TOKEN`) ready?

Give these commands (do **not** run them unless explicitly asked):

```sh
node scripts/release-npm.ts --publish=latest
node scripts/release-github.ts --version=<version>
```

**Two auth rules (do not get these wrong):**
- **Do not tell the human to run `npm login` beforehand.** `release-npm.ts` refuses to run `prepublishOnly` while logged in — it runs checks token-free, prompts interactive `npm login`, publishes with `--ignore-scripts`, and runs `npm logout` automatically.
- **Do not suggest `--otp=` by default.** Maintainers use interactive browser 2FA via `npm login` (accepting “skip follow-up checks” if offered). For resume flags or CI/token edge cases, point to `node scripts/release-npm.ts --help` and `node scripts/release-github.ts --help`.

**STOP** until the human confirms both npm and GitHub publishes succeeded.

Once confirmed, run post-publish verification (checks every active package on npm, every GitHub release body, and a fresh temp-dir `npm install @ethereumjs/vm@<version> --prefer-online` ESM + CJS smoke):

```sh
node scripts/release-verify.ts --post=<version>
```

Report any mismatches without attempting to mutate the registry, then **STOP** until GO for phase 4.

---

## Phase 4 — Announce (optional)

Read [announce.md](./announce.md) before drafting.

Confirm Twitter/X handle and Discord channel if unclear, then deliver a paste-ready kit (Twitter/X, Discord, optional snippet PNGs via `npm run snippet:png`). Human posts manually.

---

If this procedure diverges from practice, update [DEVELOPER.md](../../../DEVELOPER.md) § Releases and the scripts first, then this skill.
