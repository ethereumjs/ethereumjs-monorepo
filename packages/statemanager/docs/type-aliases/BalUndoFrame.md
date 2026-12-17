[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / BalUndoFrame

# Type Alias: BalUndoFrame

> **BalUndoFrame** = `object`

Defined in: [packages/statemanager/src/balUndo.ts:29](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L29)

## Properties

### accounts

> **accounts**: [`BalAccountUndo`](BalAccountUndo.md)[]

Defined in: [packages/statemanager/src/balUndo.ts:30](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L30)

***

### storage

> **storage**: [`BalStorageUndo`](BalStorageUndo.md)[]

Defined in: [packages/statemanager/src/balUndo.ts:31](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L31)

***

### unresolved?

> `optional` **unresolved?**: [`BalUnresolvedUndo`](BalUnresolvedUndo.md)

Defined in: [packages/statemanager/src/balUndo.ts:37](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L37)

Keys that could not be snapshotted because the read threw `StateMissUnavailableError`.
[revertBalUndo](../functions/revertBalUndo.md) leaves them at their current value; callers tracking partial
state should evict them after a revert.
