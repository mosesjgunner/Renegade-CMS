import type { TaskConfig } from 'payload'
import { executeMigrationRunBatch } from './service'
import * as ledger from './store'
import { queueJobGuarded } from '../../operations/job-admission'

type MigrationImportRunTask = {
  input: { runId: string }
  output: { runId: string; status: string }
}

/**
 * CSI-05A run worker. One invocation executes one bounded batch and
 * re-queues itself while the run is still 'running' — durable
 * progress lives in the run's checkpoint, not in the job, so a dead
 * worker, a closed browser, or a restarted process loses nothing
 * (M05). Pause/cancel are run-row states the batch loop honors
 * between batches; retries are 0 because the checkpoint IS the
 * recovery mechanism (a failed batch rolls its transaction back and
 * the next invocation resumes from the last committed checkpoint).
 */
export const migrationImportRunTask: TaskConfig<MigrationImportRunTask> = {
  slug: 'migration-import-run',
  label: 'Migration import run (CSI-05A)',
  inputSchema: [{ name: 'runId', type: 'text', required: true }],
  outputSchema: [
    { name: 'runId', type: 'text', required: true },
    { name: 'status', type: 'text', required: true },
  ],
  retries: 0,
  concurrency: ({ input }) => `migration.import:${String(input.runId)}`,
  handler: async ({ input, req }) => {
    const runId = String(input.runId)
    const run = await executeMigrationRunBatch(req.payload, runId)
    if (run.status === 'running') {
      await queueJobGuarded(req.payload, {
        task: 'migration-import-run',
        input: { runId },
        queue: 'operations',
      })
    }
    return { output: { runId, status: run.status } }
  },
  onFail: async ({ job, req }) => {
    const runId = String((job.input as { runId?: unknown })?.runId ?? '')
    if (!runId) return
    const run = await ledger.getRun(req.payload, runId).catch(() => null)
    if (run && (run.status === 'running' || run.status === 'queued'))
      await ledger
        .updateRun(req.payload, runId, { status: 'failed', finishedAt: true })
        .catch(() => undefined)
  },
}
