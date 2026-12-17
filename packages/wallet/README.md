# @ethereumjs/wallet `v10`

[![NPM Package][npm-badge]][npm-link]
[![GitHub Issues][wallet-issues-badge]][wallet-issues-link]
[![Actions Status][actions-badge]][actions-link]
[![Code Coverage][coverage-badge]][coverage-link]
[![Discord][discord-badge]][discord-link]

Lightweight Ethereum **key management**, **BIP-32/BIP-39 HD derivation**, **Web3 Secret Storage (V3) keystore encryption**, and legacy wallet import — pure TypeScript, browser-ready, built directly on audited `@noble/*` and `@scure/*` primitives.

> **Status: under re-activation review.** `@ethereumjs/wallet` has been restored to active maintenance and migrated to direct `@noble/*` / `@scure/*` primitives. Because this is a security-critical (S0) library whose underlying crypto integration was freshly rewritten, treat it as **under re-activation review** until the next minor release completes a dedicated security review. Use extra caution before relying on it for high-value production funds.

- **Key & address primitives** — generate random or vanity keys, import raw or extended keys (`xprv`/`xpub`), derive EIP-55 checksummed addresses
- **Go-Ethereum compatible V3 keystores** — encrypt and decrypt Web3 Secret Storage (`scrypt` or `pbkdf2`, `aes-128-ctr`) with constant-time MAC verification
- **BIP-32 / BIP-39 HD wallets** — derive standard Ethereum paths (`m/44'/60'/0'/0/n`) via the `hdkey` submodule
- **Minimal pure-JS supply chain** — direct `@noble/hashes`, `@noble/ciphers`, `@scure/base`, and `@scure/bip32` only; zero WASM, zero native addons

Runnable examples live in [`examples/`](./examples/). Transaction signing is delegated to [`@ethereumjs/tx`](../tx/README.md) via `wallet.getPrivateKey()`.

## Installation

```shell
npm install @ethereumjs/wallet
```

## Quick start

```ts
// ./examples/wallet.ts

import { Wallet } from '@ethereumjs/wallet'

const wallet = Wallet.generate()
console.log(wallet.getAddressString()) // should output an Ethereum address
```

## Private Key and Address

Import an existing private key (or use `Wallet.fromPublicKey()`, `Wallet.fromExtendedPrivateKey()`, `Wallet.fromExtendedPublicKey()`):

```ts
// ./examples/fromPrivateKey.ts

import { hexToBytes } from '@ethereumjs/util'
import { Wallet } from '@ethereumjs/wallet'

const wallet = Wallet.fromPrivateKey(
  hexToBytes('0xe331b6d69882b4cb4ea581d88e0b604039a3de5967688d3dcffdd2270c0fd109'),
)
console.log(`Address from private key: ${wallet.getAddressString()}`)
```

## Keystore (Web3 Secret Storage V3)

Encrypt to a V3 JSON keystore and decrypt back (`scrypt` by default, Go-Ethereum aligned `n = 262144`, `r = 8`, `p = 1`):

```ts
// ./examples/keystoreV3.ts

import { Wallet } from '@ethereumjs/wallet'

const main = async () => {
  const wallet = Wallet.generate()
  const password = 'test-password'

  const keystore = await wallet.toV3(password)
  const restored = await Wallet.fromV3(keystore, password)

  console.log(`Keystore version: ${keystore.version}`)
  console.log(`Address match: ${restored.getAddressString() === wallet.getAddressString()}`)
}

void main()
```

| Option | Default | Notes |
| --- | --- | --- |
| `kdf` | `'scrypt'` | `'scrypt'` or `'pbkdf2'` |
| `cipher` | `'aes-128-ctr'` | Symmetric cipher for ciphertext |
| `dklen` | `32` | Minimum `32` bytes (16-byte AES key + 16-byte MAC key) |
| `n`, `r`, `p` / `c` | `262144`, `8`, `1` / `262144` | Positive integer KDF work factors |
| `salt`, `iv`, `uuid` | Random bytes | Hex string or `Uint8Array` (input object is never mutated) |

String helpers: `toV3String()` / `Wallet.fromV3(jsonOrString, password, nonStrict?)`, plus `getV3Filename(timestamp?)`, `Wallet.fromV1()`, and `Wallet.fromEthSale()`.

## Sign with `@ethereumjs/tx`

```ts
// ./examples/signWithTx.ts

import { Common, Mainnet } from '@ethereumjs/common'
import { createLegacyTx } from '@ethereumjs/tx'
import { bytesToHex } from '@ethereumjs/util'
import { Wallet } from '@ethereumjs/wallet'

const main = async () => {
  const wallet = Wallet.generate()
  const common = new Common({ chain: Mainnet })

  const tx = createLegacyTx(
    {
      nonce: 0,
      gasPrice: 100n,
      gasLimit: 21_000n,
      to: '0x0000000000000000000000000000000000000000',
      value: 0n,
    },
    { common },
  )

  const signed = tx.sign(wallet.getPrivateKey())
  console.log(`Signer: ${wallet.getAddressString()}`)
  console.log(`Tx hash: ${bytesToHex(signed.hash())}`)
}

void main()
```

## HD Wallets (BIP-32 / BIP-39)

Derive hierarchical keys from a mnemonic, master seed, or extended key via `hdkey`:

```ts
// ./examples/hdKey.ts

import { hdkey } from '@ethereumjs/wallet'

const wallet = hdkey.EthereumHDKey.fromMnemonic(
  'clown galaxy face oxygen birth round modify fame correct stumble kind excess',
)
console.log(wallet.getWallet().getAddressString()) // Should print an Ethereum address
```

Derive standard Ethereum paths:

```ts
// ./examples/hdKeyDerivePath.ts

import { hdkey } from '@ethereumjs/wallet'

const root = hdkey.EthereumHDKey.fromMnemonic(
  'clown galaxy face oxygen birth round modify fame correct stumble kind excess',
)
const account0 = root.derivePath("m/44'/60'/0'/0/0").getWallet()
const account1 = root.derivePath("m/44'/60'/0'/0/1").getWallet()

console.log(`Account 0: ${account0.getAddressString()}`)
console.log(`Account 1: ${account1.getAddressString()}`)
```

Also: `fromMasterSeed()`, `fromExtendedKey()`, `deriveChild()`, `privateExtendedKey()`, `publicExtendedKey()`.

> **Note:** `EthereumHDKey.fromMnemonic()` validates BIP-39 word count (`12`, `15`, `18`, `21`, or `24` NFKD-normalized words) and derives the standard PBKDF2-HMAC-SHA512 seed, but does **not** check word list membership or the BIP-39 checksum. Validate user-entered phrases upstream if you need typo detection.

## Third-Party Import

Import legacy third-party formats (`fromEtherWallet`, `fromEtherCamp`, `fromQuorumWallet`):

```ts
// ./examples/thirdparty.ts

import { thirdparty } from '@ethereumjs/wallet'

const wallet = thirdparty.fromQuorumWallet('mySecretQuorumWalletPassphrase', 'myPublicQuorumUserId')
console.log(wallet.getAddressString()) // An Ethereum address
```

## API & browser

- Generated TypeDoc: [Wallet](./docs/classes/Wallet.md) · [EthereumHDKey](./docs/@ethereumjs/namespaces/hdkey/classes/EthereumHDKey.md)
- Dual ESM/CJS builds (`dist/esm/`, `dist/cjs/`) · pure-JS browser-ready ([`examples/browser.html`](./examples/browser.html)) · Node.js ≥ 22
- Legacy CommonJS examples: [`wallet.cjs`](./examples/wallet.cjs) · [`hdKey.cjs`](./examples/hdKey.cjs) · [`thirdparty.cjs`](./examples/thirdparty.cjs)
- Monorepo overview & architecture: [README](../../README.md) · [ARCHITECTURE.md](../../ARCHITECTURE.md) · [DEVELOPER.md](../../DEVELOPER.md)

## License

[MIT](https://opensource.org/licenses/MIT)

Copyright (C) 2016 Alex Beregszaszi

[actions-badge]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml/badge.svg?branch=master
[actions-link]: https://github.com/ethereumjs/ethereumjs-monorepo/actions/workflows/build.yml
[coverage-badge]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/branch/master/graph/badge.svg?flag=wallet
[coverage-link]: https://codecov.io/gh/ethereumjs/ethereumjs-monorepo/tree/master/packages/wallet
[discord-badge]: https://img.shields.io/static/v1?logo=discord&label=discord&message=Join&color=blue
[discord-link]: https://discord.gg/TNwARpR
[npm-badge]: https://img.shields.io/npm/v/@ethereumjs/wallet.svg
[npm-link]: https://www.npmjs.com/package/@ethereumjs/wallet
[wallet-issues-badge]: https://img.shields.io/github/issues/ethereumjs/ethereumjs-monorepo/package:%20wallet?label=issues
[wallet-issues-link]: https://github.com/ethereumjs/ethereumjs-monorepo/issues?q=is%3Aopen+is%3Aissue+label%3A"package%3A+wallet"
