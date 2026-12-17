[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / captureBalUndo

# Function: captureBalUndo()

> **captureBalUndo**(`bal`, `stateManager`, `_keccak256?`): `Promise`\<[`BalUndoFrame`](../type-aliases/BalUndoFrame.md)\>

Defined in: [packages/statemanager/src/balUndo.ts:71](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L71)

Snapshot pre-mutation account and storage values for every key touched by `bal`.

Contract code is content-addressed by `codeHash`, so restoring `prev.codeHash`
restores prior bytecode without copying code blobs into the undo frame.

A failed read is never recorded as "account absent" or "slot empty", since reverting
such a frame would delete the account or zero the slot. A `StateMissUnavailableError`
(pre-state not held locally) puts the key in `frame.unresolved`; any other read error
propagates to the caller.

## Parameters

### bal

`BALInput`

### stateManager

[`BalUndoStateManager`](../type-aliases/BalUndoStateManager.md)

### \_keccak256?

(`data`) => `Uint8Array`

Unused; accepted for call-site compatibility.

## Returns

`Promise`\<[`BalUndoFrame`](../type-aliases/BalUndoFrame.md)\>
