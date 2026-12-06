/**
 * RC4-15 cross-process claimant (test code only), modeled on
 * tests/helpers/job-restart-process.ts. Each spawned process boots its
 * own Payload instance against the shared acceptance database and runs
 * the operations queue once — Payload's per-row claim updates are the
 * only coordination between processes, which is exactly what the
 * parent test puts under contention: with two OS processes racing the
 * same queued jobs, every job must still complete exactly once (a
 * racing claimant may itself die with a Postgres deadlock — the
 * parent records that outcome as evidence; see the catch below).
 */
import config from '../../src/payload.config'
import { getPayload } from 'payload'

const payload = await getPayload({ config })

// The parent test passes the ids of the jobs it queued (argv[2],
// comma-separated); the run is scoped to exactly those jobs — the
// shared acceptance database carries other suites' pending jobs,
// and an unscoped run would drain them all.
const jobIds = (process.argv[2] ?? '').split(',').filter(Boolean)

try {
  await payload.jobs.run({
    queue: 'operations',
    limit: 10,
    where: { id: { in: jobIds } },
  })
  process.stdout.write('CLAIM_RUN_DONE=1\n')
} catch (error) {
  // A claim-path error (e.g. Postgres 40P01 deadlock between the two
  // racing processes) is EVIDENCE for the parent test, not a helper
  // failure: report it on stdout and exit 0 so the parent can record
  // both claimants' outcomes and assert the exactly-once invariant
  // after its sequential drain.
  const code = (error as { cause?: { code?: string } })?.cause?.code ?? 'unknown'
  process.stdout.write(`CLAIM_RUN_ERROR=${code}\n`)
  console.error(error)
} finally {
  if (payload.db.destroy) await payload.db.destroy()
}

process.exit(0)
