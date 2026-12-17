interface Task {
  priority: number
  fn: Function
}

/** Run async tasks with priority ordering and concurrency limits. */
export class PrioritizedTaskExecutor {
  /** The maximum size of the pool */
  private maxPoolSize: number
  /** The current size of the pool */
  private currentPoolSize: number
  /** The task queue */
  private queue: Task[]

  /** @param maxPoolSize Maximum concurrent tasks; additional work waits in a priority queue. */
  constructor(maxPoolSize: number) {
    this.maxPoolSize = maxPoolSize
    this.currentPoolSize = 0
    this.queue = []
  }

  /**
   * Run `fn` immediately when pool capacity allows; otherwise enqueue by `priority`.
   *
   * `fn` receives a callback that must run when the async work finishes to free a pool slot.
   */
  executeOrQueue(priority: number, fn: Function) {
    if (this.currentPoolSize < this.maxPoolSize) {
      this.currentPoolSize++
      fn(() => {
        this.currentPoolSize--
        if (this.queue.length > 0) {
          this.queue.sort((a, b) => b.priority - a.priority)
          const item = this.queue.shift()
          this.executeOrQueue(item!.priority, item!.fn)
        }
      })
    } else {
      this.queue.push({ priority, fn })
    }
  }

  /** True when no tasks are currently executing (queue may still hold pending work). */
  finished(): boolean {
    return this.currentPoolSize === 0
  }
}
