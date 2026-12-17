// cspell:ignore xprv xpub

import { EthereumJSErrorWithoutCode, utf8ToBytes } from '@ethereumjs/util'
import { pbkdf2 } from '@noble/hashes/pbkdf2.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { HDKey } from '@scure/bip32'

import { Wallet } from './wallet.ts'

const VALID_MNEMONIC_WORD_COUNTS = new Set([12, 15, 18, 21, 24])

function mnemonicToSeedSync(mnemonic: string, passphrase = ''): Uint8Array {
  if (typeof mnemonic !== 'string') {
    throw EthereumJSErrorWithoutCode('Invalid mnemonic')
  }
  const normalizedMnemonic = mnemonic.normalize('NFKD')
  const words = normalizedMnemonic.split(' ')
  if (!VALID_MNEMONIC_WORD_COUNTS.has(words.length) || words.some((w) => w.length === 0)) {
    throw EthereumJSErrorWithoutCode('Invalid mnemonic')
  }
  if (typeof passphrase !== 'string') {
    throw EthereumJSErrorWithoutCode('Invalid passphrase')
  }
  return pbkdf2(
    sha512,
    utf8ToBytes(normalizedMnemonic),
    utf8ToBytes(`mnemonic${passphrase.normalize('NFKD')}`),
    { c: 2048, dkLen: 64 },
  )
}

export class EthereumHDKey {
  private readonly _hdkey: HDKey
  constructor(hdkey: HDKey) {
    this._hdkey = hdkey
  }
  /**
   * Creates an instance based on a seed.
   */
  public static fromMasterSeed(seedBuffer: Uint8Array): EthereumHDKey {
    return new EthereumHDKey(HDKey.fromMasterSeed(seedBuffer))
  }

  /**
   * Creates an instance based on BIP-39 mnemonic phrases.
   *
   * Validates BIP-39 word count (`12`, `15`, `18`, `21`, or `24` NFKD-normalized words) and derives
   * the standard PBKDF2-HMAC-SHA512 seed. Does not check word list membership or the BIP-39 checksum;
   * callers should validate user-entered phrases upstream to catch typos before funding derived keys.
   */
  public static fromMnemonic(mnemonic: string, passphrase?: string): EthereumHDKey {
    const seed = mnemonicToSeedSync(mnemonic, passphrase)
    try {
      return EthereumHDKey.fromMasterSeed(seed)
    } finally {
      seed.fill(0)
    }
  }

  /**
   * Create an instance based on a BIP32 extended private or public key.
   */
  public static fromExtendedKey(base58Key: string): EthereumHDKey {
    return new EthereumHDKey(HDKey.fromExtendedKey(base58Key))
  }

  /**
   * Returns a BIP32 extended private key (xprv).
   */
  public privateExtendedKey(): string {
    if (!this._hdkey.privateExtendedKey) {
      throw EthereumJSErrorWithoutCode('This is a public key only wallet')
    }
    return this._hdkey.privateExtendedKey
  }

  /**
   * Return a BIP32 extended public key (xpub).
   */
  public publicExtendedKey(): string {
    return this._hdkey.publicExtendedKey
  }

  /**
   * Derives a node based on a path (e.g. m/44'/0'/0/1).
   */
  public derivePath(path: string): EthereumHDKey {
    return new EthereumHDKey(this._hdkey.derive(path))
  }

  /**
   * Derive a node based on a child index.
   */
  public deriveChild(index: number): EthereumHDKey {
    return new EthereumHDKey(this._hdkey.deriveChild(index))
  }

  /**
   * Return a `Wallet` instance for the current HD key node.
   */
  public getWallet(): Wallet {
    if (this._hdkey.privateKey) {
      return Wallet.fromPrivateKey(this._hdkey.privateKey)
    }
    if (!this._hdkey.publicKey) throw EthereumJSErrorWithoutCode('No hdkey')
    return Wallet.fromPublicKey(this._hdkey.publicKey, true)
  }
}
