[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / revertBalUndo

# Function: revertBalUndo()

> **revertBalUndo**(`frame`, `stateManager`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/balUndo.ts:136](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L136)

Restore a frame produced by [captureBalUndo](captureBalUndo.md).

Keys in `frame.unresolved` are left untouched. State manager errors propagate; a
partially applied revert must be treated as failed.

## Parameters

### frame

[`BalUndoFrame`](../type-aliases/BalUndoFrame.md)

### stateManager

[`BalUndoStateManager`](../type-aliases/BalUndoStateManager.md)

## Returns

`Promise`\<`void`\>
