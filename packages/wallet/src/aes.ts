import { EthereumJSErrorWithoutCode } from '@ethereumjs/util'
import { cbc, ctr } from '@noble/ciphers/aes.js'

function getCipher(key: Uint8Array, iv: Uint8Array, mode: string, pkcs7PaddingEnabled = true) {
  if (!mode.startsWith('aes-')) {
    throw EthereumJSErrorWithoutCode('AES: unsupported mode')
  }
  const len = key.length
  if ((mode.startsWith('aes-128') && len !== 16) || (mode.startsWith('aes-256') && len !== 32)) {
    throw EthereumJSErrorWithoutCode('AES: wrong key length')
  }
  if (iv.length !== 16) {
    throw EthereumJSErrorWithoutCode('AES: wrong IV length')
  }
  if (mode === 'aes-128-cbc' || mode === 'aes-256-cbc') {
    return cbc(key, iv, { disablePadding: !pkcs7PaddingEnabled })
  }
  if (mode === 'aes-128-ctr' || mode === 'aes-256-ctr') {
    return ctr(key, iv)
  }
  throw EthereumJSErrorWithoutCode('AES: unsupported mode')
}

export function encrypt(
  msg: Uint8Array,
  key: Uint8Array,
  iv: Uint8Array,
  mode = 'aes-128-ctr',
  pkcs7PaddingEnabled = true,
): Uint8Array {
  return getCipher(key, iv, mode, pkcs7PaddingEnabled).encrypt(msg)
}

export function decrypt(
  ciphertext: Uint8Array,
  key: Uint8Array,
  iv: Uint8Array,
  mode = 'aes-128-ctr',
  pkcs7PaddingEnabled = true,
): Uint8Array {
  return getCipher(key, iv, mode, pkcs7PaddingEnabled).decrypt(ciphertext)
}
