/** Key/value record stored in a {@link DB}. */
export type DBObject = {
  [key: string]: string | string[] | number
}
/** Batch write or delete operation for a {@link DB}. */
export type BatchDBOp<
  TKey extends Uint8Array | string | number = Uint8Array,
  TValue extends Uint8Array | string | DBObject = Uint8Array,
> = PutBatch<TKey, TValue> | DelBatch<TKey>

/** Supported key encodings for {@link DB} implementations. */
export type KeyEncoding = (typeof KeyEncoding)[keyof typeof KeyEncoding]

/** Supported key encodings for {@link DB} implementations. */
export const KeyEncoding = {
  String: 'string',
  Bytes: 'view',
  Number: 'number',
} as const

/** Supported value encodings for {@link DB} implementations. */
export type ValueEncoding = (typeof ValueEncoding)[keyof typeof ValueEncoding]

/** Supported value encodings for {@link DB} implementations. */
export const ValueEncoding = {
  String: 'string',
  Bytes: 'view',
  JSON: 'json',
} as const

/** Encoding options passed to {@link DB} get/put operations. */
export type EncodingOpts = {
  keyEncoding?: KeyEncoding
  valueEncoding?: ValueEncoding
}
/** Batch entry that inserts or updates a key. */
export interface PutBatch<
  TKey extends Uint8Array | string | number = Uint8Array,
  TValue extends Uint8Array | string | DBObject = Uint8Array,
> {
  type: 'put'
  key: TKey
  value: TValue
  opts?: EncodingOpts
}

/** Batch entry that deletes a key. */
export interface DelBatch<TKey extends Uint8Array | string | number = Uint8Array> {
  type: 'del'
  key: TKey
  opts?: EncodingOpts
}

/** Minimal async key/value database interface used across EthereumJS. */
export interface DB<
  TKey extends Uint8Array | string | number = Uint8Array,
  TValue extends Uint8Array | string | DBObject = Uint8Array,
> {
  /** Load a value by key, or `undefined` when missing. */
  get(key: TKey, opts?: EncodingOpts): Promise<TValue | undefined>

  /** Store a value under `key`. */
  put(key: TKey, val: TValue, opts?: EncodingOpts): Promise<void>

  /** Delete `key` if present. */
  del(key: TKey, opts?: EncodingOpts): Promise<void>

  /** Apply put/delete operations atomically when the backend supports it. */
  batch(opStack: BatchDBOp<TKey, TValue>[]): Promise<void>

  /** Shallow clone sharing the same underlying storage. */
  shallowCopy(): DB<TKey, TValue>

  /** Open the backend when required (no-op for in-memory implementations). */
  open(): Promise<void>
  // TODO - decide if we actually need open/close - it's not required for maps and Level automatically opens the DB when you instantiate it
}
