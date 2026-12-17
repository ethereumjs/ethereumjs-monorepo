// cspell:ignore kdfparams dklen xprv xpub
import {
  EthereumJSErrorWithoutCode,
  bytesToHex,
  bytesToUnprefixedHex,
  concatBytes,
  equalsBytes,
  importPublic,
  isValidPrivate,
  isValidPublic,
  privateToAddress,
  privateToPublic,
  publicToAddress,
  randomBytes,
  toChecksumAddress,
  unprefixedHexToBytes,
  utf8ToBytes,
} from '@ethereumjs/util'
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js'
import { scryptAsync } from '@noble/hashes/scrypt.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { base58check } from '@scure/base'

import * as aes from './aes.ts'

import type { PrefixedHexString } from '@ethereumjs/util'

const bs58check = base58check(sha256)

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

function formatUuidV4(bytes: Uint8Array): string {
  const b = new Uint8Array(bytes)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const hex = bytesToUnprefixedHex(b)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function validatePositiveInt(name: string, val: unknown): number {
  if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
    throw EthereumJSErrorWithoutCode(`Invalid ${name}, must be a positive integer`)
  }
  return val
}

function validateDklen(dklen: unknown): number {
  const len = validatePositiveInt('dklen', dklen)
  if (len < 32) {
    throw EthereumJSErrorWithoutCode('Invalid dklen, must be at least 32')
  }
  return len
}

function verifyMac(derivedKey: Uint8Array, ciphertext: Uint8Array, expectedMacHex: unknown): void {
  const mac = keccak_256(concatBytes(derivedKey.subarray(16, 32), ciphertext))
  if (typeof expectedMacHex !== 'string' || !/^[0-9a-f]{64}$/i.test(expectedMacHex)) {
    throw EthereumJSErrorWithoutCode('Key derivation failed - possibly wrong passphrase')
  }
  const expected = unprefixedHexToBytes(expectedMacHex)
  if (!constantTimeEqual(mac, expected)) {
    throw EthereumJSErrorWithoutCode('Key derivation failed - possibly wrong passphrase')
  }
}

interface KDFParamsV1 {
  N: number
  P: number
  R: number
  DkLen: number
}
function scryptV1(password: Uint8Array, salt: Uint8Array, kdfparams: KDFParamsV1) {
  const N = validatePositiveInt('N', kdfparams.N)
  const r = validatePositiveInt('R', kdfparams.R)
  const p = validatePositiveInt('P', kdfparams.P)
  const dkLen = validateDklen(kdfparams.DkLen)
  return scryptAsync(password, salt, { N, r, p, dkLen })
}
function scryptV3(password: string, kdfparams: ScryptKDFParams) {
  const N = validatePositiveInt('n', kdfparams.n)
  const r = validatePositiveInt('r', kdfparams.r)
  const p = validatePositiveInt('p', kdfparams.p)
  const dkLen = validateDklen(kdfparams.dklen)
  return scryptAsync(utf8ToBytes(password), kdfparams.salt, { N, r, p, dkLen })
}
function scryptV3Out(password: string, kdfparams: ScryptKDFParamsOut) {
  const N = validatePositiveInt('n', kdfparams.n)
  const r = validatePositiveInt('r', kdfparams.r)
  const p = validatePositiveInt('p', kdfparams.p)
  const dkLen = validateDklen(kdfparams.dklen)
  return scryptAsync(utf8ToBytes(password), unprefixedHexToBytes(kdfparams.salt), {
    N,
    r,
    p,
    dkLen,
  })
}

// parameters for the toV3() method

interface V3Params {
  kdf: string
  cipher: string
  salt: string | Uint8Array
  iv: string | Uint8Array
  uuid: string | Uint8Array
  dklen: number
  c: number
  n: number
  r: number
  p: number
}

interface V3ParamsStrict {
  kdf: string
  cipher: string
  salt: Uint8Array
  iv: Uint8Array
  uuid: Uint8Array
  dklen: number
  c: number
  n: number
  r: number
  p: number
}

function validateHexString(paramName: string, str: string, length?: number) {
  if (str.toLowerCase().startsWith('0x')) {
    str = str.slice(2)
  }
  if (!str && length === undefined) {
    return str
  }
  if ((length as number) % 2) {
    throw EthereumJSErrorWithoutCode(`Invalid length argument, must be an even number`)
  }
  if (typeof length === 'number' && str.length !== length) {
    throw EthereumJSErrorWithoutCode(
      `Invalid ${paramName}, string must be ${length} hex characters`,
    )
  }
  if (!/^([0-9a-f]{2})+$/i.test(str)) {
    const howMany = typeof length === 'number' ? length : 'empty or a non-zero even number of'
    throw EthereumJSErrorWithoutCode(
      `Invalid ${paramName}, string must be ${howMany} hex characters`,
    )
  }
  return str
}

function validateBytes(paramName: string, bytes: Uint8Array, length?: number) {
  if (!(bytes instanceof Uint8Array)) {
    const howManyHex =
      typeof length === 'number' ? `${length * 2}` : 'empty or a non-zero even number of'
    const howManyBytes = typeof length === 'number' ? ` (${length} bytes)` : ''
    throw EthereumJSErrorWithoutCode(
      `Invalid ${paramName}, must be a string (${howManyHex} hex characters) or Uint8Array${howManyBytes}`,
    )
  }
  if (typeof length === 'number' && bytes.length !== length) {
    throw EthereumJSErrorWithoutCode(`Invalid ${paramName}, Uint8Array must be ${length} bytes`)
  }
  return bytes
}

function mergeToV3ParamsWithDefaults(params?: Partial<V3Params>): V3ParamsStrict {
  const v3Defaults: V3ParamsStrict = {
    cipher: 'aes-128-ctr',
    kdf: 'scrypt',
    salt: randomBytes(32),
    iv: randomBytes(16),
    uuid: randomBytes(16),
    dklen: 32,
    c: 262144,
    n: 262144,
    r: 8,
    p: 1,
  }

  if (!params) {
    return v3Defaults
  }

  let salt: Uint8Array | undefined
  if (params.salt !== undefined) {
    salt =
      typeof params.salt === 'string'
        ? unprefixedHexToBytes(validateHexString('salt', params.salt))
        : validateBytes('salt', params.salt)
  }

  let iv: Uint8Array | undefined
  if (params.iv !== undefined) {
    iv =
      typeof params.iv === 'string'
        ? unprefixedHexToBytes(validateHexString('iv', params.iv, 32))
        : validateBytes('iv', params.iv, 16)
  }

  let uuid: Uint8Array | undefined
  if (params.uuid !== undefined) {
    uuid =
      typeof params.uuid === 'string'
        ? unprefixedHexToBytes(validateHexString('uuid', params.uuid, 32))
        : validateBytes('uuid', params.uuid, 16)
  }

  const merged: V3ParamsStrict = {
    ...v3Defaults,
    ...params,
    salt: salt ?? v3Defaults.salt,
    iv: iv ?? v3Defaults.iv,
    uuid: uuid ?? v3Defaults.uuid,
  }

  validateDklen(merged.dklen)
  validatePositiveInt('c', merged.c)
  validatePositiveInt('n', merged.n)
  validatePositiveInt('r', merged.r)
  validatePositiveInt('p', merged.p)

  return merged
}

// KDF

export type KDFFunctions = (typeof KDFFunctions)[keyof typeof KDFFunctions]

export const KDFFunctions = {
  PBKDF: 'pbkdf2',
  Scrypt: 'scrypt',
} as const

interface ScryptKDFParams {
  dklen: number
  n: number
  p: number
  r: number
  salt: Uint8Array
}

interface ScryptKDFParamsOut {
  dklen: number
  n: number
  p: number
  r: number
  salt: string
}

interface PBKDFParams {
  c: number
  dklen: number
  prf: string
  salt: Uint8Array
}

interface PBKDFParamsOut {
  c: number
  dklen: number
  prf: string
  salt: string
}

type KDFParams = ScryptKDFParams | PBKDFParams
type KDFParamsOut = ScryptKDFParamsOut | PBKDFParamsOut

function kdfParamsForPBKDF(opts: V3ParamsStrict): PBKDFParams {
  return {
    dklen: opts.dklen,
    salt: opts.salt,
    c: opts.c,
    prf: 'hmac-sha256',
  }
}

function kdfParamsForScrypt(opts: V3ParamsStrict): ScryptKDFParams {
  return {
    dklen: opts.dklen,
    salt: opts.salt,
    n: opts.n,
    p: opts.p,
    r: opts.r,
  }
}

// JSON keystore types

// https://github.com/ethereum/homestead-guide/blob/master/old-docs-for-reference/go-ethereum-wiki.rst/Passphrase-protected-key-store-spec.rst
interface V1Keystore {
  Address: string
  Crypto: {
    CipherText: string
    IV: string
    KeyHeader: {
      Kdf: string
      KdfParams: {
        DkLen: number
        N: number
        P: number
        R: number
        SaltLen: number
      }
      Version: string
    }
    MAC: string
    Salt: string
  }
  Id: string
  Version: string
}

// https://github.com/ethereum/wiki/wiki/Web3-Secret-Storage-Definition
interface V3Keystore {
  crypto: {
    cipher: string
    cipherparams: {
      iv: string
    }
    ciphertext: string
    kdf: string
    kdfparams: KDFParamsOut
    mac: string
  }
  id: string
  version: number
}

interface EthSaleKeystore {
  encseed: string
  ethaddr: string
  btcaddr: string
  email: string
}

// wallet implementation

export class Wallet {
  private readonly privateKey?: Uint8Array
  private publicKey: Uint8Array | undefined

  constructor(privateKey?: Uint8Array, publicKey?: Uint8Array) {
    this.privateKey = privateKey
    this.publicKey = publicKey
    if (privateKey && publicKey) {
      throw EthereumJSErrorWithoutCode(
        'Cannot supply both a private and a public key to the constructor',
      )
    }

    if (privateKey && !isValidPrivate(privateKey)) {
      throw EthereumJSErrorWithoutCode(
        'Private key does not satisfy the curve requirements (ie. it is invalid)',
      )
    }

    if (publicKey && !isValidPublic(publicKey)) {
      throw EthereumJSErrorWithoutCode('Invalid public key')
    }
  }

  // static methods

  /**
   * Create an instance based on a new random key.
   *
   * @param icapDirect setting this to `true` will generate an address suitable for the `ICAP Direct mode`
   */
  public static generate(icapDirect = false): Wallet {
    if (icapDirect) {
      const max = BigInt('0x088f924eeceeda7fe92e1f5b0fffffffffffffff')
      for (;;) {
        const privateKey = randomBytes(32)
        if (!isValidPrivate(privateKey)) continue
        const hex = bytesToHex(privateToAddress(privateKey))
        if (BigInt(hex) <= max) {
          return new Wallet(privateKey)
        }
      }
    } else {
      for (;;) {
        const privateKey = randomBytes(32)
        if (isValidPrivate(privateKey)) {
          return new Wallet(privateKey)
        }
      }
    }
  }

  /**
   * Create an instance where the address is valid against the supplied pattern (**this will be very slow**)
   */
  public static generateVanityAddress(pattern: RegExp | string): Wallet {
    if (!(pattern instanceof RegExp)) {
      pattern = new RegExp(pattern)
    }

    for (;;) {
      const privateKey = randomBytes(32)
      if (!isValidPrivate(privateKey)) continue
      const address = privateToAddress(privateKey)
      // Using deprecated bytesToUnprefixedHex for performance: this is in a tight loop for vanity address generation.
      // bytesToUnprefixedHex avoids creating an intermediate prefixed string.
      if (pattern.test(bytesToUnprefixedHex(address))) {
        return new Wallet(privateKey)
      }
    }
  }

  /**
   * Create an instance based on a public key (certain methods will not be available).
   *
   * This method only accepts uncompressed Ethereum-style public keys, unless
   * the `nonStrict` flag is set to true.
   */
  public static fromPublicKey(publicKey: Uint8Array, nonStrict = false): Wallet {
    if (nonStrict) {
      publicKey = importPublic(publicKey)
    }
    return new Wallet(undefined, publicKey)
  }

  /**
   * Create an instance based on a BIP32 extended public key (xpub).
   */
  public static fromExtendedPublicKey(extendedPublicKey: string): Wallet {
    if (extendedPublicKey.slice(0, 4) !== 'xpub') {
      throw EthereumJSErrorWithoutCode('Not an extended public key')
    }
    const publicKey: Uint8Array = bs58check.decode(extendedPublicKey).subarray(45)
    // Convert to an Ethereum public key
    return Wallet.fromPublicKey(publicKey, true)
  }

  /**
   * Create an instance based on a raw private key.
   */
  public static fromPrivateKey(privateKey: Uint8Array): Wallet {
    return new Wallet(privateKey)
  }

  /**
   * Create an instance based on a BIP32 extended private key (xprv).
   */
  public static fromExtendedPrivateKey(extendedPrivateKey: string): Wallet {
    if (extendedPrivateKey.slice(0, 4) !== 'xprv') {
      throw EthereumJSErrorWithoutCode('Not an extended private key')
    }
    const tmp: Uint8Array = bs58check.decode(extendedPrivateKey)
    if (tmp[45] !== 0) {
      throw EthereumJSErrorWithoutCode('Invalid extended private key')
    }
    return Wallet.fromPrivateKey(tmp.subarray(46))
  }

  /**
   * Import a wallet (Version 1 of the Ethereum wallet format).
   *
   * @param input A JSON serialized string, or an object representing V1 Keystore.
   * @param password The keystore password.
   */
  public static async fromV1(input: string | V1Keystore, password: string): Promise<Wallet> {
    const raw: unknown = typeof input === 'object' ? input : JSON.parse(input)
    if (!isRecord(raw) || raw.Version !== '1') {
      throw EthereumJSErrorWithoutCode('Not a V1 Wallet')
    }
    if (!isRecord(raw.Crypto) || !isRecord(raw.Crypto.KeyHeader)) {
      throw EthereumJSErrorWithoutCode('Invalid V1 wallet keystore')
    }
    const json = raw as unknown as V1Keystore
    if (json.Crypto.KeyHeader.Kdf !== 'scrypt') {
      throw EthereumJSErrorWithoutCode('Unsupported key derivation scheme')
    }

    const kdfparams = json.Crypto.KeyHeader.KdfParams
    const salt = unprefixedHexToBytes(json.Crypto.Salt)
    const derivedKey = await scryptV1(utf8ToBytes(password), salt, kdfparams)
    const ciphertext = unprefixedHexToBytes(json.Crypto.CipherText)
    verifyMac(derivedKey, ciphertext, json.Crypto.MAC)

    const seed = aes.decrypt(
      ciphertext,
      keccak_256(derivedKey.subarray(0, 16)).subarray(0, 16),
      unprefixedHexToBytes(json.Crypto.IV),
      'aes-128-cbc',
    )
    return new Wallet(seed)
  }

  /**
   * Import a wallet (Version 3 of the Ethereum wallet format). Set `nonStrict` true to accept files with mixed-caps.
   *
   * @param input A JSON serialized string, or an object representing V3 Keystore.
   * @param password The keystore password.
   */
  public static async fromV3(
    input: string | V3Keystore,
    password: string,
    nonStrict = false,
  ): Promise<Wallet> {
    const raw: unknown =
      typeof input === 'object' ? input : JSON.parse(nonStrict ? input.toLowerCase() : input)

    if (!isRecord(raw) || raw.version !== 3) {
      throw EthereumJSErrorWithoutCode('Not a V3 wallet')
    }
    if (!isRecord(raw.crypto)) {
      throw EthereumJSErrorWithoutCode('Invalid V3 wallet keystore')
    }
    const json = raw as unknown as V3Keystore

    let derivedKey: Uint8Array
    if (json.crypto.kdf === 'scrypt') {
      if (!isRecord(json.crypto.kdfparams)) {
        throw EthereumJSErrorWithoutCode('Invalid scrypt kdfparams')
      }
      derivedKey = await scryptV3Out(password, json.crypto.kdfparams as ScryptKDFParamsOut)
    } else if (json.crypto.kdf === 'pbkdf2') {
      if (!isRecord(json.crypto.kdfparams)) {
        throw EthereumJSErrorWithoutCode('Invalid pbkdf2 kdfparams')
      }
      const kdfparams = json.crypto.kdfparams as PBKDFParamsOut

      if (kdfparams.prf !== 'hmac-sha256') {
        throw EthereumJSErrorWithoutCode('Unsupported parameters to PBKDF2')
      }

      const c = validatePositiveInt('c', kdfparams.c)
      const dkLen = validateDklen(kdfparams.dklen)

      derivedKey = await pbkdf2Async(
        sha256,
        utf8ToBytes(password),
        unprefixedHexToBytes(kdfparams.salt),
        { c, dkLen },
      )
    } else {
      throw EthereumJSErrorWithoutCode('Unsupported key derivation scheme')
    }

    const ciphertext = unprefixedHexToBytes(json.crypto.ciphertext)
    verifyMac(derivedKey, ciphertext, json.crypto.mac)

    if (!isRecord(json.crypto.cipherparams) || typeof json.crypto.cipherparams.iv !== 'string') {
      throw EthereumJSErrorWithoutCode('Invalid V3 wallet cipherparams')
    }

    const seed = aes.decrypt(
      ciphertext,
      derivedKey.subarray(0, 16),
      unprefixedHexToBytes(json.crypto.cipherparams.iv),
      json.crypto.cipher,
    )
    return new Wallet(seed)
  }

  /**
   * Import an Ethereum Pre Sale wallet.
   * Based on https://github.com/ethereum/pyethsaletool/blob/master/pyethsaletool.py
   * JSON fields: encseed, ethaddr, btcaddr, email
   *
   * @param input A JSON serialized string, or an object representing EthSale Keystore.
   * @param password The keystore password.
   */
  public static async fromEthSale(
    input: string | EthSaleKeystore,
    password: string,
  ): Promise<Wallet> {
    const raw: unknown = typeof input === 'object' ? input : JSON.parse(input)
    if (!isRecord(raw) || typeof raw.encseed !== 'string' || typeof raw.ethaddr !== 'string') {
      throw EthereumJSErrorWithoutCode('Invalid EthSale wallet keystore')
    }
    const json = raw as unknown as EthSaleKeystore

    const encseed = unprefixedHexToBytes(json.encseed)
    if (encseed.length < 32) {
      throw EthereumJSErrorWithoutCode('Invalid EthSale encseed length')
    }

    // key derivation
    const pass = utf8ToBytes(password)
    const derivedKey = (await pbkdf2Async(sha256, pass, pass, { c: 2000, dkLen: 32 })).subarray(
      0,
      16,
    )

    // seed decoding (IV is first 16 bytes; AES-128-CBC with PKCS#7 padding)
    const seed = aes.decrypt(
      encseed.subarray(16),
      derivedKey,
      encseed.subarray(0, 16),
      'aes-128-cbc',
      true,
    )

    const wallet = new Wallet(keccak_256(seed))
    // Using deprecated bytesToUnprefixedHex for performance: comparing with JSON string values that are unprefixed.
    // bytesToUnprefixedHex avoids creating an intermediate prefixed string and then stripping it.
    if (bytesToUnprefixedHex(wallet.getAddress()) !== json.ethaddr) {
      throw EthereumJSErrorWithoutCode('Decoded key mismatch - possibly wrong passphrase')
    }
    return wallet
  }

  // private getters

  /**
   * Returns the wallet's public key.
   */
  private get pubKey(): Uint8Array {
    if (this.publicKey === undefined || this.publicKey === null) {
      this.publicKey = privateToPublic(this.privateKey!)
    }
    return this.publicKey
  }

  /**
   * Returns the wallet's private key.
   */
  private get privKey(): Uint8Array {
    if (this.privateKey === undefined || this.privateKey === null) {
      throw EthereumJSErrorWithoutCode('This is a public key only wallet')
    }
    return this.privateKey
  }

  // public instance methods

  /**
   * Returns the wallet's private key.
   */
  public getPrivateKey(): Uint8Array {
    return this.privKey
  }

  public getPrivateKeyString(): PrefixedHexString {
    return bytesToHex(this.privKey)
  }

  /**
   * Returns the wallet's public key.
   */
  public getPublicKey(): Uint8Array {
    return this.pubKey
  }

  /**
   * Returns the wallet's public key as a "0x" prefixed hex string.
   */
  public getPublicKeyString(): PrefixedHexString {
    return bytesToHex(this.getPublicKey())
  }

  /**
   * Returns the wallet's address.
   */
  public getAddress(): Uint8Array {
    return publicToAddress(this.pubKey)
  }

  /**
   * Returns the wallet's address as a "0x" prefixed hex string.
   */
  public getAddressString(): PrefixedHexString {
    return bytesToHex(this.getAddress())
  }

  /**
   * Returns the wallet's address as a "0x" prefixed hex string checksummed
   * according to [EIP 55](https://github.com/ethereum/EIPs/issues/55).
   */
  public getChecksumAddressString(): PrefixedHexString {
    return toChecksumAddress(this.getAddressString())
  }

  /**
   * Returns an Ethereum Version 3 Keystore Format object representing the wallet.
   *
   * @param password The password used to encrypt the Keystore.
   * @param opts The options for the keystore. See [its spec](https://github.com/ethereum/wiki/wiki/Web3-Secret-Storage-Definition) for more info.
   */
  public async toV3(password: string, opts?: Partial<V3Params>): Promise<V3Keystore> {
    if (this.privateKey === undefined || this.privateKey === null) {
      throw EthereumJSErrorWithoutCode('This is a public key only wallet')
    }

    const v3Params: V3ParamsStrict = mergeToV3ParamsWithDefaults(opts)

    let kdfParams: KDFParams
    let derivedKey: Uint8Array
    switch (v3Params.kdf) {
      case KDFFunctions.PBKDF:
        kdfParams = kdfParamsForPBKDF(v3Params)
        derivedKey = await pbkdf2Async(sha256, utf8ToBytes(password), kdfParams.salt, {
          c: kdfParams.c,
          dkLen: kdfParams.dklen,
        })
        break
      case KDFFunctions.Scrypt:
        kdfParams = kdfParamsForScrypt(v3Params)
        derivedKey = await scryptV3(password, kdfParams)
        break
      default:
        throw EthereumJSErrorWithoutCode('Unsupported kdf')
    }

    const ciphertext = aes.encrypt(
      this.privKey,
      derivedKey.subarray(0, 16),
      v3Params.iv,
      v3Params.cipher,
      false,
    )
    const mac = keccak_256(concatBytes(derivedKey.subarray(16, 32), ciphertext))

    // Using deprecated bytesToUnprefixedHex for performance: building keystore JSON objects where unprefixed hex
    // strings are required. bytesToUnprefixedHex avoids creating intermediate prefixed strings and then stripping them.
    return {
      version: 3,
      id: formatUuidV4(v3Params.uuid),
      //@ts-expect-error - the official V3 keystore spec omits the address key
      address: bytesToUnprefixedHex(this.getAddress()),
      crypto: {
        ciphertext: bytesToUnprefixedHex(ciphertext),
        cipherparams: { iv: bytesToUnprefixedHex(v3Params.iv) },
        cipher: v3Params.cipher,
        kdf: v3Params.kdf,
        kdfparams: {
          ...kdfParams,
          salt: bytesToUnprefixedHex(kdfParams.salt),
        },
        mac: bytesToUnprefixedHex(mac),
      },
    }
  }

  /**
   * Return the suggested filename for V3 keystores.
   */
  public getV3Filename(timestamp?: number): string {
    const ts = timestamp !== undefined ? new Date(timestamp) : new Date()
    return [
      'UTC--',
      ts.toJSON().replace(/:/g, '-'),
      '--',
      // Using deprecated bytesToUnprefixedHex for performance: building a filename string where unprefixed hex is needed.
      // bytesToUnprefixedHex avoids creating an intermediate prefixed string and then stripping it.
      bytesToUnprefixedHex(this.getAddress()),
    ].join('')
  }

  public async toV3String(password: string, opts?: Partial<V3Params>): Promise<string> {
    return JSON.stringify(await this.toV3(password, opts))
  }

  /**
   * Verify the publicKey, privateKey pair.
   *
   * @param publicKey the public key to verify against the private key of the wallet
   */
  public verifyPublicKey(publicKey: Uint8Array): boolean {
    if (this.privateKey === undefined) return false
    return equalsBytes(privateToPublic(this.privateKey), publicKey)
  }
}
