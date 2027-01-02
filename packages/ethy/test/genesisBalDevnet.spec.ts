import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Common } from '@ethereumjs/common'
import { genPrivateKey, pk2id } from '@ethereumjs/devp2p'
import { createFlatStateManager } from '@ethereumjs/statemanager'
import { createFeeMarket1559Tx, createLegacyTx } from '@ethereumjs/tx'
import {
  bytesToBigInt,
  bytesToHex,
  bytesToUnprefixedHex,
  createAddressFromString,
  createContractAddress,
  hexToBytes,
} from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { assert, describe, it } from 'vitest'

import { ethyKeccak256, initEthyKeccak } from '../src/crypto/keccak.ts'
import { DEV_ACCOUNT_0, DEV_ACCOUNT_1, DEV_PRIVATE_KEY_0 } from '../src/dev/devGenesis.ts'
import { createEthySandbox } from '../src/evm/sandbox.ts'
import { resolveDevNetwork } from '../src/net/networkConfig.ts'
import { startPeerCoordinator } from '../src/net/peerCoordinator.ts'
import { peerIdToBytes } from '../src/net/pivotHeader.ts'
import { SnapPivotStore } from '../src/persist/snapStore.ts'
import { RpcBlockWindowStore } from '../src/rpc/blockWindowStore.ts'
import { createSpine } from '../src/spine/createSpine.ts'

import type { EthySpine } from '../src/spine/types.ts'

// Initcode: SSTORE(0, 0x42), LOG0(0, 0), CODECOPY + RETURN 11-byte runtime (SLOAD(0) -> RETURN 32B)
const DEPLOY_INITCODE =
  '0x604260005560006000a0600b6016600039600b6000f360005460005260206000f3' as const
const EXPECTED_RUNTIME_CODE = '0x60005460005260206000f3' as const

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
  timeoutMs = 15_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fn()) return
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  const tail =
    spine?.diagnosticRingBuffer
      .slice(-8)
      .map((e) => e.message)
      .join(' | ') ?? ''
  throw new Error(
    `timeout: ${label} phase=${spine?.phase} transport=${spine?.syncTransport} verified=${spine?.lastVerifiedBlockNumber} bestPeer=${spine?.bestPeerHead} ${tail}`,
  )
}

describe('[Ethy/WP-23a]: genesis-bal devnet loopback', () => {
  it('runs 3-node dev producer, zero-snap genesis-bal follower, and partial ETHY/0 custody joiner', async () => {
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

    try {
      // ── Node A: --dev single-authority producer (16/16 custody) ─────────────
      handleA = await startPeerCoordinator({
        spine: spineA,
        stateManager: createFlatStateManager({ common, maxResidentAccounts: 20_000 }),
        network: resolved.slug,
        dataDir: dirA,
        fresh: true,
        inProcess: true,
        shouldFindNeighbours: false,
        goodCitizen: true,
        listenPort: 0,
        nat: { mode: 'none' },
        snapStore: snapA,
        snapBootstrap: false,
        custodyCount: 16,
        resolvedNetwork: resolved,
        devMode: true,
        devBlockTimeSec: 0,
      })
      const portA = handleA.boundPorts!.tcpPort
      const udpPortA = handleA.boundPorts!.udpPort
      assert.isAbove(portA, 0)

      await pollUntil('A genesis pivot', () => spineA.pivotBlockNumber === 0n, spineA)

      const priv = hexToBytes(DEV_PRIVATE_KEY_0)
      const transferValue = 1_000_000_000_000_000n
      const tx1 = createLegacyTx(
        {
          to: DEV_ACCOUNT_1,
          value: transferValue,
          gasLimit: 21_000n,
          gasPrice: 1_000_000_000n,
          nonce: 0n,
        },
        { common },
      ).sign(priv)
      const out1 = await handleA.submitRawTransaction(bytesToHex(tx1.serialize()))
      assert.isFalse('error' in out1, `tx1 rejected: ${JSON.stringify(out1)}`)

      const tx2 = createFeeMarket1559Tx(
        {
          gasLimit: 600_000n,
          maxFeePerGas: 2_000_000_000n,
          maxPriorityFeePerGas: 1_000_000_000n,
          nonce: 1n,
          data: hexToBytes(DEPLOY_INITCODE),
        },
        { common },
      ).sign(priv)
      const out2 = await handleA.submitRawTransaction(bytesToHex(tx2.serialize()))
      assert.isFalse('error' in out2, `tx2 rejected: ${JSON.stringify(out2)}`)

      assert.isDefined(handleA.sealDevBlock)
      for (let i = 0; i < 5; i++) {
        await handleA.sealDevBlock!()
      }
      const droppedDiags = spineA.diagnosticRingBuffer.filter((d) =>
        d.message.includes('dev tx dropped'),
      )
      assert.strictEqual(
        droppedDiags.length,
        0,
        `unexpected dropped dev txs: ${droppedDiags.map((d) => d.message).join(' | ')}`,
      )

      await pollUntil('A verified head #5', () => spineA.lastVerifiedBlockNumber === 5n, spineA)
      await pollUntil('A servable blocks', () => (spineA.serving?.blocksStored ?? 0) >= 5, spineA)

      assert.strictEqual(spineA.clStatus, 'p2p_only')
      assert.strictEqual(
        spineA.clStatusReason,
        'Local --dev single-authority producer (untrusted; testing only)',
      )

      // ── Node B: --genesis standalone Genesis → BAL follower (16/16, zero snap/1) ─
      const spineB = createSpine(resolved.slug, resolved.chainId)
      const stateB = createFlatStateManager({ common, maxResidentAccounts: 20_000 })
      const blockWindowB = new RpcBlockWindowStore(resolved.chain, () => resolved.hardfork)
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
        goodCitizen: true,
        listenPort: 0,
        nat: { mode: 'none' },
        snapStore: snapB,
        snapBootstrap: false,
        custodyCount: 16,
        resolvedNetwork: resolved,
        onRpcBundle: (note) => blockWindowB.noteBundle(note),
        dial: {
          id: peerIdToBytes(idA),
          address: '127.0.0.1',
          udpPort: udpPortA,
          tcpPort: portA,
        },
      })
      const portB = handleB.boundPorts!.tcpPort
      assert.isAbove(portB, 0)

      await pollUntil('B peer head #5', () => (spineB.bestPeerHead ?? 0n) >= 5n, spineB)
      await pollUntil(
        'B genesis-bal catch-up #5',
        () => spineB.lastVerifiedBlockNumber === 5n,
        spineB,
      )
      assert.strictEqual(spineB.syncTransport, 'genesis-bal')
      assert.strictEqual(spineB.ethyBucketsBitmask, 0xffff)
      // Zero snap/1 messages on Node B
      for (const p of spineB.peers.values()) {
        assert.strictEqual(p.snapResponsesOk ?? 0, 0, 'Node B must not use snap/1')
      }

      // Verify post-transfer balance, deployed bytecode, storage slot, and local eth_call on B
      const dev1Addr = createAddressFromString(DEV_ACCOUNT_1)
      const acctB1 = await stateB.getAccount(dev1Addr)
      assert.isDefined(acctB1)
      assert.strictEqual(acctB1!.balance, 1000n * 10n ** 18n + transferValue)

      const contractAddr = createContractAddress(createAddressFromString(DEV_ACCOUNT_0), 1n)
      const codeB = await stateB.getCode(contractAddr)
      assert.strictEqual(bytesToHex(codeB), EXPECTED_RUNTIME_CODE)

      const slot0 = await stateB.getStorage(contractAddr, new Uint8Array(32))
      assert.strictEqual(bytesToBigInt(slot0), 0x42n)

      const sandboxB = createEthySandbox({
        stateManager: stateB,
        chain: resolved.chain,
        hardfork: resolved.hardfork,
        spine: spineB,
        blockWindow: blockWindowB,
      })
      const callOut = await sandboxB.runEthCall({ to: contractAddr.toString() })
      assert.isTrue('result' in callOut, `eth_call failed: ${JSON.stringify(callOut)}`)
      if (!('result' in callOut)) return
      assert.strictEqual(BigInt(callOut.result as string), 0x42n)

      // ── Node C: --genesis --custody 2 --connect B (ETHY/0 partial custody joiner) ─
      const spineC = createSpine(resolved.slug, resolved.chainId)
      const stateC = createFlatStateManager({ common, maxResidentAccounts: 20_000 })
      const snapC = SnapPivotStore.open({
        dataDir: dirC,
        network: resolved.slug,
        chainId: resolved.chainId,
        genesisHash,
        enabled: true,
      })

      handleC = await startPeerCoordinator({
        spine: spineC,
        stateManager: stateC,
        network: resolved.slug,
        dataDir: dirC,
        fresh: true,
        inProcess: true,
        shouldFindNeighbours: false,
        goodCitizen: true,
        listenPort: 0,
        nat: { mode: 'none' },
        snapStore: snapC,
        snapBootstrap: false,
        custodyCount: 2,
        resolvedNetwork: resolved,
        connectEnodeUrls: [`enode://${idB}@127.0.0.1:${portB}`],
      })

      await pollUntil(
        'C ETHY/0 sync to #5 and custody buckets',
        () =>
          spineC.syncTransport === 'ethy' &&
          spineC.custodyBuckets?.length === 2 &&
          (spineC.lastVerifiedBlockNumber ?? 0n) >= 5n &&
          (spineC.closedBucketsMask ?? 0) ===
            spineC.custodyBuckets.reduce((m, b) => m | (1 << b), 0),
        spineC,
      )
      assert.strictEqual(spineC.syncTransport, 'ethy')
      assert.strictEqual(spineC.custodyBuckets?.length, 2)
      const expectedCustodyMask = spineC.custodyBuckets!.reduce((m, b) => m | (1 << b), 0)
      assert.strictEqual(spineC.closedBucketsMask, expectedCustodyMask)
      const acctC1 = await stateC.getAccount(dev1Addr)
      assert.isDefined(acctC1)
      assert.strictEqual(acctC1!.balance, acctB1!.balance)
      const slot0C = await stateC.getStorage(contractAddr, new Uint8Array(32))
      assert.strictEqual(bytesToBigInt(slot0C), 0x42n)
    } finally {
      handleC?.stop()
      handleB?.stop()
      handleA?.stop()
      fs.rmSync(dirA, { recursive: true, force: true })
      fs.rmSync(dirB, { recursive: true, force: true })
      fs.rmSync(dirC, { recursive: true, force: true })
    }
  }, 45_000)
})
