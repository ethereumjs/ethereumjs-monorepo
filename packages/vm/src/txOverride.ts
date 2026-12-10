import type { TypedTransaction } from '@ethereumjs/tx'
import type { Address } from '@ethereumjs/util'

/** Overrides applied by {@link withTxOverrides}. */
export type TxOverrides = {
  /** Replacement gas limit; defaults to `tx.gasLimit`. */
  gasLimit?: bigint
  /** Sender to report from `getSenderAddress()`; defaults to the signed sender. */
  sender?: Address
}

/**
 * Copy a (possibly frozen) transaction for simulation with a different gas limit and/or sender.
 *
 * The copy is never valid for broadcast: changing `gasLimit` invalidates the signature, and
 * `getSenderAddress()` returns the override instead of recovering the signer. The sender is
 * resolved once up front, so an unsigned transaction requires `overrides.sender`.
 *
 * @throws If no `sender` override is given and the transaction is unsigned.
 */
export function withTxOverrides(tx: TypedTransaction, overrides: TxOverrides): TypedTransaction {
  const sender = overrides.sender ?? tx.getSenderAddress()
  const gasLimit = overrides.gasLimit ?? tx.gasLimit
  const descriptors: Record<PropertyKey, PropertyDescriptor> = {
    ...Object.getOwnPropertyDescriptors(tx),
  }
  delete descriptors.gasLimit
  delete descriptors.cache
  delete descriptors.getSenderAddress
  const copy = Object.create(Object.getPrototypeOf(tx)) as TypedTransaction
  Object.defineProperties(copy, descriptors)
  Object.defineProperties(copy, {
    gasLimit: { value: gasLimit, enumerable: true },
    cache: { value: {}, enumerable: true },
    getSenderAddress: { value: () => sender },
  })
  return copy
}
