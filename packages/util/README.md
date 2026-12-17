# @ethereumjs/util `v10`

[![NPM Package][util-npm-badge]][util-npm-link]
[![GitHub Issues][util-issues-badge]][util-issues-link]
[![Actions Status][util-actions-badge]][util-actions-link]
[![Code Coverage][util-coverage-badge]][util-coverage-link]
[![Discord][discord-badge]][discord-link]

Shared low-level Ethereum primitives for the entire monorepo — zero-hex byte and 256-bit word helpers, accounts (`Account` and 104-byte `BinaryAccount`), addresses, secp256k1 signatures, EIP-7702 authorizations, EIP-7928 BALs, EIP-4844/7594 blob helpers, CL requests, withdrawals, and `MapDB`.

- **Single root import** — everything is tree-shakeable from `@ethereumjs/util` (no deep imports needed)
- **Fast binary primitives** — zero-hex `bytesToBigInt` / `bigIntToBytes`, 32-byte EVM word I/O, bit/byte widths, and compact 104-byte `BinaryAccount` records
- **Current protocol types** — EIP-7928 Block Level Access Lists, EIP-7702 authorizations, EIP-7685 CL requests, EIP-4895 withdrawals, and EIP-4844/7594 blobs
- **Pure JS & browser-ready** — audited `@noble/*` crypto defaults, dual ESM/CJS builds, zero WASM

Runnable examples live in [`examples/`](./examples/).

## Installation

```shell
npm install @ethereumjs/util
```

## Quick start

```ts
// ./examples/bytesConversions.ts

import {
  BIGINT_2EXP96,
  KECCAK256_NULL_S,
  bigIntBitLength,
  bigIntByteLength,
  bytesToBigInt,
  bytesToHex,
  hexToBytes,
  readBigIntFromBytes32,
  writeBigIntToBytes32,
} from '@ethereumjs/util'

const bytesValue = new Uint8Array([97])
console.log(`bytesToBigInt: ${bytesToBigInt(bytesValue)}`)
console.log(`bytesToHex: ${bytesToHex(bytesValue)}`)
console.log(`hexToBytes length: ${hexToBytes('0x61').length}`)

// Zero-hex 32-byte word I/O and bit/byte length helpers
const word = new Uint8Array(32)
writeBigIntToBytes32(BIGINT_2EXP96, word)
console.log(`readBigIntFromBytes32: ${readBigIntFromBytes32(word)}`)
console.log(
  `BIGINT_2EXP96 length: ${bigIntBitLength(BIGINT_2EXP96)} bits (${bigIntByteLength(BIGINT_2EXP96)} bytes)`,
)

console.log(`KECCAK256 null hash: ${KECCAK256_NULL_S}`)
```

## Task map

| If you need… | Source | Key exports | Example |
| --- | --- | --- | --- |
| Hex ↔ bytes ↔ bigint, 32-byte words | [`bytes.ts`](./src/bytes.ts) | `bytesToBigInt`, `bigIntToBytes`, `readBigIntFromBytes32`, `bigIntBitLength` | [`bytesConversions.ts`](./examples/bytesConversions.ts) |
| Wei / gwei / ether | [`units.ts`](./src/units.ts) | `Units.ether()`, `Units.gwei()` | [`units.ts`](./examples/units.ts) |
| MPT & partial accounts | [`account.ts`](./src/account.ts) | `createAccount`, `createPartialAccount`, `Account` | [`account.ts`](./examples/account.ts) · [`accountPartial.ts`](./examples/accountPartial.ts) |
| Fixed 104-byte binary accounts | [`binaryAccount.ts`](./src/binaryAccount.ts) | `createBinaryAccount`, `getBinaryAccountBalance`, `accountToBinaryAccount` | [`binaryAccount.ts`](./examples/binaryAccount.ts) |
| Ethereum addresses | [`address.ts`](./src/address.ts) | `Address`, `createAddressFromPrivateKey`, `createContractAddress`, `isValidChecksumAddress` | [`address.ts`](./examples/address.ts) |
| secp256k1 signatures & recovery | [`signature.ts`](./src/signature.ts) | `ecsign`, `ecrecover`, `isValidSignature` | [`ecrecover.ts`](./examples/ecrecover.ts) |
| EIP-7702 authorizations | [`authorization.ts`](./src/authorization.ts) | `eoaCode7702SignAuthorization`, `eoaCode7702RecoverAuthority` | [`eoaCode7702Authorization.ts`](./examples/eoaCode7702Authorization.ts) |
| EIP-7928 Block Access Lists (BAL) | [`bal/`](./src/bal/) | `createBlockLevelAccessListFromJSON`, `validateBlockAccessListStructure`, `bal.get()` | [`blockAccessList.ts`](./examples/blockAccessList.ts) |
| EIP-7685 CL requests | [`request.ts`](./src/request.ts) | `CLRequest`, `createCLRequest`, `CLRequestType` (incl. EIP-8282 builder types) | [`clRequest.ts`](./examples/clRequest.ts) |
| EIP-4895 withdrawals | [`withdrawal.ts`](./src/withdrawal.ts) | `createWithdrawal`, `Withdrawal` | [`withdrawal.ts`](./examples/withdrawal.ts) |
| EIP-4844 / EIP-7594 blobs & cells | [`blobs.ts`](./src/blobs.ts) | `getBlobs`, `blobsToProofs`, `blobsToCellProofs`, `computeVersionedHash` | [`blobs.ts`](./examples/blobs.ts) |
| In-memory `DB` backend | [`mapDB.ts`](./src/mapDB.ts) | `MapDB`, `DB` interface ([`db.ts`](./src/db.ts)) | [`mapDB.ts`](./examples/mapDB.ts) |

## BinaryAccount (104-byte layout, experimental)

> **Experimental:** `BinaryAccount` tracks `FlatStateManager` (`@ethereumjs/statemanager`). Its layout and API may evolve across releases; evaluate before production use.

Encodes an account into a fixed 104-byte `Uint8Array` (`BINARY_ACCOUNT_SIZE`: 8B nonce, 32B balance, 32B storage root, 32B code hash) with zero-allocation field getters/setters and `Account` / RLP converters:

```ts
// ./examples/binaryAccount.ts

import {
  BINARY_ACCOUNT_SIZE,
  accountToBinaryAccount,
  binaryAccountToAccount,
  createBinaryAccount,
  getBinaryAccountBalance,
  getBinaryAccountNonce,
  setBinaryAccountBalance,
} from '@ethereumjs/util'

// Fixed 104-byte record: 8B nonce | 32B balance | 32B storageRoot | 32B codeHash
const binary = createBinaryAccount({ nonce: 3n, balance: 1_000n })
console.log(`Record size: ${binary.length} bytes (BINARY_ACCOUNT_SIZE=${BINARY_ACCOUNT_SIZE})`)

// Mutate and read fields directly without allocating an Account object
setBinaryAccountBalance(binary, 2_500n)
console.log(
  `Direct read: nonce=${getBinaryAccountNonce(binary)} balance=${getBinaryAccountBalance(binary)}`,
)

// Round-trip to and from a high-level Account
const account = binaryAccountToAccount(binary)
const encoded = accountToBinaryAccount(account)
console.log(`Round-trip balance: ${getBinaryAccountBalance(encoded)}`)
```

## Protocol helpers at a glance

- **EIP-7928 BAL (`src/bal/`):** parse, validate, hash, and inspect Block Level Access Lists offline (`createBlockLevelAccessListFromJSON()`, `validateBlockAccessListStructure()`, `validateBlockAccessListHashFromJSON()`, `bal.get(address)`). Block execution and BAL accumulation live in [`@ethereumjs/vm`](../vm/README.md#eip-7928-block-level-access-lists-amsterdam).
- **EIP-7702 Authorizations (`src/authorization.ts`):** sign, recover authority, and convert JSON ↔ bytes for Prague+ EOA delegations.
- **EIP-4844 / EIP-7594 Blobs (`src/blobs.ts`):** KZG commitment, blob proof, versioned hash, and PeerDAS cell proof utilities — pass any `KZG`-compatible backend ([`src/kzg.ts`](./src/kzg.ts); setup in [`@ethereumjs/tx`](../tx/README.md#kzg-setup)).
- **Signatures (`src/signature.ts`):** thin Ethereum-flavored wrappers over `@noble/secp256k1` (`ecsign`, `ecrecover`). Prefer `@noble/*` directly when you need general-purpose cryptography.

## Gotchas & legacy notes

- **Genesis helpers moved:** Geth genesis parsing (`parseGethGenesisState`, `createCommonFromGethGenesis`) lives in [`@ethereumjs/common`](../common/README.md), not here.
- **Legacy `ethjs-util` exports:** [`src/internal.ts`](./src/internal.ts) retains compatibility helpers (`stripHexPrefix`, `isHexString`, `padToEven`, `fromUtf8`, `toUtf8`, `fromAscii`, `toAscii`, `getBinarySize`, `arrayContainsArray`, `getKeys`). Prefer [`bytes.ts`](./src/bytes.ts) and [`address.ts`](./src/address.ts) in new code.
- **Persistent storage:** `MapDB` is in-memory only; for LevelDB persistence, see [`@ethereumjs/mpt` LevelDB recipe](../mpt/recipes/level.ts).

## API & browser

- Generated TypeDoc: [Documentation](./docs/README.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MPL-2.0](<https://tldrlegal.com/license/mozilla-public-license-2.0-(mpl-2)>)

[util-npm-badge]: https://img.shields.io/npm/v/@ethereumjs/util.svg
[util-npm-link]: https://www.npmjs.com/package/@ethereumjs/util
[util-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20util?label=issues
[util-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+util"
[util-actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[util-actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[util-coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=util
[util-coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/util
[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
