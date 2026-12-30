import type { TaskConfig } from 'payload'
import { localIpfsEndpoint } from '../config'
import { sweepRasterExports } from './release'
import { jobsQueueScheduleGuard } from '../../operations/job-admission'

export const ipfsReleaseSweep: TaskConfig = {
  slug: 'rc411-public-export-sweep' as TaskConfig['slug'],
  label: 'Reconcile approved public exports and withdrawals',
  inputSchema: [],
  outputSchema: [{ name: 'checked', type: 'number', required: true }],
  schedule: [
    {
      cron: '27 */2 * * * *',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  concurrency: () => 'rc411-public-export-sweep',
  handler: async ({ req }) => ({ output: { checked: await sweepRasterExports(req.payload) } }),
}

export function optionalPublicExportTasks(): TaskConfig[] {
  return localIpfsEndpoint() && process.env.RENEGADE_IPFS_NODE_ID ? [ipfsReleaseSweep] : []
}
