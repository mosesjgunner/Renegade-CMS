/**
 * CARP-02 cross-process admission probe: boots a real Payload
 * instance in a separate process and fires N concurrent guarded
 * admissions at a probe queue, so the parent test can prove the
 * advisory-lock admission bound holds across processes, not just
 * within one Payload instance.
 *
 * Usage: node --import tsx tests/helpers/carp02-admission-process.ts <queue> <attempts>
 * Prints: ADMITTED=<n> REFUSED=<n>
 */
import { getPayload } from 'payload'

import config from '../../src/payload.config'
import { queueJobGuarded } from '../../src/modules/operations/job-admission'

const queue = process.argv[2]
const attempts = Number(process.argv[3] ?? '0')
if (!queue || !Number.isInteger(attempts) || attempts <= 0) {
  console.error('usage: carp02-admission-process <queue> <attempts>')
  process.exit(2)
}

const payload = await getPayload({ config })
const results = await Promise.allSettled(
  Array.from({ length: attempts }, () =>
    queueJobGuarded(payload, {
      task: 'operations-heartbeat',
      queue,
      input: {},
    } as never),
  ),
)
const admitted = results.filter((r) => r.status === 'fulfilled').length
console.log(`ADMITTED=${admitted} REFUSED=${attempts - admitted}`)
await payload.db.destroy?.()
process.exit(0)
