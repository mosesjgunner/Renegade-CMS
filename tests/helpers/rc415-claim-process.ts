/**
 * RC4-15 cross-process claimant (test code only), modeled on
 * tests/helpers/job-restart-process.ts. Each spawned process boots its
 * own Payload instance against the shared acceptance database and runs
 * the operations queue once. RC4-16: the drain goes through
 * runQueueOnce (src/modules/operations/job-runner.ts), which serializes
 * queue drains across processes behind the per-queue advisory lock —
 * so two OS processes racing the same queued jobs must BOTH complete
 * cleanly (no Postgres deadlock) and every job must still complete
 * exactly once. The parent test asserts CLAIM_RUN_DONE from both
 * children; a CLAIM_RUN_ERROR line fails the leg.
 */
import config from '../../src/payload.config'
import { getPayload } from 'payload'

import { runQueueOnce } from '../../src/modules/operations/job-runner'

const payload = await getPayload({ config })

// The parent test passes the ids of the jobs it queued (argv[2],
// comma-separated); the run is scoped to exactly those jobs — the
// shared acceptance database carries other suites' pending jobs,
// and an unscoped run would drain them all.
const jobIds = (process.argv[2] ?? '').split(',').filter(Boolean)

try {
  await runQueueOnce(payload, {
    queue: 'operations',
    limit: 10,
    where: { id: { in: jobIds } },
  })
  process.stdout.write('CLAIM_RUN_DONE=1\n')
} catch (error) {
  // Kept for protocol compatibility: after RC4-16 a claim-path error
  // (e.g. a Postgres 40P01 deadlock) is a FAILURE the parent asserts
  // against, not tolerated evidence.
  const code = (error as { cause?: { code?: string } })?.cause?.code ?? 'unknown'
  process.stdout.write(`CLAIM_RUN_ERROR=${code}\n`)
  console.error(error)
} finally {
  if (payload.db.destroy) await payload.db.destroy()
}

process.exit(0)
