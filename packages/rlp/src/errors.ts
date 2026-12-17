/** String-keyed metadata values on {@link EthereumJSError.type} (includes at least `code`). */
export type EthereumJSErrorMetaData = Record<string, string | number | null>
/** JSON-friendly error snapshot from {@link EthereumJSError.toObject}. */
export type EthereumJSErrorObject = {
  message: string
  stack: string
  className: string
  type: EthereumJSErrorMetaData
}

// In order to update all our errors to use `EthereumJSError`, temporarily include the
// unset error code. All errors throwing this code should be updated to use the relevant
// error code.
/** `code` used by {@link EthereumJSErrorWithoutCode} until callers pass an explicit code. */
export const DEFAULT_ERROR_CODE = 'ETHEREUMJS_DEFAULT_ERROR_CODE'

/**
 * `Error` subclass with structured `type` metadata (at least a `code` string).
 *
 * Message defaults to `type.code` when omitted.
 */
export class EthereumJSError<T extends { code: string }> extends Error {
  type: T
  constructor(type: T, message?: string, stack?: string) {
    super(message ?? type.code)
    this.type = type
    if (stack !== undefined) this.stack = stack
  }

  /** Shallow copy of `type` for handlers that should not mutate the error. */
  getMetadata(): EthereumJSErrorMetaData {
    return this.type
  }

  /** Flatten message, stack, constructor name, and metadata for logs or IPC. */
  toObject(): EthereumJSErrorObject {
    return {
      type: this.getMetadata(),
      message: this.message ?? '',
      stack: this.stack ?? '',
      className: this.constructor.name,
    }
  }
}

/**
 * Build an {@link EthereumJSError} with {@link DEFAULT_ERROR_CODE} (legacy RLP throws).
 *
 * @deprecated Use `new EthereumJSError({ code: '…' }, message)` with a stable code.
 */
export function EthereumJSErrorWithoutCode(message?: string, stack?: string) {
  return new EthereumJSError({ code: DEFAULT_ERROR_CODE }, message, stack)
}
