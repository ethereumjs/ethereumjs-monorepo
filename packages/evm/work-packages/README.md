# Binary EVM Work Packages (`packages/evm/work-packages/`)

The Binary EVM fast-path option (`createEVM({ binary: true })`) is structured into **6 sequential, benchmark- and consensus-gated Work Packages (`WP-01` to `WP-06`)**.

Every Work Package delivers a **self-contained, verifiable increment** with explicit Go/No-Go gates (unit tests, differential tests vs classic EVM, EST consensus checks, and wall-clock benchmarks) while leaving the classic `Interpreter` untouched as the default production path.

---

## Execution Order & Dependency Graph

```text
  ┌──────────────────────────────────────────────────────────┐
  │ WP-01: Benchmark Harness, @ethereumjs/util Binary        │
  │        Primitives & Stack Limb Bake-Off (Node 22 V8)     │
  └────────────────────────────┬─────────────────────────────┘
                               │ (locks D-007 stack layout)
                               ▼
  ┌──────────────────────────────────────────────────────────┐
  │ WP-02: Binary EVM Core Data Structures                   │
  │        (BinaryStack, BinaryMemory, BytecodeAnalysis,     │
  │         ForkConfig, BinaryJournal, BinaryTransient)      │
  └────────────────────────────┬─────────────────────────────┘
                               │
                               ▼
  ┌──────────────────────────────────────────────────────────┐
  │ WP-03: BinaryInterpreter Core Loop (Frontier → Osaka)    │
  │        & Opt-In createEVM({ binary: true }) Wiring       │
  │        [Gate: evm API suite 100% + >=10-20x compute]     │
  └────────────────────────────┬─────────────────────────────┘
                               │
                               ▼
  ┌──────────────────────────────────────────────────────────┐
  │ WP-04: StateManager Binary Fast Path & Sync Warm-Hit     │
  │        Overlay (common, FlatStateManager, SimpleSM)      │
  │        [Gate: statemanager+evm tests + 6-15x contract]   │
  └────────────────────────────┬─────────────────────────────┘
                               │
                               ▼
  ┌──────────────────────────────────────────────────────────┐
  │ WP-05: Amsterdam / Hegota Parity (7708/7928/8024/8037/   │
  │        8038) & Full @ethereumjs/vm + EST Consensus Gate  │
  │        [Gate: 0 differential mismatches vs classic EVM]  │
  └────────────────────────────┬─────────────────────────────┘
                               │
                               ▼
  ┌──────────────────────────────────────────────────────────┐
  │ WP-06: Optional WASM Crypto Pairing, CI Benchmarks,      │
  │        Browser Bundle Audit & Docs (ethy deferred)       │
  └──────────────────────────────────────────────────────────┘
```

---

## Multi-Agent Workflow (Coordinator → Planner → Implementer)

We execute these Work Packages with the same three-agent operating model proven on `@ethereumjs/ethy`:

| Role | Typical Model | Responsibilities |
| --- | --- | --- |
| **1. Coordinator** | Gemini 4 Neon | Owns architecture, WP scoping (`§1`), ADR coherence, review after each WP, and promoting the next `SCOPED` WP to `READY_FOR_PLANNING`. |
| **2. Planner** | Grok 4.7 | Picks up one `READY_FOR_PLANNING` Work Package, inspects exact code lines across touched packages, resolves edge cases, writes `## 2. Concrete Implementation Plan (Planner)` with exact file paths, types, and test cases, and sets status to `PLANNED` in [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md). |
| **3. Implementer** | Composer 2.5 | Implements every planned item in `§2`, runs all quality gates (`tsc`, `lint:diff`, `spellcheck`, tests, benchmarks), documents refinements in `## 3. Implementation Notes & Deviations`, and updates [`../BINARY-EVM-PROGRESS.md`](../BINARY-EVM-PROGRESS.md) (`DONE`). |

### Mandatory Guardrails

1. **Classic EVM stays untouched and default:** Never regress or alter classic `Interpreter`, `Stack`, `Memory`, `opcodes/functions.ts`, or `opcodes/gas.ts` unless explicitly required by a WP's scope.
2. **Browser-safe, pure JS/TS libraries (`code-conventions.mdc`, `security.mdc` S3):** Never import Node built-ins (`node:*`) or WASM crypto packages inside `packages/*/src/`. Opt-in WASM belongs only in tests, local benchmarks, or end-user applications (`@ethereumjs/ethy`).
3. **No new runtime dependencies (`dependencies.mdc`):** Zero new entries in `dependencies` across all workspace packages.
4. **No weakened consensus tests (`security.mdc` S1):** Never skip, relax, or edit EST fixtures or expected hashes. Every differential mismatch between classic and binary EVM is a bug in the binary path and must be fixed.
5. **Offset-aware binary layouts (`binary-and-scale.mdc`):** All new binary helpers in `@ethereumjs/util` and `@ethereumjs/statemanager` accept `(buf: Uint8Array, offset = 0)` and avoid re-inflating class instances on hot internal seams.
6. **Remote git discipline (`git.mdc`):** Never push, open/merge PRs, or switch branches without explicit human permission in the current turn.
7. **Implementer (Composer) subagent rule:** Do not spawn subagents (`Task` tool) during implementation; use direct parallel tool calls in the active chat.

### Mandatory Turn-End Handoff Banner

Every Planner or Implementer final reply **must** start on line 1 with one of these exact headers:

- Planner finished:
  ```markdown
  ### WP-XX Status: COMPLETE (PLANNED)
  - **Plan coverage:** All §1 requirements planned (Items A–N) · 0 open blockers
  - **Gates:** `spellcheck` PASS · `BINARY-EVM-PROGRESS.md` set to `PLANNED`
  - **Next step:** Ready to hand off to Implementer (Composer)
  ```
- Implementer finished:
  ```markdown
  ### WP-XX Status: COMPLETE (READY FOR REVIEW)
  - **Checklist:** X/X planned items done · 0 skipped/deferred
  - **Gates:** `tsc` PASS · `lint:diff` PASS · `test` PASS · `spellcheck` PASS
  - **Next step:** Ready to hand off to Coordinator for review
  ```
- Partial / blocked / failing gate:
  ```markdown
  ### WP-XX Status: INCOMPLETE — DO NOT HAND OFF YET
  - **Done so far:** Items A–C (X/Y)
  - **Remaining / Failing:** Items D–F · `<failing gate or test>`
  - **Next step:** Reply "continue" to finish the remaining items
  ```
