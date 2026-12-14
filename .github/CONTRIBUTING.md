# Contributing

Great that you want to contribute to the EthereumJS ecosystem. EthereumJS is community-maintained; everyone is welcome (see our [Code of Conduct](../CODE_OF_CONDUCT.md)).

**Start here:**

- [DEVELOPER.md](../DEVELOPER.md) — clone, everyday commands, conventions, tooling, CI overview
- [ARCHITECTURE.md](../ARCHITECTURE.md) — how packages fit together
- [CONTRIBUTING workflow](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/DEVELOPER.md#get-running) — open a PR against `master` unless backporting

## Licensing & `@ethereumjs/ethy` CLA

- **Core `@ethereumjs/*` libraries** (`util`, `rlp`, `common`, `mpt`, `statemanager`, `evm`, `vm`, `block`, `tx`, `devp2p`, `beacon-light`, etc.) are licensed under `MPL-2.0` / `MIT` and do **not** require a CLA.
- **`packages/ethy/` (`@ethereumjs/ethy`)** is dual-licensed (`AGPL-3.0-only` + commercial). Pull requests that modify files under `packages/ethy/` require signing the path-scoped [`packages/ethy/CLA.md`](../packages/ethy/CLA.md) by posting a one-line comment on the PR (`I have read the Ethy CLA and I hereby sign the CLA`). The **Ethy CLA** status check passes automatically (without commenting) on PRs that do not touch `packages/ethy/`.

Happy coding!
