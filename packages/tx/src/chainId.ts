import { TransactionType, type TypedTransaction } from './types.ts'

/**
 * EIP-155 chain ID from a signed legacy transaction `v`, or `tx.chainId` on typed txs.
 */
export function getEffectiveChainId(tx: TypedTransaction): bigint | undefined {
  if (tx.type !== TransactionType.Legacy) {
    return tx.chainId
  }
  const v = tx.v
  if (v === undefined) return undefined
  if (v >= 35n) return (v - 35n) / 2n
  return undefined
}
