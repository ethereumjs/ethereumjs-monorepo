import { pathToFileURL } from 'node:url'
import { MessageChannel, Worker } from 'node:worker_threads'

import { Devp2pWorkerClient } from './client.ts'
import { Devp2pWorkerHost } from './host.ts'
import {
  resolveThreadedNetworkModuleUrl,
  resolveWorkerEntryPath,
  workerExecArgv,
} from './resolveEntry.ts'

import type { ThreadedNetworkInitOptions } from './protocol.ts'

function defaultWorkerModuleUrl(): string | undefined {
  const filename = (globalThis as { __filename?: string }).__filename
  if (filename === undefined) return undefined
  return pathToFileURL(filename).href
}

export { Devp2pWorkerClient } from './client.ts'
export { Devp2pWorkerHost } from './host.ts'
export { resolveThreadedNetworkModuleUrl } from './resolveEntry.ts'
export type {
  ThreadedEthStatusFields,
  ThreadedNetworkInitOptions,
  WorkerChainId,
  WorkerDiagnosticEntry,
  WorkerDiscoverySnapshot,
  WorkerPeerSnapshot,
  WorkerServingSnapshot,
  WorkerTelemetrySnapshot,
  WorkerNatSnapshot,
  WorkerVerifiedEndpoint,
} from './protocol.ts'
export type { ServableBlockBundle } from '../serve/rollingBlockStore.ts'

export type CreateThreadedNetworkOptions = ThreadedNetworkInitOptions & {
  /** Run host on a MessageChannel instead of a Worker (CI-friendly). */
  inProcess?: boolean
}

/**
 * Spawn a dedicated networking worker (or in-process host) and return the main-thread {@link Devp2pWorkerClient}.
 *
 * `inProcess: true` runs {@link Devp2pWorkerHost} on a `MessageChannel` (CI-friendly, no `Worker` spawn).
 * `goodCitizen` defaults to true on the host — see {@link ThreadedNetworkInitOptions.goodCitizen}.
 *
 * @param moduleUrl Pass `import.meta.url` from the caller when spawning a real `Worker` under ESM.
 */
export async function createThreadedNetwork(
  options: CreateThreadedNetworkOptions,
  moduleUrl?: string,
): Promise<Devp2pWorkerClient> {
  const { inProcess, ...initOptions } = options
  let client: Devp2pWorkerClient

  if (inProcess === true) {
    const channel = new MessageChannel()
    new Devp2pWorkerHost(channel.port1)
    client = new Devp2pWorkerClient(channel.port2)
  } else {
    const resolvedUrl = moduleUrl ?? defaultWorkerModuleUrl()
    if (resolvedUrl === undefined) {
      throw new Error(
        'createThreadedNetwork requires moduleUrl (import.meta.url) when spawning a Worker',
      )
    }
    const entry = resolveWorkerEntryPath(resolvedUrl)
    const worker = new Worker(entry, {
      execArgv: workerExecArgv(entry, resolvedUrl),
    })
    client = new Devp2pWorkerClient(worker)
  }

  const ready = new Promise<void>((resolve, reject) => {
    const onReady = () => {
      client.events.off('error', onError)
      resolve()
    }
    const onError = (err: Error) => {
      client.events.off('ready', onReady)
      client.stop()
      reject(err)
    }
    client.events.once('ready', onReady)
    client.events.once('error', onError)
  })

  client.init(initOptions)
  await client.start()
  await ready
  return client
}
