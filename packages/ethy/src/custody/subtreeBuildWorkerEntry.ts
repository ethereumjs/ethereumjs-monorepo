import { parentPort } from 'node:worker_threads'

import { type ShardSubtreeSummary, buildShardSubtreeFromSortedStream } from '@ethereumjs/mpt'

import { ethyKeccak256 } from '../crypto/keccak.ts'
import { BulkShardWriter, removeShardFiles } from './bulkShardWriter.ts'
import { streamSortedSubtreeShardRows } from './subtreeSlabBuild.ts'

export type ShardBuildRequest = {
  id: number
  journalFiles: string[]
  bucket: number
  shard: number
  shardsDir: string
  externalLeaves: boolean
  omitLeafNodes?: boolean
}

export type ShardBuildResponse =
  | { id: number; ok: true; summary: ShardSubtreeSummary }
  | { id: number; ok: false; error: string }

/** Build one depth-2 shard subtree (`sXX.seg` + `sXX.idx`) in a single streaming bulk pass. */
export async function executeShardBuildJob(
  req: Omit<ShardBuildRequest, 'id'>,
): Promise<ShardSubtreeSummary> {
  const writer = new BulkShardWriter(req.shardsDir, req.shard)
  try {
    const summary = await buildShardSubtreeFromSortedStream(
      streamSortedSubtreeShardRows(req.journalFiles, req.bucket, req.shard),
      {
        bucket: req.bucket,
        shard: req.shard,
        store: writer,
        keccak256: ethyKeccak256,
        externalLeaves: req.externalLeaves,
        omitLeafNodes: req.omitLeafNodes === true,
      },
    )
    if (summary.kind === 'branch' && writer.recordCount() > 0) {
      writer.finish()
    } else {
      writer.abort()
      removeShardFiles(req.shardsDir, req.shard)
    }
    return summary
  } catch (err) {
    writer.abort()
    throw err
  }
}

if (parentPort !== null) {
  const port = parentPort
  port.on('message', async (req: ShardBuildRequest) => {
    try {
      const summary = await executeShardBuildJob(req)
      const res: ShardBuildResponse = { id: req.id, ok: true, summary }
      port.postMessage(res)
    } catch (err) {
      const res: ShardBuildResponse = {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
      port.postMessage(res)
    }
  })
}
