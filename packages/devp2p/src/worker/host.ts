import * as net from 'node:net'
import { type ChainConfig, Common, type Hardfork, findPresetChainConfig } from '@ethereumjs/common'
import { type Input, RLP } from '@ethereumjs/rlp'
import {
  bigIntToUnpaddedBytes,
  bytesToBigInt,
  bytesToHex,
  bytesToInt,
  bytesToUnprefixedHex,
  hexToBytes,
  intToUnpaddedBytes,
  utf8ToBytes,
} from '@ethereumjs/util'
import { secp256k1 } from '@noble/curves/secp256k1.js'

import { markChainDirectoryPeer } from '../discovery/directoryPeer.ts'
import { classifyHandshakeReject } from '../discovery/handshakeReject.ts'
import { DiscoveryMetrics, peerFateLabel } from '../discovery/metrics.ts'
import { DPT } from '../dpt/dpt.ts'
import { networkProfilesEqual, resolveCapabilities } from '../lab/capabilities.ts'
import { emptyWireReply } from '../lab/emptyReply.ts'
import { privateKeyToEnode } from '../lab/enode.ts'
import { ethMessageNameToCode, ethStatusFromFields } from '../lab/messages/eth.ts'
import { snapMessageNameToCode } from '../lab/messages/snap.ts'
import { NatManager } from '../nat/natManager.ts'
import { EthMessageCodes } from '../protocol/eth/codes.ts'
import { MAX_ETHY_MESSAGE_BYTES } from '../protocol/ethy/codec.ts'
import { EthyMessageCodeNames, EthyMessageCodes } from '../protocol/ethy/codes.ts'
import { SnapMessageCodeNames, type SnapMessageCodes } from '../protocol/snap.ts'
import { RLPx } from '../rlpx/rlpx.ts'
import { isLoopbackNormalized, isPublicRoutableIp } from '../rlpx/subnet.ts'
import { tryServeEthGet } from '../serve/ethServer.ts'
import { EthyChunkStore } from '../serve/ethyChunkStore.ts'
import { type EthyWitnessServeThrottle, tryServeEthyGet } from '../serve/ethyServer.ts'
import { EthyStorageStore } from '../serve/ethyStorageStore.ts'
import { EthySubtreeRootBook } from '../serve/ethySubtreeRootBook.ts'
import { EthyWitnessStore } from '../serve/ethyWitnessStore.ts'
import { RollingBlockStore } from '../serve/rollingBlockStore.ts'
import { ServeGovernor } from '../serve/serveGovernor.ts'
import { SharedCodeDisk } from '../serve/sharedCodeDisk.ts'
import { DISCONNECT_REASON, DisconnectReasonNames, type NetworkProfile } from '../types.ts'
import { pk2id } from '../util.ts'

import { dptDnsOptionsFromCommon, resolveWorkerBootnodes } from './bootNodes.ts'
import { EthyKnownPeerBook } from './ethyPex.ts'
import { deferEthyWitnessToMain } from './ethyServePolicy.ts'
import { probeTcpReachability } from './probeTcpReachability.ts'

import type { MessagePort } from 'node:worker_threads'
import type { EthStatusFields } from '../lab/messages/eth.ts'
import type { ETH, ETHY, EthyLocalStatusFields, EthyPeerStatus, SNAP } from '../protocol/index.ts'
import type { Peer } from '../rlpx/peer.ts'
import type {
  ThreadedNetworkInitOptions,
  WorkerCommand,
  WorkerDiagnosticEntry,
  WorkerEthyLocalStatus,
  WorkerEthyPeerStatus,
  WorkerEvent,
  WorkerNatSnapshot,
  WorkerServingSnapshot,
  WorkerTelemetrySnapshot,
} from './protocol.ts'

function emptyServingSnapshot(): WorkerServingSnapshot {
  return {
    blocksStored: 0,
    headersServed: 0,
    bodiesServed: 0,
    receiptsServed: 0,
    accessListsServed: 0,
    totalRequestsServed: 0,
    totalBytesServed: 0,
    ethyChunksServed: 0,
    ethyBalBlocksServed: 0,
    ethyBytesServed: 0,
    ethyStorageServed: 0,
    ethyCodesServed: 0,
    ethyWitnessesServed: 0,
  }
}

function negotiatedEthVersion(peer: Peer): number | undefined {
  for (const protocol of peer.getProtocols()) {
    if (protocol.constructor.name === 'ETH') return (protocol as ETH).getVersion()
  }
  return undefined
}

function notePeerFate(
  metrics: DiscoveryMetrics,
  peer: Peer,
  fate: 'remote' | 'we' | 'reset',
): void {
  metrics.recordPeerFate(
    peerFateLabel(peer.getHelloMessage()?.clientId, negotiatedEthVersion(peer)),
    fate,
  )
}

function isSocketReset(message: string): boolean {
  return message.includes('ECONNRESET') || message.includes('EPIPE')
}

/** Node reports ICMP port-unreachable on a UDP socket as `read ECONNRESET`. */
function clarifySocketError(message: string): string {
  if (isSocketReset(message)) {
    return 'peer unreachable (ICMP or TCP reset, surfaced as ECONNRESET)'
  }
  if (message.startsWith('expected Uint8Array')) {
    return `handshake field was not bytes (${message})`
  }
  return message
}

const ETH_CODE_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(EthMessageCodes).map(([name, code]) => [code as number, name]),
)

function commonFromInit(options: ThreadedNetworkInitOptions): Common {
  let chain: ChainConfig
  if (typeof options.chain === 'string') {
    const resolved = findPresetChainConfig(options.chain)
    if (!resolved) {
      throw new Error(`Unsupported worker chain: ${options.chain}`)
    }
    chain = resolved
  } else {
    chain = options.chain
  }
  const hardfork = (options.hardfork ?? chain.defaultHardfork ?? 'london') as Hardfork
  return new Common({ chain, hardfork })
}

function copyToTransferBuffer(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

/** Runs DPT + RLPx inside a worker thread or in-process MessagePort. */
export class Devp2pWorkerHost {
  private _port: MessagePort
  private _options: ThreadedNetworkInitOptions | null = null
  private _dpt: DPT | null = null
  private _rlpx: RLPx | null = null
  private _telemetryTimer: NodeJS.Timeout | null = null
  private _diagnostics: WorkerDiagnosticEntry[] = []
  private _peerRtt = new Map<string, number>()
  private _discoveryMetrics = new DiscoveryMetrics()
  private _blockRange: { earliest: Uint8Array; latest: Uint8Array; latestHash: Uint8Array } | null =
    null
  /** When false, outbound ETH STATUS stays on boot fields until head following (WP-04f). */
  private _advertiseBlockRangeInStatus = false
  private _rollingStore = new RollingBlockStore()
  private readonly _pooledTx = new Map<string, Uint8Array>()
  private readonly _pooledOrder: string[] = []
  private _serveGovernor = new ServeGovernor()
  private _serving = emptyServingSnapshot()
  private _lastBroadcastEarliest: bigint | null = null
  private _lastBroadcastLatest: bigint | null = null
  private _ethyChunks = new EthyChunkStore()
  private _ethyKnown = new EthyKnownPeerBook()
  private _ethyServeChunks = true
  private _ethyRendezvousMode = false
  private _natManager: NatManager | null = null
  private _natSnapshot: WorkerNatSnapshot = {
    mode: 'auto',
    reachability: 'unknown',
    inboundAccepted: 0,
  }
  private readonly _inboundPublicIps = new Set<string>()
  private _probesInFlight = 0
  private readonly _probeCoolDownByKey = new Map<string, number>()
  private readonly _probeQueue: Array<{ peerId: Uint8Array; address: string; tcpPort: number }> = []
  private _rendezvousRotateTimer: NodeJS.Timeout | null = null
  private readonly _pexActivityMs = new Map<string, number>()
  private _ethyLocal: WorkerEthyLocalStatus = {}
  private _ethyPexSent = new Set<string>()
  private _ethyPexReqId = 1n
  private _ethyPexOutstanding = new Map<string, Set<string>>()
  private _ethyWitnessStore = new EthyWitnessStore()
  private _ethySubtreeBook = new EthySubtreeRootBook()
  private readonly _ethySubtreeGossipDedupe = new Set<string>()
  private readonly _ethyDemotedPeers = new Set<string>()
  /** When true, inbound `0x0b` is forwarded to main for live subtree proof serving (WP-16f). */
  private _ethyLiveProofMode = false
  private readonly _ethyWitnessThrottles = new Map<string, EthyWitnessServeThrottle>()
  private _sharedCode = new SharedCodeDisk()
  private _ethyStorage = new EthyStorageStore()
  private _privateKey: Uint8Array | null = null
  private _localNodeId: Uint8Array | null = null
  private _networkProfile: NetworkProfile | null = null
  private readonly _statusVerifiedPeers = new Set<string>()

  constructor(port: MessagePort) {
    this._port = port
    port.on('message', (value: WorkerCommand | { data: WorkerCommand }) => {
      const msg =
        value !== null && typeof value === 'object' && 'data' in value ? value.data : value
      void this._onCommand(msg as WorkerCommand)
    })
  }

  private _post(event: WorkerEvent, transfer?: ArrayBuffer[]): void {
    if (transfer !== undefined && transfer.length > 0) {
      this._port.postMessage(event, transfer)
    } else {
      this._port.postMessage(event)
    }
  }

  private _pushDiagnostic(
    severity: WorkerDiagnosticEntry['severity'],
    message: string,
    peerId?: string,
  ) {
    this._diagnostics.push({ timestamp: Date.now(), severity, message, peerId })
    if (this._diagnostics.length > 64) {
      this._diagnostics.shift()
    }
  }

  private async _onCommand(cmd: WorkerCommand): Promise<void> {
    try {
      switch (cmd.type) {
        case 'boot':
          this._options = cmd.options
          await this._start()
          break
        case 'init':
          this._options = cmd.options
          break
        case 'start':
          await this._start()
          break
        case 'stop':
          await this._stop()
          break
        case 'connectPeer': {
          const id = cmd.peer.id
          const idBytes = id instanceof Uint8Array ? id : undefined
          if (idBytes === undefined) {
            throw new TypeError('connectPeer id is not Uint8Array')
          }
          const peerId = bytesToUnprefixedHex(idBytes)
          try {
            await this._rlpx?.connect({ ...cmd.peer, id: idBytes }, { priority: true })
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err)
            if (message !== 'Already connected') {
              this._pushDiagnostic('warn', message, peerId)
            }
          }
          break
        }
        case 'setAdvertiseBlockRange':
          this._advertiseBlockRangeInStatus = cmd.enabled
          if (cmd.enabled === true) {
            this._syncBlockRangeFromStore(true)
          }
          break
        case 'notePooledTx': {
          const key = cmd.hashHex.replace(/^0x/i, '').toLowerCase()
          if (!this._pooledTx.has(key)) {
            this._pooledOrder.push(key)
            while (this._pooledOrder.length > 256) {
              const old = this._pooledOrder.shift()
              if (old !== undefined) this._pooledTx.delete(old)
            }
          }
          this._pooledTx.set(key, cmd.raw)
          break
        }
        case 'dropPooledTx': {
          const key = cmd.hashHex.replace(/^0x/i, '').toLowerCase()
          this._pooledTx.delete(key)
          const idx = this._pooledOrder.indexOf(key)
          if (idx >= 0) this._pooledOrder.splice(idx, 1)
          break
        }
        case 'disconnectPeer':
          this._rlpx?.disconnect(cmd.peerId)
          break
        case 'sendEthMessage':
          this._sendEth(cmd.peerId, cmd.code, cmd.payload)
          break
        case 'sendSnapMessage':
          this._sendSnap(cmd.peerId, cmd.code, cmd.payload)
          break
        case 'sendEthyMessage':
          this._sendEthy(cmd.peerId, cmd.code, cmd.payload)
          break
        case 'setEthyStatus':
          this._ethyLocal = cmd.status
          this._broadcastEthyStatus()
          break
        case 'setEthyWitnessDir':
          this._ethyWitnessStore.setDataDir(cmd.dir)
          break
        case 'setEthyLiveProofMode':
          this._ethyLiveProofMode = cmd.enabled
          break
        case 'putEthyWitness': {
          const w = cmd.witness
          this._ethyWitnessStore.putWitness({
            accountHash: w.accountHash,
            anchorBlock: BigInt(w.anchorBlock),
            anchorStateRoot: w.anchorStateRoot,
            accountRlpOrEmpty: w.accountRlpOrEmpty,
            slots: w.slots,
            proofNodes: w.proofNodes,
          })
          break
        }
        case 'putEthySubtreeRoots': {
          const wire = cmd.entries.map((e) => [
            intToUnpaddedBytes(e.bucketIndex),
            e.subtreeRootHash,
          ])
          const anchorBlock = BigInt(cmd.anchorBlock)
          this._ethySubtreeBook.ingest(anchorBlock, wire)
          this._broadcastEthySubtreeRoots(anchorBlock, wire)
          break
        }
        case 'setSharedCodeDir':
          this._sharedCode.setCodeDir(cmd.dir)
          break
        case 'setEthyStorageDir':
          this._ethyStorage.setStorageDir(cmd.dir)
          break
        case 'putSharedCode':
          this._sharedCode.put(cmd.codeHash, cmd.code)
          break
        case 'putEthyStorageEntry': {
          const e = cmd.entry
          this._ethyStorage.put({
            accountHash: e.accountHash,
            storageRoot: e.storageRoot,
            chunkBlockNumber: BigInt(e.chunkBlockNumber),
            slotsSlab64B: e.slotsSlab64B,
            complete: e.complete,
            proofNodes: e.proofNodes,
          })
          break
        }
        case 'setEthyPivotAccountsDir':
          this._ethyChunks.setPivotAccountsDir(cmd.dir)
          break
        case 'putEthyAccountChunk': {
          const c = cmd.chunk
          this._ethyChunks.put({
            bucketIndex: c.bucketIndex,
            originHash: c.originHash,
            lastHash: c.lastHash,
            hasRight: c.hasRight,
            chunkStateRoot: c.chunkStateRoot,
            chunkBlockNumber: BigInt(c.chunkBlockNumber),
            binaryAccountsSlab: c.binaryAccountsSlab,
            proofNodes: c.proofNodes,
          })
          break
        }
        case 'truncateServableBlocksAbove':
          this._rollingStore.truncateAbove(BigInt(cmd.blockNumber))
          this._syncBlockRangeFromStore(true)
          break
        case 'setEthyPeerQos': {
          if (cmd.demoted) {
            this._ethyDemotedPeers.add(cmd.peerId)
          } else {
            this._ethyDemotedPeers.delete(cmd.peerId)
          }
          this._rlpx?.setEthyPeerDemoted(cmd.peerId, cmd.demoted)
          break
        }
        case 'setBlockRange':
          this._blockRange = {
            earliest: cmd.earliest,
            latest: cmd.latest,
            latestHash: cmd.latestHash,
          }
          this._broadcastBlockRange()
          break
        case 'putServableBlock': {
          const n = BigInt(cmd.block.number)
          this._rollingStore.put({
            number: n,
            hash: cmd.block.hash,
            headerRlp: cmd.block.headerRlp,
            bodyRlp: cmd.block.bodyRlp,
            receiptsEth69Rlp: cmd.block.receiptsEth69Rlp,
            balRlp: cmd.block.balRlp,
          })
          this._serving.blocksStored = this._rollingStore.size
          this._syncBlockRangeFromStore(true)
          break
        }
        case 'setNetworkProfile': {
          const prevDesired = this._networkProfile?.desiredEthyBucketsMask ?? 0
          if (
            this._networkProfile !== null &&
            networkProfilesEqual(this._networkProfile, cmd.profile)
          ) {
            break
          }
          this._networkProfile = cmd.profile
          this._rlpx?.applyNetworkProfile(cmd.profile)
          const nextDesired = cmd.profile.desiredEthyBucketsMask ?? 0
          if (nextDesired !== 0 && prevDesired !== nextDesired) {
            this._broadcastEthyPexQueries()
          }
          break
        }
        case 'exportVerifiedEndpoints': {
          const endpoints = this._ethyKnown
            .list()
            .filter((r) => r.reachability === 'verified_inbound')
            .map((r) => ({
              peerId: bytesToUnprefixedHex(r.peerId),
              address: r.address,
              tcpPort: r.tcpPort,
              udpPort: r.udpPort,
              bucketsBitmask: r.bucketsBitmask,
            }))
          this._post({
            type: 'verifiedEndpoints',
            requestId: cmd.requestId,
            endpoints,
          })
          break
        }
        case 'updateForkContext': {
          const update = {
            ...(cmd.update.blockNumber !== undefined
              ? { blockNumber: BigInt(cmd.update.blockNumber) }
              : {}),
            ...(cmd.update.timestamp !== undefined
              ? { timestamp: BigInt(cmd.update.timestamp) }
              : {}),
            ...(cmd.update.hardfork !== undefined ? { hardfork: cmd.update.hardfork } : {}),
          }
          const rlpxCtx = this._rlpx?.updateForkContext(update)
          const dptCtx = this._dpt?.updateForkContext(update)
          const ctx = rlpxCtx ?? dptCtx
          if (ctx !== undefined) {
            this._discoveryMetrics.setAdvertisedFork(
              ctx.hardfork,
              ctx.forkHash,
              ctx.nextFork === null ? '0' : ctx.nextFork.toString(),
            )
            this._emitTelemetry()
          }
          break
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      this._post({ type: 'error', message })
    }
  }

  private async _start(): Promise<void> {
    if (this._options === null) throw new Error('Worker init required before start')
    const opts = this._options
    const common = commonFromInit(opts)
    const nextFork = common.nextHardforkBlockOrTimestamp()
    this._discoveryMetrics.setAdvertisedFork(
      common.hardfork(),
      common.forkHash(),
      nextFork === null ? '0' : nextFork.toString(),
    )
    const caps = resolveCapabilities(opts.capabilities ?? ['eth68'])
    const ethyEnabled = caps.some((c) => c.name === 'ethy')
    if (opts.ethyPivotDir !== undefined) {
      this._ethyChunks.setPivotAccountsDir(opts.ethyPivotDir)
    }
    if (opts.ethyWitnessDir !== undefined) {
      this._ethyWitnessStore.setDataDir(opts.ethyWitnessDir)
    }
    if (opts.sharedCodeDir !== undefined) {
      this._sharedCode.setCodeDir(opts.sharedCodeDir)
    }
    if (opts.ethyStorageDir !== undefined) {
      this._ethyStorage.setStorageDir(opts.ethyStorageDir)
    }
    this._privateKey = opts.privateKey
    this._localNodeId = pk2id(secp256k1.getPublicKey(opts.privateKey, false))
    const endpoint = opts.endpoint ?? { address: '0.0.0.0', udpPort: 0, tcpPort: 0 }
    const listenPort = opts.listenPort ?? endpoint.tcpPort ?? 0

    const shouldFindNeighbours = opts.shouldFindNeighbours ?? false
    const directoryDiscovery = opts.chainDirectoryDiscovery === true || shouldFindNeighbours
    const dnsOpts = directoryDiscovery
      ? dptDnsOptionsFromCommon(common, opts.extraDnsNetworks)
      : undefined
    this._ethyKnown = new EthyKnownPeerBook({ maxEntries: opts.ethyKnownPeerCap ?? 64 })
    this._ethyServeChunks = opts.ethyServeChunks !== false
    this._ethyRendezvousMode = opts.ethyRendezvousMode === true
    const natConfig = opts.nat ?? { mode: 'auto' }
    this._natSnapshot = {
      mode: natConfig.mode === 'extip' ? 'extip' : natConfig.mode,
      reachability: 'unknown',
      inboundAccepted: 0,
    }

    this._dpt = new DPT(opts.privateKey, {
      common,
      endpoint,
      shouldFindNeighbours,
      shouldGetDnsPeers: dnsOpts?.shouldGetDnsPeers ?? false,
      dnsNetworks: dnsOpts?.dnsNetworks ?? [],
      onlyConfirmed: shouldFindNeighbours,
      maxInFlightPings: opts.maxInFlightPings ?? 16,
      discoveryMetrics: this._discoveryMetrics,
      nodeStorePath: opts.nodeStorePath,
      ethyDiscoveryTag: ethyEnabled,
    })
    this._dpt.events.on('endpoint:updated', (snap) => {
      this._natSnapshot = {
        ...this._natSnapshot,
        externalIp: snap.address,
        observedUdpPort: snap.udpPort,
        natHint: snap.natHint,
      }
    })
    this._dpt.events.on('error', (err) => {
      const message = err instanceof Error ? err.message : String(err)
      // Already-banned remotes are counted on `discovery.dpt.banSkips`.
      if (message.startsWith('Skipped remote ')) return
      // Dead ENRs time out constantly. The ban counter on the diag footer covers them.
      if (message.includes('Timeout error: ping')) return
      this._pushDiagnostic('warn', `DPT: ${clarifySocketError(message)}`)
    })

    this._rlpx = new RLPx(opts.privateKey, {
      dpt: this._dpt,
      common,
      capabilities: caps,
      maxPeers: opts.maxPeers ?? 10,
      maxInboundPeers: opts.maxInboundPeers,
      minEthyPeers: ethyEnabled ? (opts.minEthyPeers ?? 4) : 0,
      listenPort,
      clientId: opts.clientId ?? utf8ToBytes('ethereumjs-devp2p/threaded'),
      throttleDiscovery: opts.throttleDiscovery ?? true,
      discoveryLowWaterMark: opts.discoveryLowWaterMark,
      discoveryMetrics: this._discoveryMetrics,
      // Geth's RLPx read deadline is 30s. A 10s pong timer drops a peer that is busy serving snap.
      pingTimeout: 30_000,
      maxPeersPerSubnet: opts.maxPeersPerSubnet,
      subnetExemptPeerIds: opts.subnetExemptPeerIds,
      refuseInboundTcp: opts.refuseInboundTcp,
      maxGuestEthyPeers: opts.maxGuestEthyPeers ?? (this._ethyRendezvousMode ? 0 : undefined),
    })
    const initialProfile: NetworkProfile = {
      capabilities: this._rlpx.getWireCapabilityNames(),
      maxPeers: opts.maxPeers ?? 10,
      maxInboundPeers: opts.maxInboundPeers,
      discoveryLowWaterMark: opts.discoveryLowWaterMark,
      minEthyPeers: ethyEnabled ? (opts.minEthyPeers ?? 4) : 0,
      discoveryMode: 'active',
      ethyDiscoveryTag: ethyEnabled,
    }
    if (this._networkProfile !== null) {
      // A `setNetworkProfile` command arrived before `_start()` constructed `_rlpx`.
      this._rlpx.applyNetworkProfile(this._networkProfile)
    } else {
      this._networkProfile = initialProfile
      this._discoveryMetrics.setNetworkProfile(initialProfile)
    }

    let actualTcpPort = listenPort
    try {
      await new Promise<void>((resolve, reject) => {
        const dpt = this._dpt!
        const onListening = () => {
          dpt.events.off('error', onError)
          resolve()
        }
        const onError = (err: unknown) => {
          dpt.events.off('listening', onListening)
          reject(err instanceof Error ? err : new Error(String(err)))
        }
        dpt.events.once('listening', onListening)
        dpt.events.once('error', onError)
        dpt.bind(endpoint.udpPort ?? 0, endpoint.address ?? '0.0.0.0')
      })

      if (opts.refuseInboundTcp !== true) {
        await new Promise<void>((resolve, reject) => {
          const rlpx = this._rlpx!
          const onListening = () => {
            rlpx.events.off('error', onError)
            resolve()
          }
          const onError = (err: unknown) => {
            rlpx.events.off('listening', onListening)
            reject(err instanceof Error ? err : new Error(String(err)))
          }
          rlpx.events.once('listening', onListening)
          rlpx.events.once('error', onError)
          rlpx.listen(listenPort, endpoint.address ?? '0.0.0.0')
        })
        actualTcpPort = this._rlpx.boundTcpPort() ?? listenPort
      }
    } catch (err) {
      this._dpt?.setDiscoveryMode('off')
      this._rlpx?.destroy()
      this._dpt?.destroy()
      this._rlpx = null
      this._dpt = null
      throw err
    }
    if (actualTcpPort > 0) {
      this._rlpx.setListenPort(actualTcpPort)
    }

    const advertised = this._dpt.syncEndpointFromSocket(actualTcpPort)
    void this._dpt.refresh()
    this._discoveryMetrics.setBoundEndpoint(
      advertised.address ?? '',
      advertised.udpPort ?? 0,
      advertised.tcpPort ?? actualTcpPort,
    )
    const enodeHost =
      advertised.address !== undefined &&
      advertised.address !== '' &&
      advertised.address !== '0.0.0.0'
        ? advertised.address
        : '127.0.0.1'
    this._natManager = new NatManager({
      config: natConfig,
      tcpPort: actualTcpPort,
      udpPort: advertised.udpPort ?? actualTcpPort,
      localHost: enodeHost,
      hooks: {
        onPinExternalIp: (ip, udpPort) => {
          this._dpt?.setNatPin(ip, udpPort)
        },
      },
    })
    void this._natManager.start().then((res) => {
      const nextReachability =
        res.reachability === 'nat' && this._natSnapshot.reachability === 'public'
          ? 'public'
          : res.reachability
      this._natSnapshot = {
        ...this._natSnapshot,
        reachability: nextReachability,
        source: res.source ?? this._natSnapshot.source,
        externalIp: res.externalIp ?? this._natSnapshot.externalIp,
        mappedTcpPort: res.mappedTcpPort,
        mappedUdpPort: res.mappedUdpPort,
      }
    })
    if (this._ethyRendezvousMode) {
      this._rendezvousRotateTimer = setInterval(() => this._rendezvousIdleRotation(), 10_000)
      this._rendezvousRotateTimer.unref?.()
    }
    const tcpForEnode = advertised.tcpPort ?? actualTcpPort
    this._discoveryMetrics.setLocalEnode(
      privateKeyToEnode(
        opts.privateKey,
        enodeHost,
        tcpForEnode,
        advertised.udpPort ?? actualTcpPort,
      ),
    )

    for (const boot of resolveWorkerBootnodes(opts, common)) {
      markChainDirectoryPeer(boot)
      void this._dpt.bootstrap(boot).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        this._pushDiagnostic('warn', `Bootstrap ${boot.address}:${boot.udpPort} — ${msg}`)
      })
    }

    this._rlpx.events.on('peer:added', (peer) => this._wirePeer(peer))
    this._rlpx.events.on('peer:removed', (peer, reason, disconnectWe) => {
      const rawId = peer.getId()
      const peerId = rawId instanceof Uint8Array ? bytesToUnprefixedHex(rawId) : undefined
      let wasVerified = false
      if (peerId !== undefined) {
        this._ethyWitnessThrottles.delete(peerId)
        this._ethyPexSent.delete(peerId)
        this._ethyPexOutstanding.delete(peerId)
        this._ethyDemotedPeers.delete(peerId)
        this._pexActivityMs.delete(peerId)
        wasVerified = this._statusVerifiedPeers.delete(peerId)
      }
      if (typeof reason !== 'number') {
        if (wasVerified) {
          const client = peerFateLabel(peer.getHelloMessage()?.clientId, negotiatedEthVersion(peer))
          this._pushDiagnostic(
            'info',
            `Peer ${peer.remoteTcpLabel()} ${client} disconnected: EOF`,
            peerId,
          )
        }
        return
      }
      if (reason === DISCONNECT_REASON.TOO_MANY_PEERS) {
        const who = disconnectWe === true ? 'we dropped remote' : 'remote dropped us'
        this._pushDiagnostic('warn', `TOO_MANY_PEERS (${who})`, peerId)
        return
      }
      if (
        reason !== DISCONNECT_REASON.SUBPROTOCOL_ERROR &&
        reason !== DISCONNECT_REASON.PROTOCOL_ERROR &&
        reason !== DISCONNECT_REASON.USELESS_PEER &&
        reason !== DISCONNECT_REASON.NETWORK_ERROR &&
        reason !== DISCONNECT_REASON.INCOMPATIBLE_VERSION &&
        reason !== DISCONNECT_REASON.TIMEOUT
      ) {
        if (wasVerified) {
          const who = disconnectWe === true ? 'we dropped remote' : 'remote dropped us'
          const name = DisconnectReasonNames[reason as DISCONNECT_REASON] ?? String(reason)
          const client = peerFateLabel(peer.getHelloMessage()?.clientId, negotiatedEthVersion(peer))
          this._pushDiagnostic(
            'info',
            `Peer ${peer.remoteTcpLabel()} ${client} disconnected: ${name} (${who})`,
            peerId,
          )
        }
        return
      }
      const who = disconnectWe === true ? 'we dropped remote' : 'remote dropped us'
      const name = DisconnectReasonNames[reason as DISCONNECT_REASON] ?? String(reason)
      if (
        reason === DISCONNECT_REASON.SUBPROTOCOL_ERROR ||
        reason === DISCONNECT_REASON.PROTOCOL_ERROR
      ) {
        notePeerFate(this._discoveryMetrics, peer, disconnectWe === true ? 'we' : 'remote')
      }
      const client = peerFateLabel(peer.getHelloMessage()?.clientId, negotiatedEthVersion(peer))
      this._pushDiagnostic(
        'warn',
        `Remote ${peer.remoteTcpLabel()} ${client}: ${name} (${who})`,
        peerId,
      )
    })
    this._rlpx.events.on('peer:error', (peer, err) => {
      const remote = peer.remoteTcpLabel()
      const message = err instanceof Error ? err.message : String(err)
      const reject = classifyHandshakeReject(message)
      if (reject !== undefined) this._discoveryMetrics.recordHandshakeReject(reject)
      const rawId = peer.getId()
      const peerId = rawId instanceof Uint8Array ? bytesToUnprefixedHex(rawId) : undefined
      if (
        rawId instanceof Uint8Array &&
        (reject === 'network' || reject === 'genesis' || reject === 'fork')
      ) {
        this._dpt?.banPeer(rawId, 24 * 60 * 60 * 1000)
        this._rlpx?.banWrongChainPeer(rawId)
      }
      if (reject === 'reset' && peer.getHelloMessage() !== null) {
        this._discoveryMetrics.recordResetAfterHello()
        notePeerFate(this._discoveryMetrics, peer, 'reset')
      }
      if (reject === 'reset') {
        this._pushDiagnostic('warn', `Remote ${remote}: ${clarifySocketError(message)}`, peerId)
        return
      }
      this._pushDiagnostic('warn', `Remote ${remote}: ${clarifySocketError(message)}`, peerId)
    })

    const snap = this._discoveryMetrics.snapshot()
    this._post({
      type: 'ready',
      udpPort: snap.boundUdpPort || listenPort,
      tcpPort: snap.boundTcpPort || listenPort,
    })

    const interval = opts.telemetryIntervalMs ?? 150
    this._telemetryTimer = setInterval(() => this._emitTelemetry(), interval)
    this._emitTelemetry()
  }

  private _wirePeer(peer: Peer): void {
    const rawId = peer.getId()
    if (!(rawId instanceof Uint8Array)) return
    const peerKey = bytesToUnprefixedHex(rawId)
    // `peer:added` fires after HELLO (`peer.events.once('connect')` inside RLPx),
    // so track distinct public inbound IPs directly here rather than on a late `connect` listener.
    if (peer.inbound) {
      const ep = peer.endpointTcp()
      const ip = ep?.address
      if (ip !== undefined && !isLoopbackNormalized(ip) && isPublicRoutableIp(ip)) {
        this._inboundPublicIps.add(ip)
        if (
          this._inboundPublicIps.size >= 2 &&
          (this._natSnapshot.reachability === 'unknown' || this._natSnapshot.reachability === 'nat')
        ) {
          this._natSnapshot = { ...this._natSnapshot, reachability: 'public' }
        }
      }
    }
    peer.events.on('pong', (rttMs) => {
      if (rttMs !== undefined) this._peerRtt.set(peerKey, rttMs)
    })
    peer.events.on('error', (err: Error) => {
      if (isSocketReset(err.message)) return
      this._discoveryMetrics.recordRlpxSubprotocolError(
        `Remote ${peer.remoteTcpLabel()}: ${err.message}`,
      )
    })

    for (const protocol of peer.getProtocols()) {
      if (protocol.constructor.name !== 'ETH') continue
      const eth = protocol as ETH
      eth.events.on('status', () => {
        this._statusVerifiedPeers.add(peerKey)
        this._discoveryMetrics.recordRlpxStatusOk()
        const client = peerFateLabel(peer.getHelloMessage()?.clientId, eth.getVersion())
        const protos = peer
          .getProtocols()
          .map((p) => {
            const name = p.constructor.name.toLowerCase()
            const withVersion = p as unknown as { getVersion?: () => number }
            const ver =
              typeof withVersion.getVersion === 'function' ? `/${withVersion.getVersion()}` : ''
            return `${name}${ver}`
          })
          .join(',')
        this._pushDiagnostic(
          'info',
          `ETH STATUS ok ${peer.remoteTcpLabel()} ${client} [${protos}]`,
          peerKey,
        )
        this._sendBlockRangeUpdateToPeer(eth)
        this._emitTelemetry()
      })
      eth.events.on('blockRangeUpdate', () => {
        this._emitTelemetry()
      })
      if (this._options?.status !== undefined) {
        try {
          const statusFields = this._ethStatusFieldsForSend()
          eth.sendStatus(ethStatusFromFields(statusFields, eth.getVersion()))
          this._discoveryMetrics.recordStatusSent()
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err)
          this._pushDiagnostic('warn', `ETH STATUS send failed: ${message}`)
          this._discoveryMetrics.recordRlpxSubprotocolError(`ETH STATUS send failed: ${message}`)
        }
      }
    }

    for (const protocol of peer.getProtocols()) {
      if (protocol.constructor.name !== 'ETHY') continue
      const ethy = protocol as ETHY
      const fields = this._ethyStatusFieldsForSend()
      ethy.setLocalStatusFields(fields)
      try {
        ethy.sendStatus(fields)
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err)
        this._pushDiagnostic('warn', `ETHY STATUS send failed: ${message}`)
      }
      ethy.events.on('status', (remote: unknown) => {
        const st = remote as EthyPeerStatus
        this._pushDiagnostic(
          'info',
          `ETHY STATUS ok ${peer.remoteTcpLabel()} mask=0x${st.bucketsBitmask.toString(16)} pivot=#${st.basePivotBlock.toString()}`,
          peerKey,
        )
        this._onRemoteEthyStatus(peer, st)
        this._emitTelemetry()
      })
      ethy.events.on('statusUpdated', (remote: unknown) => {
        this._onRemoteEthyStatus(peer, remote as EthyPeerStatus)
        this._emitTelemetry()
      })
      ethy.events.on('message', (code: number, payload: unknown) => {
        if (code === EthyMessageCodes.ETHY_PEERS) {
          this._consumeEthyPeers(payload, peer)
        }
        if (code === EthyMessageCodes.SUBTREE_ROOTS) {
          this._ingestSubtreeRootsMessage(payload)
        }
      })
    }

    peer.subprotocolDispatch = (protocolName, msgCode, payload) => {
      if (
        protocolName === 'ETH' &&
        (msgCode === EthMessageCodes.STATUS || msgCode === EthMessageCodes.BLOCK_RANGE_UPDATE)
      ) {
        return 'default'
      }
      if (protocolName === 'SNAP') {
        const snapActive =
          this._networkProfile?.capabilities.includes('snap1') ??
          this._rlpx?.getWireCapabilityNames().includes('snap1') ??
          true
        const isGet = (SnapMessageCodeNames[msgCode as SnapMessageCodes] ?? '').startsWith('GET_')
        if (isGet && !snapActive) {
          // Only shed a stale snap/1 session when at least two ETH-status-verified peers
          // are connected; raw `_connectedPeerCount()` includes transient pre-STATUS peers.
          if (this._verifiedEthPeerCount() > 1) {
            peer.disconnect(DISCONNECT_REASON.CLIENT_QUITTING)
          }
          return 'handled'
        }
        if (this._options?.answerEmptySnap === false && isGet) {
          return 'handled'
        }
      }
      if (protocolName === 'ETHY' && msgCode === EthyMessageCodes.STATUS) {
        return 'default'
      }
      if (protocolName === 'ETHY' && payload.byteLength > MAX_ETHY_MESSAGE_BYTES) {
        peer.disconnect(DISCONNECT_REASON.SUBPROTOCOL_ERROR)
        return 'handled'
      }
      const goodCitizen = this._options?.goodCitizen ?? true
      if (
        goodCitizen ||
        (this._ethyRendezvousMode &&
          protocolName === 'ETHY' &&
          msgCode === EthyMessageCodes.GET_ETHY_PEERS)
      ) {
        const handled = this._tryGoodCitizen(peer, protocolName, msgCode, payload)
        if (handled) return 'handled'
      }
      const layer =
        protocolName === 'ETH'
          ? 'eth'
          : protocolName === 'SNAP'
            ? 'snap'
            : protocolName === 'ETHY'
              ? 'ethy'
              : null
      if (layer === null) return 'default'
      if (protocolName === 'ETHY' && msgCode === EthyMessageCodes.SUBTREE_ROOTS) {
        try {
          this._ingestSubtreeRootsMessage(RLP.decode(payload))
        } catch {
          /* ignore malformed subtree gossip */
        }
      }
      if (protocolName === 'ETHY' && msgCode === EthyMessageCodes.ETHY_PEERS) {
        try {
          this._consumeEthyPeers(RLP.decode(payload), peer)
        } catch {
          /* ignore malformed PEX */
        }
      }
      const wire = copyToTransferBuffer(payload)
      this._post(
        {
          type: 'protocol',
          protocol: layer,
          peerId: peerKey,
          code: msgCode,
          payload: wire,
        },
        [wire.buffer as ArrayBuffer],
      )
      return 'handled'
    }

    this._emitTelemetry()
  }

  private _tryGoodCitizen(
    peer: Peer,
    protocolName: string,
    msgCode: number,
    payload: Uint8Array,
  ): boolean {
    if (protocolName === 'ETHY') {
      return this._tryServeEthyGet(peer, msgCode, payload)
    }
    const layer = protocolName === 'ETH' ? 'eth' : protocolName === 'SNAP' ? 'snap' : null
    if (layer === null) return false
    const name =
      layer === 'eth' ? ETH_CODE_NAMES[msgCode] : SnapMessageCodeNames[msgCode as SnapMessageCodes]
    if (name === undefined || !name.startsWith('GET_')) return false

    if (layer === 'eth' && name === 'GET_POOLED_TRANSACTIONS') {
      const version = negotiatedEthVersion(peer) ?? 68
      const decoded = RLP.decode(payload)
      const hashes =
        version >= 66 && Array.isArray(decoded) && decoded.length >= 2
          ? (decoded[1] as Uint8Array[])
          : Array.isArray(decoded)
            ? (decoded as Uint8Array[])
            : []
      const txs: Input[] = []
      for (const h of hashes) {
        if (!(h instanceof Uint8Array)) continue
        const key = bytesToUnprefixedHex(h)
        const raw = this._pooledTx.get(key)
        if (raw !== undefined) {
          txs.push(raw.length > 0 && raw[0]! <= 0x7f ? raw : RLP.decode(raw))
        }
      }
      for (const protocol of peer.getProtocols()) {
        if (protocol.constructor.name !== 'ETH') continue
        try {
          const reqId =
            version >= 66 && Array.isArray(decoded) && decoded.length > 0
              ? decoded[0]
              : new Uint8Array()
          const rlp = version >= 66 ? [reqId, txs] : txs
          ;(protocol as ETH).sendMessage(EthMessageCodes.POOLED_TRANSACTIONS as never, rlp)
          return true
        } catch {
          return false
        }
      }
      return false
    }

    for (const protocol of peer.getProtocols()) {
      if (protocol.constructor.name !== protocolName) continue
      const version = (protocol as ETH | SNAP).getVersion()
      const decoded = RLP.decode(payload)
      if (layer === 'eth') {
        const rawId = peer.getId()
        if (!(rawId instanceof Uint8Array)) return false
        const peerKey = bytesToUnprefixedHex(rawId)
        const budget = this._serveGovernor.bytesAllowed(peerKey, true)
        const served = tryServeEthGet(this._rollingStore, version, name, decoded, budget)
        if (served !== undefined) {
          try {
            ;(protocol as ETH).sendMessage(served.code as never, served.rlp)
            this._serveGovernor.record(peerKey, served.bytesEstimate)
            this._serving.totalRequestsServed++
            this._serving.totalBytesServed += served.bytesEstimate
            if (served.metric === 'headers') this._serving.headersServed++
            else if (served.metric === 'bodies') this._serving.bodiesServed++
            else if (served.metric === 'receipts') this._serving.receiptsServed++
            else this._serving.accessListsServed++
            return true
          } catch {
            return false
          }
        }
      }
      const reply = emptyWireReply(layer, version, name, decoded)
      if (!reply) return false
      try {
        if (layer === 'eth') {
          ;(protocol as ETH).sendMessage(ethMessageNameToCode(reply.name), reply.rlp)
        } else {
          ;(protocol as SNAP).sendMessage(snapMessageNameToCode(reply.name), reply.rlp)
        }
        return true
      } catch {
        return false
      }
    }
    return false
  }

  /** Honest rolling-window STATUS on new handshakes after `putServableBlock` (WP-04a). */
  private _ethStatusFieldsForSend(): EthStatusFields {
    const base = this._options?.status as EthStatusFields | undefined
    if (!this._advertiseBlockRangeInStatus || this._blockRange === null || base === undefined) {
      return base as EthStatusFields
    }
    const earliestQty = bytesToBigInt(this._blockRange.earliest)
    const latestQty = bytesToBigInt(this._blockRange.latest)
    return {
      td: base.td ?? '0x01',
      bestHash: bytesToHex(this._blockRange.latestHash),
      genesisHash: base.genesisHash,
      earliestBlock: `0x${earliestQty.toString(16)}`,
      latestBlock: `0x${latestQty.toString(16)}`,
    }
  }

  private _syncBlockRangeFromStore(force: boolean): void {
    const range = this._rollingStore.contiguousRange()
    if (range === null) return
    this._blockRange = {
      earliest: bigIntToUnpaddedBytes(range.earliestBlock),
      latest: bigIntToUnpaddedBytes(range.latestBlock),
      latestHash: range.latestBlockHash,
    }
    if (!this._advertiseBlockRangeInStatus) {
      return
    }
    if (!force) {
      if (
        this._lastBroadcastEarliest !== null &&
        range.earliestBlock > this._lastBroadcastEarliest
      ) {
        // pruned lower bound — broadcast immediately
      } else if (
        this._lastBroadcastLatest !== null &&
        range.latestBlock - this._lastBroadcastLatest < 32n
      ) {
        return
      }
    }
    this._lastBroadcastEarliest = range.earliestBlock
    this._lastBroadcastLatest = range.latestBlock
    this._broadcastBlockRange()
  }

  private _buildServingTelemetry(): WorkerServingSnapshot {
    const range = this._rollingStore.contiguousRange()
    return {
      ...this._serving,
      blocksStored: this._rollingStore.size,
      earliestBlock: range?.earliestBlock.toString(),
      latestBlock: range?.latestBlock.toString(),
    }
  }

  private _findEth(peerId: Uint8Array): ETH | undefined {
    const key = bytesToUnprefixedHex(peerId)
    for (const p of this._rlpx?.getPeers() ?? []) {
      const rawId = p.getId()
      if (!(rawId instanceof Uint8Array) || bytesToUnprefixedHex(rawId) !== key) continue
      for (const protocol of p.getProtocols()) {
        if (protocol.constructor.name === 'ETH') return protocol as ETH
      }
    }
    return undefined
  }

  private _ethyStatusFieldsForSend(): EthyLocalStatusFields {
    const genesisHex = this._options?.status?.genesisHash
    const genesisHash =
      genesisHex !== undefined
        ? hexToBytes(
            (genesisHex.startsWith('0x') ? genesisHex : `0x${genesisHex}`) as `0x${string}`,
          )
        : new Uint8Array(32)
    const parseNum = (s: string | undefined): bigint | undefined =>
      s !== undefined && s.length > 0 ? BigInt(s) : undefined
    const parseMask = (s: string | undefined): number | undefined => {
      if (s === undefined || s.length === 0) return undefined
      if (s.startsWith('0x')) return Number.parseInt(s, 16)
      return Number.parseInt(s, 10)
    }
    const rootHex = this._ethyLocal.basePivotStateRoot
    const basePivotBlock = parseNum(this._ethyLocal.basePivotBlock)
    let balEarliestBlock = parseNum(this._ethyLocal.balEarliestBlock)
    let balLatestBlock = parseNum(this._ethyLocal.balLatestBlock)

    const rolling = this._rollingStore.contiguousRange()
    const diskHeal = this._ethyChunks.getDiskHealWindow()
    if (rolling !== null || diskHeal !== undefined) {
      let actualEarliest: bigint | undefined
      let actualLatest: bigint | undefined
      if (rolling !== null && diskHeal !== undefined) {
        if (
          diskHeal.latest + 1n >= rolling.earliestBlock &&
          rolling.latestBlock + 1n >= diskHeal.earliest
        ) {
          actualEarliest =
            diskHeal.earliest < rolling.earliestBlock ? diskHeal.earliest : rolling.earliestBlock
          actualLatest =
            diskHeal.latest > rolling.latestBlock ? diskHeal.latest : rolling.latestBlock
        } else {
          actualEarliest = rolling.earliestBlock
          actualLatest = rolling.latestBlock
        }
      } else if (rolling !== null) {
        actualEarliest = rolling.earliestBlock
        actualLatest = rolling.latestBlock
      } else if (diskHeal !== undefined) {
        actualEarliest = diskHeal.earliest
        actualLatest = diskHeal.latest
      }
      if (actualEarliest !== undefined && actualLatest !== undefined) {
        balEarliestBlock = actualEarliest
        balLatestBlock = actualLatest
      }
    } else if (this._ethyChunks.hasPivotAccountsDir() && basePivotBlock !== undefined) {
      balEarliestBlock = basePivotBlock
      balLatestBlock = basePivotBlock
    }

    return {
      genesisHash,
      basePivotBlock,
      basePivotStateRoot:
        rootHex !== undefined
          ? hexToBytes((rootHex.startsWith('0x') ? rootHex : `0x${rootHex}`) as `0x${string}`)
          : undefined,
      bucketsBitmask: parseMask(this._ethyLocal.bucketsBitmask),
      balEarliestBlock,
      balLatestBlock,
      latestBlockHash:
        this._ethyLocal.latestBlockHash !== undefined
          ? hexToBytes(
              (this._ethyLocal.latestBlockHash.startsWith('0x')
                ? this._ethyLocal.latestBlockHash
                : `0x${this._ethyLocal.latestBlockHash}`) as `0x${string}`,
            )
          : undefined,
      storageBucketsBitmask: parseMask(this._ethyLocal.storageBucketsBitmask),
      codeBucketsBitmask: parseMask(this._ethyLocal.codeBucketsBitmask),
      trieBucketsBitmask: parseMask(this._ethyLocal.trieBucketsBitmask),
    }
  }

  private _workerEthyStatusFromRemote(remote: EthyPeerStatus): WorkerEthyPeerStatus {
    return {
      basePivotBlock: remote.basePivotBlock.toString(),
      basePivotStateRoot: bytesToHex(remote.basePivotStateRoot),
      bucketsBitmask: remote.bucketsBitmask.toString(),
      balEarliestBlock: remote.balEarliestBlock.toString(),
      balLatestBlock: remote.balLatestBlock.toString(),
      latestBlockHash: bytesToHex(remote.latestBlockHash),
      storageBucketsBitmask: remote.storageBucketsBitmask.toString(),
      codeBucketsBitmask: remote.codeBucketsBitmask.toString(),
      trieBucketsBitmask: remote.trieBucketsBitmask.toString(),
    }
  }

  private _witnessThrottleForPeer(peerKey: string): EthyWitnessServeThrottle {
    let row = this._ethyWitnessThrottles.get(peerKey)
    if (row === undefined) {
      row = { windowStartMs: 0, count: 0 }
      this._ethyWitnessThrottles.set(peerKey, row)
    }
    return row
  }

  private _ingestSubtreeRootsMessage(payload: unknown): void {
    if (!Array.isArray(payload) || payload.length < 3) return
    const anchor = payload[1]
    if (!(anchor instanceof Uint8Array)) return
    const anchorBlock = bytesToBigInt(anchor)
    this._ethySubtreeBook.ingest(anchorBlock, payload[2])
  }

  private _broadcastEthyPexQueries(): void {
    const desired = this._networkProfile?.desiredEthyBucketsMask ?? 0
    if (desired === 0) return
    for (const peer of this._rlpx?.getPeers() ?? []) {
      const peerId = peer.getId()
      if (peerId === null) continue
      const ethy = this._findEthy(peerId)
      if (ethy === undefined) continue
      const reqId = this._ethyPexReqId++
      const reqIdField = bigIntToUnpaddedBytes(reqId)
      const req: Input[] = [reqIdField, bigIntToUnpaddedBytes(16n), intToUnpaddedBytes(desired)]
      this._trackEthyPexRequest(peerId, reqIdField)
      ethy.sendMessage(EthyMessageCodes.GET_ETHY_PEERS, req)
    }
  }

  private _pexReqKey(reqField: Uint8Array): string {
    return bytesToUnprefixedHex(reqField)
  }

  private _trackEthyPexRequest(peerId: Uint8Array, reqField: Uint8Array): void {
    const key = bytesToUnprefixedHex(peerId)
    let set = this._ethyPexOutstanding.get(key)
    if (set === undefined) {
      set = new Set()
      this._ethyPexOutstanding.set(key, set)
    }
    set.add(this._pexReqKey(reqField))
    if (set.size > 64) {
      const drop = set.values().next().value
      if (drop !== undefined) set.delete(drop)
    }
  }

  private _onRemoteEthyStatus(peer: Peer, remote: EthyPeerStatus): void {
    const peerId = peer.getId()
    if (peerId === null || this._localNodeId === null) return
    const tcp = peer.advertisedTcpEndpoint()
    const address = tcp?.address ?? '127.0.0.1'
    const tcpPort = tcp?.tcpPort ?? 0
    const udpPort = tcpPort
    const reachability = peer.inbound ? 'unverified' : 'verified_inbound'
    this._ethyKnown.upsertFromStatus(peerId, address, tcpPort, udpPort, remote, reachability)
    if (peer.inbound) {
      this._maybeEnqueueReachabilityProbe(peerId, address, tcpPort)
    }
    this._rlpx?.enforceEthyPeerPolicy(peer)
    const peerKey = bytesToUnprefixedHex(peerId)
    if (!this._ethyPexSent.has(peerKey)) {
      this._ethyPexSent.add(peerKey)
      const ethy = this._findEthy(peerId)
      if (ethy !== undefined) {
        const desired = this._networkProfile?.desiredEthyBucketsMask ?? 0
        const reqId = this._ethyPexReqId++
        const reqIdField = bigIntToUnpaddedBytes(reqId)
        const req: Input[] = [reqIdField, bigIntToUnpaddedBytes(16n)]
        if (desired !== 0) {
          req.push(intToUnpaddedBytes(desired))
        }
        this._trackEthyPexRequest(peerId, reqIdField)
        ethy.sendMessage(EthyMessageCodes.GET_ETHY_PEERS, req)
      }
    }
  }

  private _consumeEthyPeers(payload: unknown, sender: Peer): void {
    if (!Array.isArray(payload) || payload.length < 2) return
    const reqField = payload[0]
    if (!(reqField instanceof Uint8Array)) return
    const senderId = sender.getId()
    if (senderId === null) return
    const senderKey = bytesToUnprefixedHex(senderId)
    const outstanding = this._ethyPexOutstanding.get(senderKey)
    const reqKey = this._pexReqKey(reqField)
    if (outstanding === undefined || !outstanding.has(reqKey)) return
    outstanding.delete(reqKey)
    const peers = payload[1]
    if (!Array.isArray(peers) || this._localNodeId === null || this._rlpx === null) return
    const senderEp = sender.endpointTcp()
    const allowPrivateTargets = senderEp !== undefined && isLoopbackNormalized(senderEp.address)
    let processed = 0
    for (const row of peers) {
      if (processed >= 32) break
      if (!Array.isArray(row) || row.length < 4) continue
      const peerId = row[0]
      const addressBytes = row[1]
      const tcpPortField = row[2]
      const udpPortField = row[3]
      if (!(peerId instanceof Uint8Array) || peerId.length !== 64) continue
      if (!(addressBytes instanceof Uint8Array) || !(tcpPortField instanceof Uint8Array)) continue
      if (!(udpPortField instanceof Uint8Array)) continue
      if (tcpPortField.length > 4 || udpPortField.length > 4) continue
      const address = new TextDecoder().decode(addressBytes)
      if (net.isIP(address) === 0) continue
      if (!allowPrivateTargets && !isPublicRoutableIp(address)) continue
      const tcpPort = bytesToInt(tcpPortField)
      const udpPort = bytesToInt(udpPortField)
      if (tcpPort < 1 || tcpPort > 65_535 || udpPort < 0 || udpPort > 65_535) continue
      if (bytesToUnprefixedHex(peerId) === bytesToUnprefixedHex(this._localNodeId)) continue
      this._ethyKnown.noteDialFromPex(peerId, address, tcpPort, udpPort)
      processed++
      void this._rlpx.connect({ id: peerId, address, tcpPort, udpPort }).catch(() => {})
    }
  }

  private _broadcastEthySubtreeRoots(anchorBlock: bigint, groups: Input[]): void {
    const rlp: Input[] = [new Uint8Array(0), bigIntToUnpaddedBytes(anchorBlock), groups]
    const anchorKey = anchorBlock.toString()
    // Fingerprint payload so a post-reorg anchor replacement at the same height is still broadcast.
    const groupsSig = bytesToUnprefixedHex(RLP.encode(groups)).slice(0, 32)
    for (const peer of this._rlpx?.getPeers() ?? []) {
      const ethy = this._findEthyOnPeer(peer)
      if (ethy === undefined) continue
      const pid = peer.getId()
      if (!(pid instanceof Uint8Array)) continue
      const dedupe = `${bytesToUnprefixedHex(pid)}:${anchorKey}:${groupsSig}`
      if (this._ethySubtreeGossipDedupe.has(dedupe)) continue
      this._ethySubtreeGossipDedupe.add(dedupe)
      if (this._ethySubtreeGossipDedupe.size > 2048) {
        const drop = this._ethySubtreeGossipDedupe.values().next().value
        if (drop !== undefined) this._ethySubtreeGossipDedupe.delete(drop)
      }
      try {
        ethy.sendMessage(EthyMessageCodes.SUBTREE_ROOTS, rlp)
      } catch {
        /* ignore */
      }
    }
  }

  private _broadcastEthyStatus(): void {
    const fields = this._ethyStatusFieldsForSend()
    for (const peer of this._rlpx?.getPeers() ?? []) {
      for (const protocol of peer.getProtocols()) {
        if (protocol.constructor.name !== 'ETHY') continue
        const ethy = protocol as ETHY
        ethy.setLocalStatusFields(fields)
        try {
          ethy.sendStatus(fields)
        } catch {
          /* ignore */
        }
      }
    }
  }

  private _tryServeEthyGet(peer: Peer, msgCode: number, payload: Uint8Array): boolean {
    const name = EthyMessageCodeNames[msgCode as EthyMessageCodes]
    if (name === undefined || !name.startsWith('GET_')) return false
    if (deferEthyWitnessToMain(this._ethyLiveProofMode, name)) return false
    const ethy = this._findEthyOnPeer(peer)
    if (ethy === undefined || this._localNodeId === null) return false
    let decoded: unknown
    try {
      decoded = RLP.decode(payload)
    } catch {
      return false
    }
    const excludeId = peer.getId() ?? undefined
    const peerKey = excludeId !== undefined ? bytesToUnprefixedHex(excludeId) : ''
    const remote = ethy.peerStatus()
    const effectiveMask = this._ethyDemotedPeers.has(peerKey) ? 0 : (remote?.bucketsBitmask ?? 0)
    const knownPeers =
      this._ethyDemotedPeers.size === 0
        ? this._ethyKnown.list()
        : this._ethyKnown
            .list()
            .filter((r) => !this._ethyDemotedPeers.has(bytesToUnprefixedHex(r.peerId)))
    const senderEp = peer.endpointTcp()
    const allowPrivatePexTargets = senderEp !== undefined && isLoopbackNormalized(senderEp.address)
    const served = tryServeEthyGet(
      this._ethyChunks,
      this._rollingStore,
      knownPeers,
      this._localNodeId,
      excludeId,
      name,
      decoded,
      this._sharedCode,
      this._ethyStorage,
      {
        witnessStore: this._ethyWitnessStore,
        subtreeBook: this._ethySubtreeBook,
        remoteBucketsBitmask: effectiveMask,
        witnessThrottle: this._witnessThrottleForPeer(peerKey),
        allowPrivatePexTargets,
        ethyServeChunks: this._ethyServeChunks,
      },
    )
    if (served === undefined) return false
    if (served.metric === 'pex') {
      this._pexActivityMs.set(peerKey, Date.now())
    }
    try {
      ethy.sendMessage(served.code, served.rlp as Input)
      this._serving.totalRequestsServed++
      this._serving.totalBytesServed += served.bytesEstimate
      this._serving.ethyBytesServed += served.bytesEstimate
      if (served.metric === 'chunk') this._serving.ethyChunksServed++
      if (served.metric === 'bal') this._serving.ethyBalBlocksServed++
      if (served.metric === 'storage') this._serving.ethyStorageServed++
      if (served.metric === 'code') this._serving.ethyCodesServed++
      if (served.metric === 'witness') this._serving.ethyWitnessesServed++
      return true
    } catch {
      return false
    }
  }

  private _findEthyOnPeer(peer: Peer): ETHY | undefined {
    for (const protocol of peer.getProtocols()) {
      if (protocol.constructor.name === 'ETHY') return protocol as ETHY
    }
    return undefined
  }

  private _findEthy(peerId: Uint8Array): ETHY | undefined {
    const key = bytesToUnprefixedHex(peerId)
    for (const p of this._rlpx?.getPeers() ?? []) {
      const rawId = p.getId()
      if (!(rawId instanceof Uint8Array) || bytesToUnprefixedHex(rawId) !== key) continue
      return this._findEthyOnPeer(p)
    }
    return undefined
  }

  private _sendEthy(peerId: Uint8Array, code: number, payload: Uint8Array): void {
    const ethy = this._findEthy(peerId)
    if (!ethy) throw new Error('No ETHY session for peer')
    if (code === EthyMessageCodes.GET_ETHY_PEERS) {
      try {
        const decoded = RLP.decode(payload)
        if (Array.isArray(decoded) && decoded[0] instanceof Uint8Array) {
          this._trackEthyPexRequest(peerId, decoded[0])
        }
      } catch {
        /* ignore malformed outbound PEX request */
      }
    }
    ethy.sendMessage(code as EthyMessageCodes, RLP.decode(payload))
  }

  private _findSnap(peerId: Uint8Array): SNAP | undefined {
    const key = bytesToUnprefixedHex(peerId)
    for (const p of this._rlpx?.getPeers() ?? []) {
      const rawId = p.getId()
      if (!(rawId instanceof Uint8Array) || bytesToUnprefixedHex(rawId) !== key) continue
      for (const protocol of p.getProtocols()) {
        if (protocol.constructor.name === 'SNAP') return protocol as SNAP
      }
    }
    return undefined
  }

  private _sendEth(peerId: Uint8Array, code: number, payload: Uint8Array): void {
    const eth = this._findEth(peerId)
    if (!eth) {
      this._pushDiagnostic(
        'warn',
        `No ETH session for peer ${bytesToUnprefixedHex(peerId).slice(0, 8)}`,
      )
      return
    }
    eth.sendMessage(code as never, RLP.decode(payload))
  }

  private _sendSnap(peerId: Uint8Array, code: number, payload: Uint8Array): void {
    const snap = this._findSnap(peerId)
    if (!snap) {
      this._pushDiagnostic(
        'warn',
        `No SNAP session for peer ${bytesToUnprefixedHex(peerId).slice(0, 8)}`,
      )
      return
    }
    snap.sendMessage(code as never, RLP.decode(payload))
  }

  private _sendBlockRangeUpdateToPeer(eth: ETH): void {
    if (!this._advertiseBlockRangeInStatus || this._blockRange === null) return
    if (eth.getVersion() < 69) return
    const { earliest, latest, latestHash } = this._blockRange
    eth.sendMessage(EthMessageCodes.BLOCK_RANGE_UPDATE, [earliest, latest, latestHash])
  }

  private _broadcastBlockRange(): void {
    if (!this._advertiseBlockRangeInStatus || this._blockRange === null || this._rlpx === null) {
      return
    }
    for (const peer of this._rlpx.getPeers()) {
      for (const protocol of peer.getProtocols()) {
        if (protocol.constructor.name !== 'ETH') continue
        this._sendBlockRangeUpdateToPeer(protocol as ETH)
      }
    }
  }

  private _verifiedEthPeerCount(): number {
    let count = 0
    for (const peer of this._rlpx?.getPeers() ?? []) {
      for (const protocol of peer.getProtocols()) {
        if (protocol.constructor.name !== 'ETH') continue
        const head = (protocol as ETH).peerStatusHead()
        if (head?.bestHash !== undefined && head.bestHash.length === 32) {
          count++
          break
        }
      }
    }
    return count
  }

  private _emitTelemetry(): void {
    const peers: WorkerTelemetrySnapshot['peers'] = []
    for (const peer of this._rlpx?.getPeers() ?? []) {
      const rawId = peer.getId()
      if (!(rawId instanceof Uint8Array)) continue
      const id = bytesToUnprefixedHex(rawId)
      const hello = peer.getHelloMessage()
      let bestHash: string | undefined
      let latestBlock: string | undefined
      for (const protocol of peer.getProtocols()) {
        if (protocol.constructor.name !== 'ETH') continue
        const head = (protocol as ETH).peerStatusHead()
        if (head?.bestHash === undefined || head.bestHash.length !== 32) continue
        bestHash = bytesToHex(head.bestHash)
        if (head.latestBlock !== undefined) {
          latestBlock = head.latestBlock.toString()
        }
        break
      }

      const protocols = peer.getProtocols()
      const tcpEnd = peer.endpointTcp()
      const dptPeer = this._dpt?.getPeer(id)
      const address = tcpEnd?.address ?? dptPeer?.address
      const tcpPort = tcpEnd?.tcpPort ?? dptPeer?.tcpPort ?? undefined
      const udpPort = dptPeer?.udpPort ?? tcpPort
      let ethyStatus: WorkerEthyPeerStatus | undefined
      for (const protocol of protocols) {
        if (protocol.constructor.name === 'ETHY') {
          const remote = (protocol as ETHY).peerStatus()
          if (remote !== null) ethyStatus = this._workerEthyStatusFromRemote(remote)
        }
      }
      peers.push({
        id,
        clientId: hello?.clientId ?? '',
        snapSession: protocols.some((p) => p.constructor.name === 'SNAP'),
        ethySession: protocols.some((p) => p.constructor.name === 'ETHY'),
        ...(ethyStatus !== undefined ? { ethyStatus } : {}),
        caps:
          protocols.length > 0
            ? protocols.map((p) => {
                if (p.constructor.name === 'ETH') return `eth/${(p as ETH).getVersion()}`
                if (p.constructor.name === 'ETHY') return `ethy/${(p as ETHY).getVersion()}`
                return `snap/${(p as SNAP).getVersion()}`
              })
            : (hello?.capabilities.map((c) => `${c.name}/${c.version}`) ?? []),
        rttMs: this._peerRtt.get(id),
        bestHash,
        latestBlock,
        address,
        udpPort,
        tcpPort,
      })
    }
    if (this._dpt !== null) {
      this._discoveryMetrics.setTablePeers(this._dpt.getPeers().length)
    }
    const endpointSnap = this._dpt?.externalEndpointSnapshot()
    const snapshot: WorkerTelemetrySnapshot = {
      peers,
      diagnostics: [...this._diagnostics],
      discovery: this._discoveryMetrics.snapshot(),
      serving: this._buildServingTelemetry(),
      nat: {
        ...this._natSnapshot,
        inboundAccepted: this._inboundPublicIps.size,
        externalIp: this._natSnapshot.externalIp ?? endpointSnap?.address,
        observedUdpPort: endpointSnap?.udpPort ?? this._natSnapshot.observedUdpPort,
        natHint: endpointSnap?.natHint,
      },
    }
    this._post({ type: 'telemetry', snapshot })
  }

  private _maybeEnqueueReachabilityProbe(
    peerId: Uint8Array,
    address: string,
    tcpPort: number,
  ): void {
    const existing = this._ethyKnown.get(peerId)
    if (
      existing !== undefined &&
      existing.address === address &&
      existing.tcpPort === tcpPort &&
      existing.reachability !== 'unverified'
    ) {
      return
    }
    if (tcpPort === 0) {
      this._ethyKnown.noteProbe(peerId, 'outbound_only', Date.now())
      return
    }
    const isLoopback = isLoopbackNormalized(address)
    const probeOk = isPublicRoutableIp(address) || isLoopback
    if (!probeOk) {
      this._ethyKnown.noteProbe(peerId, 'outbound_only', Date.now())
      return
    }
    const now = Date.now()
    const key = isLoopback ? `${address}:${tcpPort}` : address
    const cooled = this._probeCoolDownByKey.get(key) ?? 0
    if (now < cooled) return
    if (this._probeCoolDownByKey.size > 4096) {
      for (const [k, until] of this._probeCoolDownByKey) {
        if (until <= now) this._probeCoolDownByKey.delete(k)
      }
    }
    this._probeCoolDownByKey.set(key, now + 600_000)
    this._probeQueue.push({ peerId, address, tcpPort })
    this._pumpProbeQueue()
  }

  private _pumpProbeQueue(): void {
    while (this._probesInFlight < 4 && this._probeQueue.length > 0) {
      const job = this._probeQueue.shift()
      if (job === undefined) break
      this._probesInFlight++
      const startedAt = Date.now()
      void probeTcpReachability(job.address, job.tcpPort, 2000)
        .then((ok) => {
          this._ethyKnown.noteProbe(
            job.peerId,
            ok ? 'verified_inbound' : 'outbound_only',
            startedAt,
          )
        })
        .finally(() => {
          this._probesInFlight--
          this._pumpProbeQueue()
        })
    }
  }

  private _rendezvousIdleRotation(): void {
    if (this._rlpx === null || !this._ethyRendezvousMode) return
    const maxInbound = this._networkProfile?.maxInboundPeers
    if (maxInbound === undefined || maxInbound <= 0) return
    let inboundCount = 0
    for (const p of this._rlpx.getPeers()) {
      if (p.inbound) inboundCount++
    }
    if (inboundCount <= maxInbound * 0.75) return
    const now = Date.now()
    let rotated = 0
    const knownRows = new Map(
      this._ethyKnown.list().map((r) => [bytesToUnprefixedHex(r.peerId), r]),
    )
    for (const peer of this._rlpx.getPeers()) {
      if (rotated >= 4) break
      if (!peer.inbound) continue
      const pid = peer.getId()
      if (!(pid instanceof Uint8Array)) continue
      const key = bytesToUnprefixedHex(pid)
      const row = knownRows.get(key)
      // Never drop active verified custodians during idle rotation.
      if (row?.reachability === 'verified_inbound' && row.bucketsBitmask !== 0) continue
      const lastPex = this._pexActivityMs.get(key) ?? 0
      const probed = row?.lastProbeMs ?? 0
      if (probed === 0 || lastPex === 0) continue
      if (now - lastPex < 30_000) continue
      peer.disconnect(DISCONNECT_REASON.CLIENT_QUITTING)
      rotated++
    }
  }

  private async _stop(): Promise<void> {
    if (this._telemetryTimer !== null) {
      clearInterval(this._telemetryTimer)
      this._telemetryTimer = null
    }
    if (this._rendezvousRotateTimer !== null) {
      clearInterval(this._rendezvousRotateTimer)
      this._rendezvousRotateTimer = null
    }
    const nat = this._natManager
    this._natManager = null
    if (nat !== null) {
      await nat.stop().catch(() => {})
    }
    this._dpt?.setDiscoveryMode('off')
    this._rlpx?.destroy()
    this._dpt?.destroy()
    this._rlpx = null
    this._dpt = null
    this._post({ type: 'stopped' })
  }
}
