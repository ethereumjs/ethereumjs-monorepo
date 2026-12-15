# First-round consensus report (`tests@v21.0.3` / `tests-bogota-devnet@v2.0.0`)

Run after `npm run fixtures:fetch -- tests` and a full `--list` pass. Update this file when bumping `fixtures.json` or `fixtures.bogota.json`.

## Manifest

| Source | Tag | Role |
| --- | --- | --- |
| `tests` | `tests@v21.0.3` | PR gate (`test: consensus`): one CI job per recent fork; nightly one job per EST fork; full index 357,032 cases / 28 runnable forks |
| `bogota-devnet` | `tests-bogota-devnet@v2.0.0` | `fixtures.bogota.json`; label `test: bogota`; `Bogota` (57,478 cases) + `AmsterdamToBogotaAtTime15k` (164 cases) |
| `legacy` | `legacy-tests:fetch -- blockchain` | Frozen `BlockchainTests` only |

Pinned `tests@v21.0.3` tarball: ~945 MB compressed (`944,748,649` bytes); sha256 in `fixtures.json`. Extract includes `state_tests`, `blockchain_tests`, and `.meta/index.json` only.

## What's new upstream (`tests@v21.0.1` → `tests@v21.0.3`)

No consensus spec changes for Frontier through Amsterdam. Notable test and matrix updates across `v21.0.2` and `v21.0.3`:

| Area | Change |
| --- | --- |
| MPT structure (`tests/mpt/`) | 116 structural cases in `v21.0.2` + 20 bulk/edge cases in `v21.0.3` on Osaka and Amsterdam |
| Amsterdam BAL (EIP-7928 / EIP-8282) | 2,334 invalid-tx blocks updated with complete BALs; 48 forged-BAL cases at/past item cap; EIP-8282 transition BAL fix on `BPO2ToAmsterdamAtTime15k` |
| BPO test forks | Retired `BPO2ToBPO3AtTime15k` and `BPO3ToBPO4AtTime15k`; added `BPO1`, `BPO2`, `AmsterdamBPOIncrease`, `AmsterdamBPODecrease`, `AmsterdamToBPOIncreaseAtTime15k`, `AmsterdamToBPODecreaseAtTime15k` |
| Coverage & expectation fixes | Additional EIP-8037, EIP-2780, EIP-7623, EIP-7702, EIP-7685, EIP-155, EIP-198, EIP-2718, and EIP-2537 cases; `test_call_chain.py` replacing duplicate ported call-chain files |

`tests-bogota-devnet@v2.0.0` targets `bogota-devnet-2` (updated EIP-8141, EIP-8250, EIP-7906; newly tested EIP-8298, EIP-8151, EIP-4758, EIP-8253).

## First-round results (`tests@v21.0.3`)

### Recent forks (PR gate) & BPO forks

| Fork | Selected | Passed | Failed | Notes |
| --- | --- | --- | --- | --- |
| `Prague` | 30,451 | 30,451 | 0 | Green (state + blockchain) |
| `Osaka` | 32,119 | 32,119 | 0 | Green (state + blockchain) |
| `BPO1` | 190 | 190 | 0 | Newly added in `v21.0.2`, green out of the box |
| `BPO2` | 190 | 190 | 0 | Newly added in `v21.0.2`, green out of the box |
| `BPO2ToAmsterdamAtTime15k` | 193 | 193 | 0 | Green (includes EIP-8282 transition BAL update) |

### Amsterdam

| Fork | Selected | Passed | Failed | Notes |
| --- | --- | --- | --- | --- |
| `Amsterdam` | 43,308 | 43,308 | 0 | Green (16,907 state + 26,401 blockchain, 5,911 files) |

### What we need (follow-up items, no code changes in this wiring bump)

| Item | Scope | Status |
| --- | --- | --- |
| Synthetic post-Amsterdam BPO forks | `AmsterdamBPOIncrease` (190), `AmsterdamBPODecrease` (190), `AmsterdamToBPOIncreaseAtTime15k` (26), `AmsterdamToBPODecreaseAtTime15k` (24) | Marked `unsupported` in `skips.ts` (replacing retired `BPO2ToBPO3AtTime15k` / `BPO3ToBPO4AtTime15k`); `forkCommon.ts` does not map synthetic BPO fork names yet |
| `bogota-devnet-2` EIPs | `Bogota` (57,478) + `AmsterdamToBogotaAtTime15k` (164) in `fixtures.bogota.json` | Manifest bumped only; no Bogota implementation changes in this round |

## How to regenerate counts

```bash
cd packages/vm
npm run test:consensus -- --list --source tests --forks all > /tmp/est-all-list.txt
npm run test:consensus -- --list --source tests --forks recent > /tmp/est-pr-list.txt
npm run test:consensus -- --list --source legacy --legacy-fork Prague --format blockchain
```

## Legacy blockchain

Required for `bc*` suites not ported to EST. Nightly + `test: all hardforks` label.
