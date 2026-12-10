export type GracefulShutdownDeps = {
  stopRpc?: () => Promise<void>
  stopHealth?: () => Promise<void>
  stopAi?: () => Promise<void>
  stopCoordinator?: () => void | Promise<void>
  stopConsensus?: () => void
  flushDirty?: () => void | Promise<void>
  flushSubtree?: () => Promise<void>
  stopFlightRecorder?: () => void
  stopDiskWatchdog?: () => void
  stopTelemetry?: () => void
  releaseLock?: () => void
}

async function runStep(step: void | Promise<void> | undefined): Promise<void> {
  if (step === undefined) return
  await step
}

let shutdownPromise: Promise<void> | undefined

export function runGracefulShutdown(
  deps: GracefulShutdownDeps,
  opts?: { timeoutMs?: number },
): Promise<void> {
  if (shutdownPromise !== undefined) return shutdownPromise
  const timeoutMs = opts?.timeoutMs ?? 5_000

  shutdownPromise = (async () => {
    const work = (async () => {
      await Promise.allSettled([
        runStep(deps.stopRpc?.()),
        runStep(deps.stopHealth?.()),
        runStep(deps.stopAi?.()),
      ])
      await runStep(deps.stopCoordinator?.())
      deps.stopConsensus?.()
      await runStep(deps.flushDirty?.())
      await runStep(deps.flushSubtree?.())
      deps.stopFlightRecorder?.()
      deps.stopDiskWatchdog?.()
      deps.stopTelemetry?.()
    })()

    const timer = new Promise<void>((resolve) => {
      const t = setTimeout(resolve, timeoutMs)
      t.unref?.()
    })
    await Promise.race([work, timer])
    deps.releaseLock?.()
  })()

  return shutdownPromise
}

export function installShutdownSignals(run: () => Promise<void>, releaseLock?: () => void): void {
  let armed = false
  const handler = (signal: string) => {
    if (!armed) {
      armed = true
      void run()
      return
    }
    releaseLock?.()
    process.exit(130)
  }
  process.once('SIGINT', () => handler('SIGINT'))
  process.once('SIGTERM', () => handler('SIGTERM'))
  if (process.platform === 'win32') {
    process.once('SIGBREAK', () => handler('SIGBREAK'))
  }
}
