import { createBlock } from '@ethereumjs/block'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createEOACode7702Tx, createLegacyTx } from '@ethereumjs/tx'
import {
  Account,
  bigIntToBytes,
  bytesToHex,
  concatBytes,
  createAddressFromPrivateKey,
  createAddressFromString,
  createZeroAddress,
  eoaCode7702SignAuthorization,
  equalsBytes,
  generateAddress,
  hexToBytes,
  setLengthLeft,
} from '@ethereumjs/util'
import { assert, describe, it } from 'vitest'

import { buildBlock, createVM, runBlock } from '../../../src/index.ts'

import type { Block } from '@ethereumjs/block'
import type { AfterBlockEvent } from '../../../src/types.ts'

const common = new Common({ chain: Mainnet, hardfork: Hardfork.Amsterdam })
const senderKey = hexToBytes(`0x${'20'.repeat(32)}`)
const sender = createAddressFromPrivateKey(senderKey)
const recipient = createZeroAddress()

async function fundSender(vm: Awaited<ReturnType<typeof createVM>>) {
  await vm.stateManager.putAccount(sender, new Account(0n, BigInt(1e18)))
}

function createTransferBlock() {
  const parentBlock = createBlock(
    { header: { number: 1n } },
    { common, skipConsensusFormatValidation: true },
  )
  const tx = createLegacyTx({
    gasLimit: 21000n,
    gasPrice: 10n,
    value: 1n,
    to: recipient,
  }).sign(senderKey)

  return createBlock(
    {
      header: { number: 2n, gasLimit: 30_000_000n, baseFeePerGas: 1n },
      transactions: [tx],
    },
    {
      common,
      skipConsensusFormatValidation: true,
      calcDifficultyFromHeader: parentBlock.header,
    },
  )
}

describe('[VM/EIP-7928]: block Level Access Lists', () => {
  it('runBlock(generate: true) sets blockAccessListHash on the returned block', async () => {
    const vm = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm)

    let afterBlock: AfterBlockEvent | undefined
    vm.events.once('afterBlock', (event) => {
      afterBlock = event
    })

    const result = await runBlock(vm, {
      block: createTransferBlock(),
      generate: true,
      skipBlockValidation: true,
    })

    assert.isDefined(result.blockLevelAccessList)
    assert.isDefined(afterBlock)
    assert.isDefined(afterBlock!.block.header.blockAccessListHash)
    assert.isTrue(
      equalsBytes(
        afterBlock!.block.header.blockAccessListHash!,
        result.blockLevelAccessList!.hash(),
      ),
    )
    assert.isAbove(result.blockLevelAccessList!.toJSON().length, 0)
  })

  it('runBlock() rejects a wrong non-zero blockAccessListHash without a provided BAL', async () => {
    const vm = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm)

    let sealedBlock: Block | undefined
    vm.events.once('afterBlock', (event) => {
      sealedBlock = event.block
    })

    await runBlock(vm, {
      block: createTransferBlock(),
      generate: true,
      skipBlockValidation: true,
    })

    assert.isDefined(sealedBlock)
    const wrongBalHash = new Uint8Array(sealedBlock!.header.blockAccessListHash!)
    wrongBalHash[0] ^= 0xff
    assert.isFalse(
      wrongBalHash.every((byte) => byte === 0),
      'corrupted BAL hash must be non-zero',
    )

    const badBalBlock = createBlock(
      {
        header: {
          ...sealedBlock!.header,
          blockAccessListHash: wrongBalHash,
        },
        transactions: [...sealedBlock!.transactions],
      },
      { common, skipConsensusFormatValidation: true },
    )

    const vm2 = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm2)

    try {
      await runBlock(vm2, { block: badBalBlock, skipBlockValidation: true })
      assert.fail('expected invalid block access list hash')
    } catch (e: unknown) {
      assert.match((e as Error).message, /invalid block access list hash/)
    }
  })

  it('runBlock() accepts a matching blockAccessListHash without a provided BAL', async () => {
    const vm = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm)

    let sealedBlock: Block | undefined
    vm.events.once('afterBlock', (event) => {
      sealedBlock = event.block
    })

    await runBlock(vm, {
      block: createTransferBlock(),
      generate: true,
      skipBlockValidation: true,
    })

    assert.isDefined(sealedBlock)
    assert.isDefined(sealedBlock!.header.blockAccessListHash)
    assert.isFalse(
      sealedBlock!.header.blockAccessListHash!.every((byte) => byte === 0),
      'sealed BAL hash should be non-zero for a real transfer',
    )

    const vm2 = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm2)

    await runBlock(vm2, {
      block: sealedBlock!,
      skipBlockValidation: true,
    })
  })

  it('runBlock validates a provided blockAccessList against execution', async () => {
    const vm = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm)

    let sealedBlock: Block | undefined
    vm.events.once('afterBlock', (event) => {
      sealedBlock = event.block
    })

    const generated = await runBlock(vm, {
      block: createTransferBlock(),
      generate: true,
      skipBlockValidation: true,
    })

    assert.isDefined(sealedBlock)
    assert.isDefined(generated.blockLevelAccessList)

    const vm2 = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm2)

    await runBlock(vm2, {
      block: sealedBlock!,
      blockAccessList: generated.blockLevelAccessList!.toJSON(),
      skipBlockValidation: true,
    })

    assert.isTrue(
      equalsBytes(sealedBlock!.header.blockAccessListHash!, generated.blockLevelAccessList!.hash()),
    )
    assert.equal(
      bytesToHex(sealedBlock!.header.blockAccessListHash!),
      bytesToHex(generated.blockLevelAccessList!.hash()),
    )
  })

  it('CREATE OOG on new-account state gas still records the created address in BAL', async () => {
    const vm = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm)

    const factory = createAddressFromString(`0x${'11'.repeat(20)}`)
    const created = createAddressFromString(
      bytesToHex(generateAddress(factory.bytes, bigIntToBytes(1n))),
    )
    // PUSH1 0 PUSH1 0 PUSH1 0 CREATE STOP
    await vm.stateManager.putAccount(factory, new Account(1n, 0n))
    await vm.stateManager.putCode(factory, hexToBytes('0x600060006000f000'))

    const intrinsic = common.param('txGas') + common.param('txRecipientAccessGas')
    const na = common.param('stateBytesPerNewAccount') * common.param('costPerStateByte')
    // CREATE regular costs (~11k + pushes) fit; new-account state gas does not.
    const gasLimit = intrinsic + 50_000n
    assert.isTrue(gasLimit < intrinsic + na)

    const parentBlock = createBlock(
      { header: { number: 1n } },
      { common, skipConsensusFormatValidation: true },
    )
    const tx = createLegacyTx({ to: factory, gasLimit, gasPrice: 10n }).sign(senderKey)
    const block = createBlock(
      {
        header: { number: 2n, gasLimit: 30_000_000n, baseFeePerGas: 1n },
        transactions: [tx],
      },
      {
        common,
        skipConsensusFormatValidation: true,
        calcDifficultyFromHeader: parentBlock.header,
      },
    )

    const result = await runBlock(vm, { block, generate: true, skipBlockValidation: true })
    const addresses = result.blockLevelAccessList!.toJSON().map((entry) => entry.address)
    assert.isTrue(addresses.includes(created.toString()))
  })

  it('value CALL OOG before target access does not record the call target in BAL', async () => {
    const vm = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm)

    const caller = createAddressFromString(`0x${'44'.repeat(20)}`)
    const target = createAddressFromString(`0x${'55'.repeat(20)}`)
    await vm.stateManager.putAccount(caller, new Account(1n, 0n))
    // PUSH1 1 PUSH1 0 PUSH1 0 PUSH20 target GAS CALL STOP — value=1, gas=0 (OOG before target)
    await vm.stateManager.putCode(
      caller,
      concatBytes(
        hexToBytes('0x6001'),
        hexToBytes('0x6000'),
        hexToBytes('0x6000'),
        hexToBytes('0x73'),
        target.bytes,
        hexToBytes('0x5a'),
        hexToBytes('0xf1'),
        hexToBytes('0x00'),
      ),
    )

    const parentBlock = createBlock(
      { header: { number: 1n } },
      { common, skipConsensusFormatValidation: true },
    )
    const tx = createLegacyTx({ to: caller, gasLimit: 100_000n, gasPrice: 10n }).sign(senderKey)
    const block = createBlock(
      {
        header: { number: 2n, gasLimit: 30_000_000n, baseFeePerGas: 1n },
        transactions: [tx],
      },
      {
        common,
        skipConsensusFormatValidation: true,
        calcDifficultyFromHeader: parentBlock.header,
      },
    )

    const result = await runBlock(vm, { block, generate: true, skipBlockValidation: true })
    const addresses = result.blockLevelAccessList!.toJSON().map((entry) => entry.address)
    assert.isTrue(addresses.includes(caller.toString()))
    assert.isFalse(addresses.includes(target.toString()))
  })

  it('7702 top-frame delegation OOG records the recipient and not the delegation target', async () => {
    const vm = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm)

    const target = createAddressFromString(`0x${'aa'.repeat(20)}`)
    const delegatedTo = createAddressFromString(`0x${'bb'.repeat(20)}`)
    await vm.stateManager.putAccount(target, new Account(1n, 0n))
    await vm.stateManager.putCode(target, concatBytes(hexToBytes('0xef0100'), delegatedTo.bytes))
    await vm.stateManager.putAccount(delegatedTo, new Account(1n, 0n))
    await vm.stateManager.putCode(delegatedTo, hexToBytes('0x00'))

    const intrinsic = common.param('txGas') + common.param('txRecipientAccessGas')
    const cold = common.param('coldaccountaccessGas')
    const parentBlock = createBlock(
      { header: { number: 1n } },
      { common, skipConsensusFormatValidation: true },
    )
    const tx = createLegacyTx({
      to: target,
      gasLimit: intrinsic + cold - 1n,
      gasPrice: 10n,
    }).sign(senderKey)
    const block = createBlock(
      {
        header: { number: 2n, gasLimit: 30_000_000n, baseFeePerGas: 1n },
        transactions: [tx],
      },
      {
        common,
        skipConsensusFormatValidation: true,
        calcDifficultyFromHeader: parentBlock.header,
      },
    )

    const result = await runBlock(vm, { block, generate: true, skipBlockValidation: true })
    const addresses = result.blockLevelAccessList!.toJSON().map((entry) => entry.address)
    assert.isTrue(addresses.includes(target.toString()))
    assert.isFalse(addresses.includes(delegatedTo.toString()))
  })

  it('7702 authorization rolled back on prep OOG keeps the authority but drops its changes', async () => {
    const vm = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm)

    // First authority clears an existing delegation and succeeds (nonce bump + code write).
    const authKey = hexToBytes(`0x${'30'.repeat(32)}`)
    const authority = createAddressFromPrivateKey(authKey)
    const delegation = concatBytes(hexToBytes('0xef0100'), recipient.bytes)
    await vm.stateManager.putAccount(authority, new Account(0n, 1n))
    await vm.stateManager.putCode(authority, delegation)
    // Second authority runs out of gas on its ACCOUNT_WRITE, rolling back the whole auth layer.
    const authKey2 = hexToBytes(`0x${'31'.repeat(32)}`)
    await vm.stateManager.putAccount(createAddressFromPrivateKey(authKey2), new Account(0n, 1n))

    const intrinsic =
      common.param('txGas') +
      common.param('txRecipientAccessGas') +
      2n * common.param('perAuthBaseGas')
    const zero = `0x${'00'.repeat(20)}` as const
    const tx = createEOACode7702Tx(
      {
        to: recipient,
        gasLimit: intrinsic + common.param('accountWriteGas'),
        maxFeePerGas: 10n,
        maxPriorityFeePerGas: 10n,
        authorizationList: [
          eoaCode7702SignAuthorization({ chainId: '0x00', address: zero, nonce: '0x00' }, authKey),
          eoaCode7702SignAuthorization({ chainId: '0x00', address: zero, nonce: '0x00' }, authKey2),
        ],
      },
      { common },
    ).sign(senderKey)

    const parentBlock = createBlock(
      { header: { number: 1n } },
      { common, skipConsensusFormatValidation: true },
    )
    const block = createBlock(
      {
        header: { number: 2n, gasLimit: 30_000_000n, baseFeePerGas: 1n },
        transactions: [tx],
      },
      {
        common,
        skipConsensusFormatValidation: true,
        calcDifficultyFromHeader: parentBlock.header,
      },
    )

    const result = await runBlock(vm, { block, generate: true, skipBlockValidation: true })
    assert.isDefined(result.results[0].execResult.exceptionError)
    const entry = result
      .blockLevelAccessList!.toJSON()
      .find((e) => e.address === authority.toString())
    assert.isDefined(entry, 'authority stays in the BAL')
    assert.deepEqual(entry!.nonceChanges, [])
    assert.deepEqual(entry!.codeChanges, [])
    assert.equal((await vm.stateManager.getAccount(authority))!.nonce, 0n)
    assert.isTrue(equalsBytes(await vm.stateManager.getCode(authority), delegation))
  })

  it('buildBlock() writes blockAccessListHash and slotNumber', async () => {
    const vm = await createVM({ common, preinstallSystemContracts: true })
    await fundSender(vm)

    const parentBlock = createBlock(
      { header: { number: 1n, gasLimit: 30_000_000n } },
      { common, skipConsensusFormatValidation: true },
    )

    const blockBuilder = await buildBlock(vm, {
      parentBlock,
      headerData: { number: 2n, gasLimit: 30_000_000n, baseFeePerGas: 1n },
      blockOpts: {
        skipConsensusFormatValidation: true,
        freeze: false,
        putBlockIntoBlockchain: false,
        calcDifficultyFromHeader: parentBlock.header,
      },
    })

    const tx = createLegacyTx(
      { gasLimit: 300_000n, gasPrice: 10n, value: 1n, to: recipient },
      { common },
    ).sign(senderKey)
    await blockBuilder.addTransaction(tx)
    const { block, blockLevelAccessList } = await blockBuilder.build()

    assert.isDefined(block.header.blockAccessListHash)
    assert.isDefined(blockLevelAccessList)
    assert.isTrue(equalsBytes(block.header.blockAccessListHash!, blockLevelAccessList!.hash()))
    assert.strictEqual(block.header.slotNumber, (parentBlock.header.slotNumber ?? 0n) + 1n)
    assert.isAbove(blockLevelAccessList!.toJSON().length, 0)
  })
})
