# Agent notes

Short entrypoint for coding agents in this monorepo. Human documentation lives in the files below; do not duplicate long procedures here.

## Docs

- [README.md](README.md) — monorepo landing page (entry points, package map, quick start)
- [DEVELOPER.md](DEVELOPER.md) — human map: setup, conventions, tooling index, releases policy, rule catalog
- [ARCHITECTURE.md](ARCHITECTURE.md) — how packages fit together
- [packages/vm/DEVELOPER.md](packages/vm/DEVELOPER.md) — VM / execution-spec tests
- [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md)

## Cursor

Always-on rules: [`.cursor/rules/`](.cursor/rules/) — `architecture`, `ci`, `typecheck`, `spellcheck`, `security`, `git`, `dependencies`.

Topic rules (load when relevant): [`code-conventions.mdc`](.cursor/rules/code-conventions.mdc), [`api-docs.mdc`](.cursor/rules/api-docs.mdc), [`readme.mdc`](.cursor/rules/readme.mdc), [`examples.mdc`](.cursor/rules/examples.mdc), [`api-tests.mdc`](.cursor/rules/api-tests.mdc), [`releases.mdc`](.cursor/rules/releases.mdc), [`benchmarks.mdc`](.cursor/rules/benchmarks.mdc).

Skills: [`.cursor/skills/`](.cursor/skills/) — use `release-round` for coordinated npm/GitHub releases; `update-est-fixtures` when bumping execution-spec test fixtures; `integrate-eip` when adding or graduating EIPs on `master` / `new-eips`; `external-pr` when reviewing or continuing an incoming pull request.

## Habits

- **Hardfork status:** keep the [README hardfork table](./README.md#hardfork-status) current when fork progress changes; details stay in package READMEs (Amsterdam → [vm README](./packages/vm/README.md#amsterdam-hardfork)).
- Conventions: [DEVELOPER.md](DEVELOPER.md) § Conventions + [`code-conventions.mdc`](.cursor/rules/code-conventions.mdc).
- Releases: [`release-round` skill](.cursor/skills/release-round/SKILL.md) (gated procedure); invariants in [`.cursor/rules/releases.mdc`](.cursor/rules/releases.mdc) — never publish without explicit human ask.
- **Git:** no commit, push, PR, or merge unless the human explicitly asks ([`git.mdc`](.cursor/rules/git.mdc)). **Commit-only ≠ push** — if they say “commit” (or “commit if ready”), stop after the local commit; do not push unless they also ask to push or ship. **Open PR or an earlier push in the chat ≠ push again** — each push needs an explicit ask in the current message.
- Rename or move files with `git mv` ([`git.mdc`](.cursor/rules/git.mdc)). When asked to open or update a PR, apply `package:`, `PR state:`, and `type:` labels per that rule (exact GitHub names).
- After edits: `npm run tsc` in touched packages, `npm run lint:diff` (ESLint on changed files, seconds), and spellcheck on changed files ([`typecheck.mdc`](.cursor/rules/typecheck.mdc), [`spellcheck.mdc`](.cursor/rules/spellcheck.mdc), [DEVELOPER.md § Lint](DEVELOPER.md#notes)). Never add entries to `eslint-suppressions.json`; prune it with `npm run lint:prune` after fixing violations listed there.
- Keep a change set to one kind of work (docs/policy, tests, or product code) unless the user explicitly asks to mix them.
- **VM consensus (EST):** do not start a ~1 GB download unless the human asked for a full consensus run or fixture bump. Default loop: `packages/vm` → `npm run test:API` and/or `npm run test:consensus:smoke`. Targeted EST: `fixtures:fetch -- tests --fork <Fork>` matches one CI job; use `--fixture-root` or full `fixtures:fetch -- tests` for local `test:consensus:pr`. Recent CI forks run only with **`test: consensus`** on the PR; without it those jobs are skipped and the PR stays mergeable ([git.mdc](.cursor/rules/git.mdc)). **EST CI red:** check name is the fork; `consensus:fetch-ci-failures` then `test:consensus -- --fork <Fork> --rerun-failed .ci/consensus-failures.json --skip-fetch` (vm DEVELOPER.md). The bogota-devnet pin lives in `fixtures.bogota.json`, not `fixtures.json`.
