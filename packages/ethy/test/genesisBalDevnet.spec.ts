import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { Common } from '@ethereumjs/common'
import { genPrivateKey, pk2id } from '@ethereumjs/devp2p'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import { createFeeMarket1559Tx, createLegacyTx } from '@ethereumjs/tx'
import {
  bytesToHex,
  bytesToUnprefixedHex,
  createAddressFromString,
  hexToBytes,
} from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { assert, describe, it } from 'vitest'

import { ethyKeccak256, initEthyKeccak } from '../src/crypto/keccak.ts'
import { DEV_ACCOUNT_1, DEV_PRIVATE_KEY_0 } from '../src/dev/devGenesis.ts'
import { resolveDevNetwork } from '../src/net/networkConfig.ts'
import { startPeerCoordinator } from '../src/net/peerCoordinator.ts'
import { peerIdToBytes } from '../src/net/pivotHeader.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import { createSpine } from '../src/spine/createSpine.ts'
import type { EthySpine } from '../src/spine/types.ts'

function writeNodeKey(dir: string, key: Uint8Array): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'node-key.txt'), `${bytesToUnprefixedHex(key)}\n`, {
    mode: 0o600,
  })
}

function nodeIdHex(key: Uint8Array): string {
  return bytesToUnprefixedHex(pk2id(secp256k1.getPublicKey(key, false)))
}

async function pollUntil(
  label: string,
  fn: () => boolean,
  spine?: EthySpine,
  timeoutMs = 10_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fn()) return
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  const tail =
    spine?.diagnosticRingBuffer
      .slice(-6)
      .map((e) => e.message)
      .join(' | ') ?? ''
  throw new Error(
    `timeout: ${label} phase=${spine?.phase} verified=${spine?.lastVerifiedBlockNumber} ${tail}`,
  )
}

describe('[Ethy/WP-23a]: genesis-bal devnet loopback', () => {
  it.skip('dev producer, genesis-bal follower, and partial ETHY custody', async () => {
    await initEthyKeccak()
    const resolved = await resolveDevNetwork()
    const common = new Common({
      chain: resolved.chain,
      hardfork: resolved.hardfork,
      customCrypto: { keccak256: ethyKeccak256 },
    })
    const genesisHash = resolved.genesisHash.startsWith('0x')
      ? resolved.genesisHash
      : `0x${resolved.genesisHash}`

    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-dev-a-'))
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-dev-b-'))
    const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'ethy-dev-c-'))
    const keyA = genPrivateKey()
    const keyB = genPrivateKey()
    const keyC = genPrivateKey()
    writeNodeKey(dirA, keyA)
    writeNodeKey(dirB, keyB)
    writeNodeKey(dirC, keyC)
    const idA = nodeIdHex(keyA)
    const idB = nodeIdHex(keyB)
    const BASE = 35_300

    const spineA = createSpine(resolved.slug, resolved.chainId)
    spineA.clStatus = 'p2p_only'
    spineA.clStatusReason = 'Local --dev single-authority producer (untrusted; testing only)'

    const snapA = SnapPivotStore.open({
      dataDir: dirA,
      network: resolved.slug,
      chainId: resolved.chainId,
      genesisHash,
      enabled: true,
    })

    let handleA: Awaited<ReturnType<typeof startPeerCoordinator>> | undefined
    let handleB: Awaited<ReturnType<typeof startPeerCoordinator>> | undefined
    let handleC: Awaited<ReturnType<typeof startPeerCoordinator>> | undefined
    let stateB: ReturnType<typeof createFlatStateManager> | undefined

    try {
      handleA = await startPeerCoordinator({
        spine: spineA,
        stateManager: createFlatStateManager({ common, maxResidentAccounts: 20_000 }),
        network: resolved.slug,
        dataDir: dirA,
        fresh: true,
        inProcess: true,
        shouldFindNeighbours: false,
        goodCitizen: false,
        listenPort: BASE,
        snapStore: snapA,
        snapBootstrap: false,
        custodyCount: 16,
        resolvedNetwork: resolved,
        devMode: true,
        devBlockTimeSec: 0,
        custodyFastOnboard: false,
      })

      await pollUntil('A genesis pivot', () => spineA.pivotBlockNumber === 0n, spineA)

      const priv = hexToBytes(DEV_PRIVATE_KEY_0)
      const tx1 = createLegacyTx(
        {
          to: DEV_ACCOUNT_1,
          value: 1_000_000_000_000_000n,
          gasLimit: 21_000n,
          gasPrice: 1_000_000_000n,
          nonce: 0n,
        },
        { common },
      ).sign(priv)
      const out1 = await handleA.submitRawTransaction(bytesToHex(tx1.serialize()))
      assert.ok(!('error' in out1))

      const deployBytecode = hexToBytes(
        '0x6080604052348015600f57600080fd5b50602480601d6000396000f3fe60426000555060006000a000005500',
      )
      const tx2 = createFeeMarket1559Tx(
        {
          gasLimit: 600_000n,
          maxFeePerGas: 2_000_000_000n,
          maxPriorityFeePerGas: 1_000_000_000n,
          nonce: 1n,
          data: deployBytecode,
        },
        { common },
      ).sign(priv)
      const out2 = await handleA.submitRawTransaction(bytesToHex(tx2.serialize()))
      assert.ok(!('error' in out2))

      assert.isDefined(handleA.sealDevBlock)
      for (let i = 0; i < 5; i++) {
        await handleA.sealDevBlock!()
      }

      await pollUntil('A verified head', () => (spineA.lastVerifiedBlockNumber ?? 0n) >= 3n, spineA)
      await pollUntil('A servable blocks', () => (spineA.serving?.blocksStored ?? 0) >= 1, spineA)

      assert.strictEqual(spineA.clStatus, 'p2p_only')
      assert.match(spineA.clStatusReason ?? '', /single-authority producer/i)

      const spineB = createSpine(resolved.slug, resolved.chainId)
      stateB = createFlatStateManager({ common, maxResidentAccounts: 20_000 })
      const snapB = SnapPivotStore.open({
        dataDir: dirB,
        network: resolved.slug,
        chainId: resolved.chainId,
        genesisHash,
        enabled: true,
      })

      handleB = await startPeerCoordinator({
        spine: spineB,
        stateManager: stateB,
        network: resolved.slug,
        dataDir: dirB,
        fresh: true,
        inProcess: true,
        shouldFindNeighbours: false,
        goodCitizen: false,
        listenPort: BASE + 1,
        snapStore: snapB,
        snapBootstrap: false,
        custodyCount: 16,
        resolvedNetwork: resolved,
        dial: {
          id: peerIdToBytes(idA),
          address: '127.0.0.1',
          udpPort: BASE,
          tcpPort: BASE,
        },
        custodyFastOnboard: false,
      })

      await pollUntil('B peer head', () => (spineB.bestPeerHead ?? 0n) >= 3n, spineB)
      await pollUntil(
        'B BAL catch-up',
        () => (spineB.lastVerifiedBlockNumber ?? 0n) >= 3n,
        spineB,
        20_000,
      )
      assert.ok(
        spineB.phase === 'HEAD_FOLLOWING' || spineB.phase === 'BAL_CATCHUP',
        `unexpected B phase ${spineB.phase}`,
      )

      const acct = await stateB.getAccount(createAddressFromString(DEV_ACCOUNT_1))
      assert.ok(acct !== undefined && acct.balance > 0n, 'B should hold post-transfer balance')

      const spineC = createSpine(resolved.slug, resolved.chainId)
      const snapC = SnapPivotStore.open({
        dataDir: dirC,
        network: resolved.slug,
        chainId: resolved.chainId,
        genesisHash,
        enabled: true,
      })

      handleC = await startPeerCoordinator({
        spine: spineC,
        stateManager: createFlatStateManager({ common, maxResidentAccounts: 20_000 }),
        network: resolved.slug,
        dataDir: dirC,
        fresh: true,
        inProcess: true,
        shouldFindNeighbours: false,
        goodCitizen: true,
        listenPort: BASE + 2,
        snapStore: snapC,
        snapBootstrap: false,
        custodyCount: 2,
        resolvedNetwork: resolved,
        connectEnodeUrls: [],
        dial: {
          id: peerIdToBytes(idB),
          address: '127.0.0.1',
          udpPort: BASE + 1,
          tcpPort: BASE + 1,
        },
        custodyFastOnboard: false,
      })

      await pollUntil(
        'C ETHY custody',
        () => {
          const ethy = spineC.syncTransport === 'ethy'
          const buckets = spineC.custodyBuckets?.length === 2
          const progressed = (spineC.lastVerifiedBlockNumber ?? 0n) > 0n
          return ethy && buckets && progressed
        },
        spineC,
        20_000,
      )
    } finally {
      handleC?.stop()
      handleB?.stop()
      handleA?.stop()
      fs.rmSync(dirA, { recursive: true, force: true })
      fs.rmSync(dirB, { recursive: true, force: true })
      fs.rmSync(dirC, { recursive: true, force: true })
    }
  }, 60_000)
})
