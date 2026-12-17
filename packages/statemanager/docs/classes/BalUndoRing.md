[**@ethereumjs/statemanager**](../README.md)

***

[@ethereumjs/statemanager](../README.md) / BalUndoRing

# Class: BalUndoRing

Defined in: [packages/statemanager/src/balUndo.ts:159](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L159)

Ring buffer of BAL undo frames for finality-window reorgs.

## Constructors

### Constructor

> **new BalUndoRing**(`maxFrames`): `BalUndoRing`

Defined in: [packages/statemanager/src/balUndo.ts:163](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L163)

#### Parameters

##### maxFrames

`number`

#### Returns

`BalUndoRing`

## Accessors

### depth

#### Get Signature

> **get** **depth**(): `number`

Defined in: [packages/statemanager/src/balUndo.ts:170](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L170)

##### Returns

`number`

## Methods

### capture()

> **capture**(`bal`, `stateManager`, `keccak256?`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/balUndo.ts:181](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L181)

#### Parameters

##### bal

`BALInput`

##### stateManager

[`BalUndoStateManager`](../type-aliases/BalUndoStateManager.md)

##### keccak256?

(`data`) => `Uint8Array`

#### Returns

`Promise`\<`void`\>

***

### clear()

> **clear**(): `void`

Defined in: [packages/statemanager/src/balUndo.ts:198](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L198)

#### Returns

`void`

***

### push()

> **push**(`frame`): `void`

Defined in: [packages/statemanager/src/balUndo.ts:174](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L174)

#### Parameters

##### frame

[`BalUndoFrame`](../type-aliases/BalUndoFrame.md)

#### Returns

`void`

***

### revertToDepth()

> **revertToDepth**(`keepDepth`, `stateManager`): `Promise`\<`void`\>

Defined in: [packages/statemanager/src/balUndo.ts:189](https://github.com/ethereumjs/ethereumjs-monorepo/blob/master/packages/statemanager/src/balUndo.ts#L189)

#### Parameters

##### keepDepth

`number`

##### stateManager

[`BalUndoStateManager`](../type-aliases/BalUndoStateManager.md)

#### Returns

`Promise`\<`void`\>
