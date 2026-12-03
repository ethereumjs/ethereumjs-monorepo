import * as fs from 'node:fs'

const MAX_CONCURRENT_DISK_READS = 4
const MAX_OPEN_SLAB_FDS = 32
let diskReadsInFlight = 0

const slabFdCache = new Map<string, number>()

/** Sync slice read with LRU-bounded fd reuse and global in-flight backpressure (`WP-19`). */
export function readSlabSliceBounded(
  journalPath: string,
  byteOffset: number,
  byteLength: number,
): Uint8Array {
  if (diskReadsInFlight >= MAX_CONCURRENT_DISK_READS) {
    return readSlabSliceFresh(journalPath, byteOffset, byteLength)
  }
  diskReadsInFlight++
  try {
    let fd = slabFdCache.get(journalPath)
    if (fd === undefined) {
      while (slabFdCache.size >= MAX_OPEN_SLAB_FDS) {
        const oldestPath = slabFdCache.keys().next().value as string | undefined
        if (oldestPath === undefined) break
        const oldestFd = slabFdCache.get(oldestPath)
        slabFdCache.delete(oldestPath)
        if (oldestFd !== undefined) {
          try {
            fs.closeSync(oldestFd)
          } catch {
            // ignore
          }
        }
      }
      fd = fs.openSync(journalPath, 'r')
      slabFdCache.set(journalPath, fd)
    } else {
      slabFdCache.delete(journalPath)
      slabFdCache.set(journalPath, fd)
    }
    const out = Buffer.alloc(byteLength)
    try {
      fs.readSync(fd, out, 0, byteLength, byteOffset)
    } catch {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
      slabFdCache.delete(journalPath)
      return readSlabSliceFresh(journalPath, byteOffset, byteLength)
    }
    return new Uint8Array(out)
  } finally {
    diskReadsInFlight--
  }
}

function readSlabSliceFresh(
  journalPath: string,
  byteOffset: number,
  byteLength: number,
): Uint8Array {
  const fd = fs.openSync(journalPath, 'r')
  const out = Buffer.alloc(byteLength)
  try {
    fs.readSync(fd, out, 0, byteLength, byteOffset)
  } finally {
    fs.closeSync(fd)
  }
  return new Uint8Array(out)
}

/** Test-only: reset caches between cases. */
export function _resetBoundedDiskReadForTests(): void {
  for (const fd of slabFdCache.values()) {
    try {
      fs.closeSync(fd)
    } catch {
      // ignore
    }
  }
  slabFdCache.clear()
  diskReadsInFlight = 0
}
