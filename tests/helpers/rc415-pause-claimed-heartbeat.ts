import { writeFile } from 'node:fs/promises'
import { getPayload } from 'payload'

import config from '../../src/payload.config'
import { runQueueOnce } from '../../src/modules/operations/job-runner'
import { OPERATIONS_QUEUE } from '../../src/modules/operations/tasks'

const [jobId, marker] = process.argv.slice(2)
if (
  !jobId ||
  !marker ||
  !new URL(process.env.DATABASE_URL!).pathname.endsWith('_release_acceptance')
)
  throw new Error('A dedicated acceptance database, job, and private marker are required.')

const resolved = await config
const heartbeat = resolved.jobs.tasks?.find((task) => task.slug === 'operations-heartbeat')
if (!heartbeat) throw new Error('The heartbeat task must be registered.')

const payload = await getPayload({
  config: Promise.resolve({
    ...resolved,
    jobs: {
      ...resolved.jobs,
      tasks: resolved.jobs.tasks!.map((task) =>
        task === heartbeat
          ? {
              ...task,
              handler: async () => {
                await writeFile(marker, 'handler-entered\n', { flag: 'wx', mode: 0o600 })
                // Keep the child in the real runner until the parent terminates it.
                return new Promise<never>(() => {
                  setInterval(() => {}, 1000)
                })
              },
            }
          : task,
      ),
    },
  }),
})
try {
  await runQueueOnce(payload, {
    queue: OPERATIONS_QUEUE,
    limit: 1,
    schedules: false,
    where: { id: { equals: jobId } },
  })
  throw new Error('Expected to be killed while processing the job.')
} finally {
  await payload.destroy()
}
