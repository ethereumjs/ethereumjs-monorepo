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
