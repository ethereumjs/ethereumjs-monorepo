import { createBlockHeader } from '@ethereumjs/block'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { RLP } from '@ethereumjs/rlp'
import { FlatStateManager, MerkleStateManager } from '@ethereumjs/statemanager'
import { balSimpleJSON } from '@ethereumjs/testdata'
import type { BALJSONBlockAccessList } from '@ethereumjs/util'
import { createAddressFromString, hashBlockAccessListRLP, hexToBigInt } from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { DeterministicIntentEngine } from '../src/ai/deterministicEngine.ts'
import { ethyKeccak256 } from '../src/crypto/keccak.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import { setPhase } from '../src/spine/createSpine.ts'
import {
  applyBlockBal,
  pushBalWindow,
  tryEnterBalCatchUp,
  tryEnterHeadFollowing,
} from '../src/sync/balSync.ts'

describe('[Ethy/Sync]: BAL window and head phase', () => {
  it('pushBalWindow keeps full JSON on newest entry only', () => {
    const spine = createSpine('sepolia', 11155111n)
    const bal = balSimpleJSON as BALJSONBlockAccessList
    pushBalWindow(spine, 100n, bal)
    pushBalWindow(spine, 101n, bal)
    assert.equal(spine.balWindow.length, 2)
    assert.equal(spine.balWindow[0]?.blockNumber, 101n)
    assert.isDefined(spine.balWindow[0]?.balJson)
    assert.isUndefined(spine.balWindow[1]?.balJson)
  })

  it('tryEnterBalCatchUp when buckets and code queues are done', () => {
    const spine = createSpine('sepolia', 11155111n)
    setPhase(spine, 'SNAP_SYNCING')
    spine.pivotBlockNumber = 100n
    for (const b of spine.snapBuckets) b.status = 'done'
    const entered = tryEnterHeadFollowing(spine, undefined, {
      pendingDone: () => true,
    } as never)
    assert.equal(entered, true)
    assert.equal(spine.phase, 'HEAD_FOLLOWING')
    assert.equal(spine.capabilities.state.status, 'ready')

    spine.pivotBlockNumber = 100n
    setPhase(spine, 'SNAP_SYNCING')
    for (const b of spine.snapBuckets) b.status = 'done'
    const catchUp = tryEnterBalCatchUp(spine, undefined, { pendingDone: () => true } as never, 125n)
    assert.equal(catchUp, true)
    assert.equal(spine.phase, 'BAL_CATCHUP')
    assert.equal(spine.balCatchUp?.total, 25)
    assert.equal(spine.capabilities.state.status, 'partial')
  })

  it('flat and merkle stay aligned after shared consumeBAL oracle', async () => {
    const bal = balSimpleJSON.filter(
      (entry) =>
        entry.balanceChanges.length > 0 ||
        entry.storageChanges.length > 0 ||
        entry.nonceChanges.length > 0,
    ) as BALJSONBlockAccessList
    const flat = new FlatStateManager()
    const merkle = new MerkleStateManager()
    await flat.consumeBAL(bal)
    await merkle.consumeBAL(bal)
    const balanceAddr = createAddressFromString('0x2adc25665018aa1fe0e6bc666dac8fc2697ff9ba')
    const flatAcc = await flat.getAccount(balanceAddr)
    const merkleAcc = await merkle.getAccount(balanceAddr)
    assert.isDefined(flatAcc)
    assert.isDefined(merkleAcc)
    assert.equal(flatAcc!.balance, merkleAcc!.balance)
    assert.equal(flatAcc!.balance, hexToBigInt('0x01ec30'))
  })

  it('/bal works when head capability is ready', async () => {
    const spine = createSpine('sepolia', 11155111n)
    setPhase(spine, 'HEAD_FOLLOWING')
    pushBalWindow(spine, 200n, balSimpleJSON as BALJSONBlockAccessList)
    const engine = new DeterministicIntentEngine({ stateManager: new FlatStateManager() })
    const r = await engine.handle({ text: '/bal', spine })
    assert.equal(r.widget.kind, 'table')
  })
})

describe('[Ethy/Sync]: malformed BAL from a peer', () => {
  it('applyBlockBal reports an error instead of throwing on a malformed, hash-matching BAL', async () => {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
    // The BAL is malformed (an account that is not a 6-list), but the peer also supplies the header,
    // so it commits to this BAL's own hash and the hash check passes. Decoding the BAL then throws;
    // applyBlockBal must report the failure rather than reject, since a caller reaches it through
    // `void finalizeBlockBundle(...)` and an unhandled rejection would exit the process.
    const balRlp = RLP.encode([[Uint8Array.from([1])]])
    const blockAccessListHash = hashBlockAccessListRLP(balRlp, ethyKeccak256)
    const header = createBlockHeader(
      {
        number: 100n,
        gasLimit: 30_000_000n,
        timestamp: 2_000_000_000n,
        baseFeePerGas: 7n,
        blockAccessListHash,
        slotNumber: 5n,
      },
      { common },
    )
    const stateManager = new FlatStateManager()
    const result = await applyBlockBal(
      stateManager,
      header.serialize(),
      balRlp,
      Mainnet,
      'amsterdam',
    )
    assert.equal(result.ok, false)
    assert.equal(result.applied, false)
  })
})
