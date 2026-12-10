import { createTxFromRLP } from '@ethereumjs/tx'
import { EthereumJSErrorWithoutCode, equalsBytes } from '@ethereumjs/util'
import { buildBlock } from '@ethereumjs/vm'

import { ethyKeccak256 } from '../crypto/keccak.ts'

import {
  blockFromHeaderRlp,
  ethBodyRlpFromBlock,
  receiptsEth69RlpFromReceipts,
} from './blockWireEncoding.ts'

import type { Block } from '@ethereumjs/block'
import type { VM } from '@ethereumjs/vm'
import type { EthyTxPool } from '../txpool/pool.ts'

export type DevSealedBlock = {
  blockRlp: Uint8Array
  headerRlp: Uint8Array
  balRlp: Uint8Array
  receiptsEth69Rlp: Uint8Array
  bodyRlp: Uint8Array
}

export type DevBlockProducer = {
  start(): void
  stop(): void
  sealOnce(): Promise<void>
}

export function createDevBlockProducer(opts: {
  vm: VM
  pool: EthyTxPool
  blockTimeSec: number
  getParentBlock: () => Promise<Block>
  commitBlock: (sealed: DevSealedBlock) => Promise<void>
  onDropTx?: (message: string) => void
}): DevBlockProducer {
  let timer: ReturnType<typeof setInterval> | undefined
  let sealing = false

  const sealOnce = async (): Promise<void> => {
    if (sealing) return
    sealing = true
    try {
      const parentBlock = await opts.getParentBlock()
      const pending = opts.pool.takePendingRaw()
      const parentTs = parentBlock.header.timestamp
      const timestamp =
        opts.blockTimeSec === 0 ? parentTs + 1n : parentTs + BigInt(opts.blockTimeSec)
      const parentSlot = parentBlock.header.slotNumber ?? 0n
      const headerData: {
        number: bigint
        timestamp: bigint
        gasLimit: bigint
        slotNumber?: bigint
      } = {
        number: parentBlock.header.number + 1n,
        timestamp,
        gasLimit: parentBlock.header.gasLimit,
      }
      if (opts.vm.common.isActivatedEIP(7843)) {
        headerData.slotNumber = parentSlot + 1n
      }
      const builder = await buildBlock(opts.vm, {
        parentBlock,
        headerData,
        blockOpts: {
          putBlockIntoBlockchain: false,
          skipConsensusFormatValidation: true,
          freeze: false,
          calcDifficultyFromHeader: parentBlock.header,
        },
      })
      for (const raw of pending) {
        try {
          const tx = createTxFromRLP(raw, { common: opts.vm.common })
          await builder.addTransaction(tx)
        } catch (e: unknown) {
          opts.onDropTx?.((e as Error).message)
        }
      }
      const { block, blockLevelAccessList } = await builder.build()
      if (blockLevelAccessList === undefined) {
        throw EthereumJSErrorWithoutCode('dev seal: missing block access list under EIP-7928')
      }
      const balRlp = blockLevelAccessList.serialize()
      const headerBal = block.header.blockAccessListHash
      if (
        headerBal === undefined ||
        !equalsBytes(headerBal, blockLevelAccessList.hash(ethyKeccak256))
      ) {
        throw EthereumJSErrorWithoutCode('dev seal: header blockAccessListHash mismatch')
      }
      const receiptsEth69Rlp = receiptsEth69RlpFromReceipts(
        block.transactions,
        builder.transactionReceipts,
      )
      const bodyRlp = ethBodyRlpFromBlock(block)
      await opts.commitBlock({
        blockRlp: block.serialize(),
        headerRlp: block.header.serialize(),
        balRlp,
        receiptsEth69Rlp,
        bodyRlp,
      })
    } finally {
      sealing = false
    }
  }

  return {
    start() {
      if (opts.blockTimeSec <= 0 || timer !== undefined) return
      timer = setInterval(() => {
        void sealOnce()
      }, opts.blockTimeSec * 1000)
      timer.unref?.()
    },
    stop() {
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
    },
    sealOnce,
  }
}

export { blockFromHeaderRlp }
