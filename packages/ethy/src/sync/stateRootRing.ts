import { BAL_RETENTION_WINDOW_BLOCKS } from './blockCalendar.ts'

/** Compact in-RAM `blockNumber → stateRoot` index (WP-17 witness fold). */
export class StateRootRing {
  private readonly _cap = Number(BAL_RETENTION_WINDOW_BLOCKS)
  private readonly _roots = new Map<number, Uint8Array>()

  note(blockNumber: number, stateRoot: Uint8Array): void {
    this._roots.set(blockNumber, new Uint8Array(stateRoot))
    while (this._roots.size > this._cap) {
      const oldest = [...this._roots.keys()].reduce((a, b) => (a < b ? a : b))
      this._roots.delete(oldest)
    }
  }

  stateRootAt(block: number): Uint8Array | undefined {
    return this._roots.get(block)
  }
}
