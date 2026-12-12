import { writeFileSync } from 'node:fs'
import { getPayload } from 'payload'
import config from '../../src/payload.config'
import { runQueueOnce } from '../../src/modules/operations/job-runner'

const [ids, sessionId, marker] = process.argv.slice(2)
const payload = await getPayload({ config })
if (marker) {
  const hooks = payload.collections.orders.config.hooks
  hooks.afterChange = [
    ...(hooks.afterChange ?? []),
    async ({ doc, operation }) => {
      const session = doc.checkoutSession
      if (operation === 'create' && String(session?.id ?? session) === sessionId) {
        writeFileSync(marker, 'ORDER_INSERTED_BEFORE_COMMIT')
        await new Promise<never>(() => setInterval(() => {}, 1000))
      }
      return doc
    },
  ]
}
try {
  await runQueueOnce(payload, {
    queue: 'commerce',
    schedules: false,
    limit: 4,
    where: { id: { in: ids.split(',') } },
  })
} finally {
  await payload.db.destroy?.()
}
process.exit(0)
