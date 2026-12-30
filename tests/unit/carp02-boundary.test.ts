import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * CARP-02 scenario 14 (static boundary): the guarded wrapper is a
 * code-level boundary, not a framework patch — raw
 * `payload.jobs.queue` still bypasses admission for any code that
 * calls it (proven live in the integration suite). This test is the
 * ratchet that keeps production callsites on the wrapper: it fails
 * if a raw `.jobs.queue(` call appears in any migrated production
 * file, and it pins the two deliberate exceptions:
 *
 *  - operator/test scripts (group S of the CARP-02 census) enqueue
 *    raw on purpose — several exist precisely to load queues;
 *  - the framework's internal schedule path cannot be callsited at
 *    all; it is guarded by `jobsQueueScheduleGuard`, whose presence
 *    on every schedule config is asserted below.
 */
const root = process.cwd()
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8')

const MIGRATED_PRODUCTION_FILES = [
  'src/app/(frontend)/api/admin/audience/retry/route.ts',
  'src/app/(frontend)/api/admin/commerce/affiliate/route.ts',
  'src/app/(frontend)/api/admin/commerce/webhooks/[eventId]/retry/route.ts',
  'src/app/(frontend)/api/admin/social/drafts/route.ts',
  'src/app/(frontend)/api/admin/social/inbound/route.ts',
  'src/app/(frontend)/api/operations/backup-run/route.ts',
  'src/collections/Quality.ts',
  'src/modules/app-builder/build-worker.ts',
  'src/modules/audience/automation-executor.ts',
  'src/modules/audience/service.ts',
  'src/modules/commerce/refund-execution.ts',
  'src/modules/commerce/subscription-event-processor.ts',
  'src/modules/commerce/tasks.ts',
  'src/modules/creator-studio/edit-proxy-jobs.ts',
  'src/modules/creator-studio/media-edit-captions.ts',
  'src/modules/creator-studio/media-edit-exports.ts',
  'src/modules/creator-studio/synthetic-dub.ts',
  'src/modules/creator-studio/transcript-assist.ts',
  'src/modules/editorial/persistence.ts',
  'src/modules/extensions/workflow-service.ts',
  'src/modules/media/command-center.ts',
  'src/modules/media/variants.ts',
  'src/modules/media/video-workflow.ts',
  'src/modules/network/renegade-link.ts',
  'src/modules/operations/tasks.ts',
  'src/modules/podcast-studio/import-media.ts',
  'src/modules/podcast-studio/intelligence/service.ts',
  'src/modules/podcast-studio/recording/conform-service.ts',
  'src/modules/podcast-studio/recording/finalize.ts',
  'src/modules/podcast-studio/render/render-service.ts',
  'src/modules/portability/migration/service.ts',
  'src/modules/portability/migration/tasks.ts',
  'src/modules/quality/service.ts',
  'src/modules/releases/service.ts',
  'src/modules/social/activitypub-runtime.ts',
  'src/modules/social/inbound-poll.ts',
  'src/modules/social/listening.ts',
  'src/modules/social/publishing.ts',
  'src/modules/social/tasks.ts',
  'src/modules/telecom/service.ts',
  'src/modules/telecom/tasks.ts',
]

const SCHEDULE_FILES = [
  'src/modules/analytics/tasks.ts',
  'src/modules/audience/form-tasks.ts',
  'src/modules/audience/tasks.ts',
  'src/modules/commerce/tasks.ts',
  'src/modules/community/external-notifications.ts',
  'src/modules/editorial/tasks.ts',
  'src/modules/extensions/commerce-tasks.ts',
  'src/modules/extensions/workflow-tasks.ts',
  'src/modules/media/tasks.ts',
  'src/modules/operations/tasks.ts',
  'src/modules/provenance/ipfs/task.ts',
  'src/modules/social/analytics-tasks.ts',
  'src/modules/social/inbound-tasks.ts',
  'src/modules/social/listening-tasks.ts',
  'src/modules/social/tasks.ts',
  'src/modules/telecom/tasks.ts',
]

const RAW_QUEUE_PATTERN = /\.jobs\.queue\(/

describe('CARP-02 static boundary', () => {
  it('no migrated production file calls the raw jobs.queue', () => {
    const offenders = MIGRATED_PRODUCTION_FILES.filter((rel) => RAW_QUEUE_PATTERN.test(read(rel)))
    expect(offenders).toEqual([])
  })

  it('every migrated production file routes through queueJobGuarded', () => {
    const missing = MIGRATED_PRODUCTION_FILES.filter(
      (rel) => !read(rel).includes('queueJobGuarded('),
    )
    expect(missing).toEqual([])
  })

  it('operator scripts remain the documented raw exception (group S)', () => {
    // perf14-queue-soak exists to load queues; wrapping it would
    // falsify soak receipts. Its header records the exception.
    expect(RAW_QUEUE_PATTERN.test(read('src/scripts/perf14-queue-soak.ts'))).toBe(true)
  })

  it('every schedule config carries the CARP-02 schedule guard', () => {
    for (const rel of SCHEDULE_FILES) {
      const text = read(rel)
      const schedules = text.match(/schedule:\s*\[\s*\{[^}]*cron:/g) ?? []
      const guards = text.match(/beforeSchedule: jobsQueueScheduleGuard/g) ?? []
      expect(guards.length, `${rel}: every schedule config must be guarded`).toBe(schedules.length)
      expect(schedules.length).toBeGreaterThan(0)
    }
  })
})
