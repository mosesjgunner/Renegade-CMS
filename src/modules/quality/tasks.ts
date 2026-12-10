import type { TaskConfig } from 'payload'

import { executeQualityScan } from './service'

type QualityScanTask = {
  input: { scanId: string }
  output: { created: number; updated: number; reopened: number; resolved: number; findings: number }
}

export const qualityScanTask: TaskConfig<QualityScanTask> = {
  slug: 'quality-scan',
  label: 'Scan local content quality',
  inputSchema: [{ name: 'scanId', type: 'text', required: true }],
  outputSchema: [
    { name: 'created', type: 'number', required: true },
    { name: 'updated', type: 'number', required: true },
    { name: 'reopened', type: 'number', required: true },
    { name: 'resolved', type: 'number', required: true },
    { name: 'findings', type: 'number', required: true },
  ],
  retries: { attempts: 2, backoff: { delay: 250, type: 'exponential' } },
  concurrency: ({ input }) => `quality-scan:${String(input.scanId)}`,
  handler: async ({ input, req }) => {
    // HARD-07 F7-9: a deleted scan record is a permanent failure — no
    // retry can bring it back — so complete with an empty summary
    // instead of spending the retry ladder on it (the media podcast
    // tasks' pattern). Errors from a scan that exists stay thrown and
    // retryable.
    const scan = await req.payload
      .findByID({
        collection: 'quality-scans' as never,
        id: input.scanId,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    if (!scan) return { output: { created: 0, updated: 0, reopened: 0, resolved: 0, findings: 0 } }
    return { output: await executeQualityScan(req.payload, input) }
  },
}

export const qualityTasks = [qualityScanTask]
