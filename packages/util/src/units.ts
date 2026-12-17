import { BIGINT_0, BIGINT_1 } from './constants.ts'
import { EthereumJSErrorWithoutCode } from './errors.ts'

/** One gwei in wei (`10^9`); JSON-RPC gas prices are often quoted in gwei. */
export const GWEI_TO_WEI = BigInt(10 ** 9)
/** One ether in wei (`10^18`); account balances and tx `value` on the execution layer are wei. */
export const ETHER_TO_WEI = BigInt(10 ** 18)

/**
 * Formats `numerator / denominator` as a fixed-point decimal string.
 *
 * @param maxDecimalFactor Power-of-ten scale for fractional digits (e.g. `1000n` → three decimals)
 */
export function formatBigDecimal(
  numerator: bigint,
  denominator: bigint,
  maxDecimalFactor: bigint,
): string {
  if (denominator === BIGINT_0) {
    denominator = BIGINT_1
  }

  const negative = numerator < BIGINT_0 !== denominator < BIGINT_0
  const sign = numerator !== BIGINT_0 && negative ? '-' : ''
  numerator = numerator < BIGINT_0 ? -numerator : numerator
  denominator = denominator < BIGINT_0 ? -denominator : denominator

  const full = numerator / denominator
  if (maxDecimalFactor === BIGINT_1) {
    return `${sign}${full}`
  }
  const fraction = ((numerator - full * denominator) * maxDecimalFactor) / denominator

  // zeros to be added post decimal are number of zeros in maxDecimalFactor - number of digits in fraction
  const zerosPostDecimal = String(maxDecimalFactor).length - 1 - String(fraction).length
  return `${sign}${full}.${'0'.repeat(zerosPostDecimal)}${fraction}`
}

/**
 * Parse human-readable ether denominations into wei `bigint` amounts.
 *
 * Execution-layer state uses wei everywhere; {@link Units.ether} and {@link Units.gwei} are the
 * usual entry points when converting user-facing amounts before building transactions or accounts.
 */
export class Units {
  static validateInput(amount: number | bigint): void {
    if (typeof amount === 'number' && !Number.isInteger(amount)) {
      throw EthereumJSErrorWithoutCode('Input must be an integer number')
    }
    if (BigInt(amount) < 0) {
      throw EthereumJSErrorWithoutCode('Input must be a positive number')
    }
  }

  /**
   * Convert ether units to wei.
   *
   * @throws If `amount` is negative or a non-integer number
   */
  static ether(amount: number | bigint): bigint {
    Units.validateInput(amount)
    return BigInt(amount) * ETHER_TO_WEI
  }

  /**
   * Convert gwei units to wei.
   *
   * @throws If `amount` is negative or a non-integer number
   */
  static gwei(amount: number | bigint): bigint {
    Units.validateInput(amount)
    return BigInt(amount) * GWEI_TO_WEI
  }
}
