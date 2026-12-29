import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import type { Payload, TaskConfig } from 'payload'
import { z } from 'zod'
import { AppBuildIntents } from './build-intents'
import { AppBuildArtifacts, privateBuildArtifactStorage } from './build-artifacts'
import { loadConfig } from '../core/config'
import { appNativePool } from './native-authority'
import { authorizeBuildScope } from './build-authority'
import { loadGovernedAppImages } from './app-brand-assets'
import { renderAndroidSourceKit } from './app-source-kit'
import { withExecutionLock } from '../operations/execution-lock'
import { jobsQueueCap } from '../operations/job-admission'
export const APP_BUILD_QUEUE = 'app-build'
export const APP_BUILD_TASK = 'app-builder-run'
const uuid = z.string().uuid()
/** No provisioned, independently verified isolated Android or Apple runner is
 * currently registered. This is an honest admission gate, not a dummy build. */
export function nativeRunnerSupported() {
  return false
}
export function configuredAppBuildIntents(payload: Payload) {
  return new AppBuildIntents(
    appNativePool(payload),
    (scope) => authorizeBuildScope(payload, scope),
    nativeRunnerSupported,
  )
}
/** Real governed source preparation stage, invoked only for an already approved
 * build with current authority and claimed lease. No binary is manufactured or
 * success marked; the separate SDK/signer adapter remains unconfigured. */
export async function prepareClaimedAndroidSource(
  payload: Payload,
  store: AppBuildIntents,
  runId: string,
  workerId: string,
) {
  const claim = await store.claim(workerId, 60, runId)
  if (!claim) return { state: 'not-claimed' as const }
  const epoch = claim.epoch,
    scope = claim.intent,
    fail = async (
      code: 'unconfigured' | 'unsupported-platform' | 'invalid-input' | 'runner-failed',
    ) => ({
      state: (await store.fail(runId, workerId, epoch, code))
        ? ('failed' as const)
        : ('fenced' as const),
      failureCode: code,
    })
  if (scope.target !== 'android') return fail('unsupported-platform')
  let directory: string | undefined
  try {
    if (!(await store.progress(runId, workerId, epoch, 5, 60))) return { state: 'fenced' as const }
    const images = await loadGovernedAppImages(payload, claim.spec, scope.actorId)
    if (!(await store.progress(runId, workerId, epoch, 15, 60))) return { state: 'fenced' as const }
    const kit = await renderAndroidSourceKit({
      spec: claim.spec,
      specDigest: scope.specDigest,
      ...images,
    })
    directory = await mkdtemp(path.join(os.tmpdir(), 'renegade-app-build-'))
    const file = path.join(directory, 'source.zip')
    await writeFile(file, kit.bytes, { flag: 'wx', mode: 0o600 })
    const persisted = await readFile(file)
    if (
      createHash('sha256').update(persisted).digest('hex') !== kit.digest ||
      persisted.length !== kit.bytes.length
    )
      return fail('invalid-input')
    if (!(await store.recordPreparedSource(runId, workerId, epoch, kit.digest, persisted.length)))
      return { state: 'fenced' as const }
    return {
      ...(await fail('unconfigured')),
      sourceDigest: kit.digest,
      sourceBytes: persisted.length,
    }
  } catch {
    return fail('runner-failed')
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
}
/** Build runs themselves are durable dispatch outbox. A crash after admission or
 * after enqueuing a signal cannot create another build; exact-run claim fences
 * duplicate workers. No heavy build runs in the ordinary operations queue. */
export async function recoverAppBuildDispatches(payload: Payload) {
  if (!payload.config.jobs?.tasks?.some((t) => t.slug === APP_BUILD_TASK)) return 0
  return withExecutionLock(payload, 'app-builder:dispatch-signal', async () => {
    const artifacts = new AppBuildArtifacts(
      appNativePool(payload),
      privateBuildArtifactStorage(loadConfig()),
      (scope) => authorizeBuildScope(payload, scope),
      nativeRunnerSupported,
    )
    await artifacts.sweepStaging()
    const active = await payload.count({
      collection: 'payload-jobs',
      where: {
        and: [
          { queue: { equals: APP_BUILD_QUEUE } },
          { completedAt: { exists: false } },
          { hasError: { not_equals: true } },
        ],
      },
      overrideAccess: true,
    })
    if (active.totalDocs >= jobsQueueCap(APP_BUILD_QUEUE)) return 0
    const runs = await appNativePool(payload).query<{ id: string }>(
      "SELECT id FROM app_builder_build_runs WHERE state='queued' OR (state='running' AND lease_until<=clock_timestamp()) ORDER BY updated_at,id LIMIT 4",
    )
    let dispatched = 0
    for (const row of runs.rows) {
      if (active.totalDocs + dispatched >= jobsQueueCap(APP_BUILD_QUEUE)) break
      const existing = await payload.find({
        collection: 'payload-jobs',
        depth: 0,
        limit: 1,
        overrideAccess: true,
        where: {
          and: [
            { taskSlug: { equals: APP_BUILD_TASK } },
            { 'input.runId': { equals: row.id } },
            { completedAt: { exists: false } },
            { hasError: { not_equals: true } },
          ],
        },
      })
      if (existing.docs.length) {
        const signal = existing.docs[0]
        if (!signal.processing || Date.parse(signal.updatedAt) > Date.now() - 15 * 60_000) continue
      }
      await payload.jobs.queue({
        task: APP_BUILD_TASK,
        queue: APP_BUILD_QUEUE,
        input: { runId: row.id },
      } as never)
      dispatched++
    }
    return dispatched
  })
}
export const appBuildRunTask: TaskConfig<{ input: { runId: string }; output: { state: string } }> =
  {
    slug: APP_BUILD_TASK,
    label: 'Process app build run signal',
    inputSchema: [{ name: 'runId', type: 'text', required: true }],
    outputSchema: [{ name: 'state', type: 'text' }],
    retries: { attempts: 3, backoff: { type: 'exponential', delay: 1000 } },
    concurrency: ({ input }) => 'app-builder.run:' + input.runId,
    handler: async ({ input, req }) => {
      if (!uuid.safeParse(input.runId).success) throw Error('Invalid app build run reference')
      const result = await prepareClaimedAndroidSource(
        req.payload,
        configuredAppBuildIntents(req.payload),
        input.runId,
        'app-build-' + randomUUID(),
      )
      // Task completion refers to dispatch signal only, never an APK.
      return { output: { state: result.state } }
    },
  }
