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
import { HDKey } from '@scure/bip32'

import * as aes from './aes.ts'

import type { PrefixedHexString } from '@ethereumjs/util'

const MAX_DKLEN = 128
const MAX_PBKDF2_C = 10_000_000
const MAX_SCRYPT_N = 1 << 20
const MAX_SCRYPT_R = 64
const MAX_SCRYPT_P = 64
const MAX_SCRYPT_WORK = (1 << 20) * 8 * 4
const V3_SUPPORTED_CIPHERS = new Set(['aes-128-ctr', 'aes-128-cbc'])

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null
}

function decodeStrictHex(
  paramName: string,
  val: unknown,
  opts?: { allowEmpty?: boolean; exactBytes?: number },
): Uint8Array {
  if (typeof val !== 'string') {
    throw EthereumJSErrorWithoutCode(`Invalid ${paramName}, must be a hex string`)
  }
  if (val.length === 0) {
    if (opts?.allowEmpty === true) {
      return new Uint8Array(0)
    }
    throw EthereumJSErrorWithoutCode(`Invalid ${paramName}, hex string must not be empty`)
  }
  if (val.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(val)) {
    throw EthereumJSErrorWithoutCode(`Invalid ${paramName}, must be an even-length hex string`)
  }
  if (opts?.exactBytes !== undefined && val.length !== opts.exactBytes * 2) {
    throw EthereumJSErrorWithoutCode(`Invalid ${paramName}, expected ${opts.exactBytes} bytes`)
  }
  return unprefixedHexToBytes(val)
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

function validatePositiveInt(name: string, val: unknown, max?: number): number {
  if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
    throw EthereumJSErrorWithoutCode(`Invalid ${name}, must be a positive integer`)
  }
  if (max !== undefined && val > max) {
    throw EthereumJSErrorWithoutCode(`Invalid ${name}, exceeds maximum allowed value ${max}`)
  }
  return val
}

function validateDklen(dklen: unknown): number {
  const len = validatePositiveInt('dklen', dklen, MAX_DKLEN)
  if (len < 32) {
    throw EthereumJSErrorWithoutCode('Invalid dklen, must be at least 32')
  }
  return len
}

function validateScryptParams(
  nName: string,
  rName: string,
  pName: string,
  nVal: unknown,
  rVal: unknown,
  pVal: unknown,
  dkLenVal: unknown,
): { N: number; r: number; p: number; dkLen: number } {
  const N = validatePositiveInt(nName, nVal, MAX_SCRYPT_N)
  if (N <= 1 || (N & (N - 1)) !== 0) {
    throw EthereumJSErrorWithoutCode(`Invalid ${nName}, must be a power of 2 greater than 1`)
  }
  const r = validatePositiveInt(rName, rVal, MAX_SCRYPT_R)
  const p = validatePositiveInt(pName, pVal, MAX_SCRYPT_P)
  if (N * r * p > MAX_SCRYPT_WORK) {
    throw EthereumJSErrorWithoutCode('Scrypt parameters exceed maximum allowed work factor')
  }
  const dkLen = validateDklen(dkLenVal)
  return { N, r, p, dkLen }
}

function validateV3Cipher(cipher: unknown): string {
  if (typeof cipher !== 'string' || !V3_SUPPORTED_CIPHERS.has(cipher)) {
    throw EthereumJSErrorWithoutCode('Unsupported cipher')
  }
  return cipher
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
  const { N, r, p, dkLen } = validateScryptParams(
    'N',
    'R',
    'P',
    kdfparams.N,
    kdfparams.R,
    kdfparams.P,
    kdfparams.DkLen,
  )
  return scryptAsync(password, salt, { N, r, p, dkLen })
}
function scryptV3(password: string, kdfparams: ScryptKDFParams) {
  const { N, r, p, dkLen } = validateScryptParams(
    'n',
    'r',
    'p',
    kdfparams.n,
    kdfparams.r,
    kdfparams.p,
    kdfparams.dklen,
  )
  return scryptAsync(utf8ToBytes(password), kdfparams.salt, { N, r, p, dkLen })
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
    cipher: params.cipher ?? v3Defaults.cipher,
    kdf: params.kdf ?? v3Defaults.kdf,
    salt: salt ?? v3Defaults.salt,
    iv: iv ?? v3Defaults.iv,
    uuid: uuid ?? v3Defaults.uuid,
    dklen: params.dklen ?? v3Defaults.dklen,
    c: params.c ?? v3Defaults.c,
    n: params.n ?? v3Defaults.n,
    r: params.r ?? v3Defaults.r,
    p: params.p ?? v3Defaults.p,
  }

  validateV3Cipher(merged.cipher)
  validateDklen(merged.dklen)
  validatePositiveInt('c', merged.c, MAX_PBKDF2_C)
  validateScryptParams('n', 'r', 'p', merged.n, merged.r, merged.p, merged.dklen)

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

    this.privateKey = privateKey ? new Uint8Array(privateKey) : undefined
    this.publicKey = publicKey ? new Uint8Array(publicKey) : undefined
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
    const regex =
      pattern instanceof RegExp
        ? new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''))
        : new RegExp(pattern)

    for (;;) {
      const privateKey = randomBytes(32)
      if (!isValidPrivate(privateKey)) continue
      const address = privateToAddress(privateKey)
      // Using deprecated bytesToUnprefixedHex for performance: this is in a tight loop for vanity address generation.
      // bytesToUnprefixedHex avoids creating an intermediate prefixed string.
      if (regex.test(bytesToUnprefixedHex(address))) {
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
    if (typeof extendedPublicKey !== 'string' || extendedPublicKey.slice(0, 4) !== 'xpub') {
      throw EthereumJSErrorWithoutCode('Not an extended public key')
    }
    const hdkey = HDKey.fromExtendedKey(extendedPublicKey)
    if (!hdkey.publicKey) {
      throw EthereumJSErrorWithoutCode('Invalid extended public key')
    }
    // Convert to an Ethereum public key
    return Wallet.fromPublicKey(hdkey.publicKey, true)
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
    if (typeof extendedPrivateKey !== 'string' || extendedPrivateKey.slice(0, 4) !== 'xprv') {
      throw EthereumJSErrorWithoutCode('Not an extended private key')
    }
    const hdkey = HDKey.fromExtendedKey(extendedPrivateKey)
    if (!hdkey.privateKey) {
      throw EthereumJSErrorWithoutCode('Invalid extended private key')
    }
    return Wallet.fromPrivateKey(hdkey.privateKey)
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
    if (
      !isRecord(raw.Crypto) ||
      !isRecord(raw.Crypto.KeyHeader) ||
      !isRecord(raw.Crypto.KeyHeader.KdfParams)
    ) {
      throw EthereumJSErrorWithoutCode('Invalid V1 wallet keystore')
    }
    const json = raw as unknown as V1Keystore
    if (json.Crypto.KeyHeader.Kdf !== 'scrypt') {
      throw EthereumJSErrorWithoutCode('Unsupported key derivation scheme')
    }

    const kdfparams = json.Crypto.KeyHeader.KdfParams
    const salt = decodeStrictHex('Salt', json.Crypto.Salt, { allowEmpty: true })
    const ciphertext = decodeStrictHex('CipherText', json.Crypto.CipherText)
    const iv = decodeStrictHex('IV', json.Crypto.IV, { exactBytes: 16 })
    const derivedKey = await scryptV1(utf8ToBytes(password), salt, kdfparams)
    let seed: Uint8Array | undefined
    try {
      verifyMac(derivedKey, ciphertext, json.Crypto.MAC)

      seed = aes.decrypt(
        ciphertext,
        keccak_256(derivedKey.subarray(0, 16)).subarray(0, 16),
        iv,
        'aes-128-cbc',
      )
      return new Wallet(seed)
    } finally {
      derivedKey.fill(0)
      seed?.fill(0)
    }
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

    if (json.crypto.kdf !== 'scrypt' && json.crypto.kdf !== 'pbkdf2') {
      throw EthereumJSErrorWithoutCode('Unsupported key derivation scheme')
    }
    if (!isRecord(json.crypto.kdfparams)) {
      throw EthereumJSErrorWithoutCode(`Invalid ${json.crypto.kdf} kdfparams`)
    }

    let runKdf: () => Promise<Uint8Array>
    if (json.crypto.kdf === 'scrypt') {
      const kdfparams = json.crypto.kdfparams as ScryptKDFParamsOut
      const { N, r, p, dkLen } = validateScryptParams(
        'n',
        'r',
        'p',
        kdfparams.n,
        kdfparams.r,
        kdfparams.p,
        kdfparams.dklen,
      )
      const salt = decodeStrictHex('salt', kdfparams.salt, { allowEmpty: true })
      runKdf = () => scryptAsync(utf8ToBytes(password), salt, { N, r, p, dkLen })
    } else {
      const kdfparams = json.crypto.kdfparams as PBKDFParamsOut
      if (kdfparams.prf !== 'hmac-sha256') {
        throw EthereumJSErrorWithoutCode('Unsupported parameters to PBKDF2')
      }
      const c = validatePositiveInt('c', kdfparams.c, MAX_PBKDF2_C)
      const dkLen = validateDklen(kdfparams.dklen)
      const salt = decodeStrictHex('salt', kdfparams.salt, { allowEmpty: true })
      runKdf = () => pbkdf2Async(sha256, utf8ToBytes(password), salt, { c, dkLen })
    }

    const cipher = validateV3Cipher(json.crypto.cipher)
    if (!isRecord(json.crypto.cipherparams)) {
      throw EthereumJSErrorWithoutCode('Invalid V3 wallet cipherparams')
    }
    const iv = decodeStrictHex('iv', json.crypto.cipherparams.iv, { exactBytes: 16 })
    const ciphertext = decodeStrictHex('ciphertext', json.crypto.ciphertext)

    const derivedKey = await runKdf()
    let seed: Uint8Array | undefined
    try {
      verifyMac(derivedKey, ciphertext, json.crypto.mac)

      seed = aes.decrypt(ciphertext, derivedKey.subarray(0, 16), iv, cipher)
      return new Wallet(seed)
    } finally {
      derivedKey.fill(0)
      seed?.fill(0)
    }
  }

  /**
   * Import an Ethereum Pre Sale wallet.
   * Based on https://github.com/ethereum/pyethsaletool/blob/master/pyethsaletool.py
   * JSON fields: encseed, ethaddr, btcaddr, email
   *
   * Legacy import-only format: uses unauthenticated AES-128-CBC (no MAC) and PBKDF2 (`c = 2000`).
   * Do not expose as an online decryption oracle.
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

    const encseed = decodeStrictHex('encseed', json.encseed)
    if (encseed.length < 32) {
      throw EthereumJSErrorWithoutCode('Invalid EthSale encseed length')
    }
    if (!/^[0-9a-f]{40}$/i.test(json.ethaddr)) {
      throw EthereumJSErrorWithoutCode('Invalid EthSale ethaddr')
    }

    // key derivation
    const pass = utf8ToBytes(password)
    let fullDerivedKey: Uint8Array | undefined
    let seed: Uint8Array | undefined
    let privKey: Uint8Array | undefined
    try {
      fullDerivedKey = await pbkdf2Async(sha256, pass, pass, { c: 2000, dkLen: 32 })
      const derivedKey = fullDerivedKey.subarray(0, 16)

      // seed decoding (IV is first 16 bytes; AES-128-CBC with PKCS#7 padding)
      seed = aes.decrypt(
        encseed.subarray(16),
        derivedKey,
        encseed.subarray(0, 16),
        'aes-128-cbc',
        true,
      )

      privKey = keccak_256(seed)
      const wallet = new Wallet(privKey)
      // Using deprecated bytesToUnprefixedHex for performance: comparing with JSON string values that are unprefixed.
      // bytesToUnprefixedHex avoids creating an intermediate prefixed string and then stripping it.
      if (bytesToUnprefixedHex(wallet.getAddress()) !== json.ethaddr.toLowerCase()) {
        throw EthereumJSErrorWithoutCode('Decoded key mismatch - possibly wrong passphrase')
      }
      return wallet
    } finally {
      pass.fill(0)
      fullDerivedKey?.fill(0)
      seed?.fill(0)
      privKey?.fill(0)
    }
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
   * Returns a copy of the wallet's private key.
   */
  public getPrivateKey(): Uint8Array {
    return new Uint8Array(this.privKey)
  }

  public getPrivateKeyString(): PrefixedHexString {
    return bytesToHex(this.privKey)
  }

  /**
   * Returns a copy of the wallet's public key.
   */
  public getPublicKey(): Uint8Array {
    return new Uint8Array(this.pubKey)
  }

  /**
   * Returns the wallet's public key as a "0x" prefixed hex string.
   */
  public getPublicKeyString(): PrefixedHexString {
    return bytesToHex(this.pubKey)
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

    let ciphertext: Uint8Array
    let mac: Uint8Array
    try {
      ciphertext = aes.encrypt(
        this.privKey,
        derivedKey.subarray(0, 16),
        v3Params.iv,
        v3Params.cipher,
      )
      mac = keccak_256(concatBytes(derivedKey.subarray(16, 32), ciphertext))
    } finally {
      derivedKey.fill(0)
    }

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
