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

export async function runGracefulShutdown(
  deps: GracefulShutdownDeps,
  opts?: { timeoutMs?: number },
): Promise<void> {
  const timeoutMs = opts?.timeoutMs ?? 5_000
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

  let timerHandle: NodeJS.Timeout | undefined
  const timer = new Promise<void>((resolve) => {
    timerHandle = setTimeout(resolve, timeoutMs)
    timerHandle.unref?.()
  })
  try {
    await Promise.race([work, timer])
  } finally {
    if (timerHandle !== undefined) clearTimeout(timerHandle)
    deps.releaseLock?.()
  }
}

/**
 * Create an idempotent per-process shutdown runner so repeated triggers (TUI exit + signal)
 * share one in-flight graceful shutdown without latching across independent runs.
 */
export function createGracefulShutdown(
  getDeps: () => GracefulShutdownDeps,
  opts?: { timeoutMs?: number },
): () => Promise<void> {
  let inflight: Promise<void> | undefined
  return () => {
    if (inflight !== undefined) return inflight
    inflight = runGracefulShutdown(getDeps(), opts)
    return inflight
  }
}

export function installShutdownSignals(
  run: () => Promise<void>,
  releaseLock?: () => void,
): () => void {
  let armed = false
  const handler = (_signal: string) => {
    if (!armed) {
      armed = true
      void run()
      return
    }
    releaseLock?.()
    process.exit(130)
  }
  const onSigint = () => handler('SIGINT')
  const onSigterm = () => handler('SIGTERM')
  const onSigbreak = () => handler('SIGBREAK')
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)
  if (process.platform === 'win32') {
    process.on('SIGBREAK', onSigbreak)
  }
  return () => {
    process.off('SIGINT', onSigint)
    process.off('SIGTERM', onSigterm)
    if (process.platform === 'win32') {
      process.off('SIGBREAK', onSigbreak)
    }
  }
}
