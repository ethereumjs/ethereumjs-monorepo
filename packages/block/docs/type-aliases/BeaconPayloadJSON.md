[**@ethereumjs/block**](../README.md)

***

[@ethereumjs/block](../README.md) / BeaconPayloadJSON

# Type Alias: BeaconPayloadJSON

> **BeaconPayloadJSON** = `object`

Defined in: [from-beacon-payload.ts:15](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L15)

Beacon REST `execution_payload` object (snake_case field names).

## Properties

### base\_fee\_per\_gas

> **base\_fee\_per\_gas**: `NumericString`

Defined in: [from-beacon-payload.ts:27](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L27)

***

### blob\_gas\_used?

> `optional` **blob\_gas\_used?**: `NumericString`

Defined in: [from-beacon-payload.ts:31](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L31)

***

### block\_access\_list\_hash?

> `optional` **block\_access\_list\_hash?**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:35](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L35)

***

### block\_hash

> **block\_hash**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:28](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L28)

***

### block\_number

> **block\_number**: `NumericString`

Defined in: [from-beacon-payload.ts:22](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L22)

***

### excess\_blob\_gas?

> `optional` **excess\_blob\_gas?**: `NumericString`

Defined in: [from-beacon-payload.ts:32](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L32)

***

### extra\_data

> **extra\_data**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:26](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L26)

***

### fee\_recipient

> **fee\_recipient**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:17](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L17)

***

### gas\_limit

> **gas\_limit**: `NumericString`

Defined in: [from-beacon-payload.ts:23](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L23)

***

### gas\_used

> **gas\_used**: `NumericString`

Defined in: [from-beacon-payload.ts:24](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L24)

***

### logs\_bloom

> **logs\_bloom**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:20](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L20)

***

### parent\_beacon\_block\_root?

> `optional` **parent\_beacon\_block\_root?**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:33](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L33)

***

### parent\_hash

> **parent\_hash**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:16](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L16)

***

### prev\_randao

> **prev\_randao**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:21](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L21)

***

### receipts\_root

> **receipts\_root**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:19](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L19)

***

### requests\_hash?

> `optional` **requests\_hash?**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:34](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L34)

***

### slot\_number?

> `optional` **slot\_number?**: `NumericString`

Defined in: [from-beacon-payload.ts:36](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L36)

***

### state\_root

> **state\_root**: `PrefixedHexString`

Defined in: [from-beacon-payload.ts:18](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L18)

***

### timestamp

> **timestamp**: `NumericString`

Defined in: [from-beacon-payload.ts:25](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L25)

***

### transactions

> **transactions**: `PrefixedHexString`[]

Defined in: [from-beacon-payload.ts:29](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L29)

***

### withdrawals?

> `optional` **withdrawals?**: `BeaconWithdrawal`[]

Defined in: [from-beacon-payload.ts:30](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/block/src/from-beacon-payload.ts#L30)
