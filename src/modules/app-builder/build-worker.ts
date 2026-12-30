import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import type { Payload, TaskConfig } from 'payload'
import { z } from 'zod'
import { runWithBuildLease } from './build-execution-lifecycle'
import type { AppSpec } from './contracts'
import { AppBuildIntents } from './build-intents'
import { AppBuildArtifacts, privateBuildArtifactStorage } from './build-artifacts'
import { loadConfig } from '../core/config'
import { appNativePool } from './native-authority'
import { authorizeBuildScope } from './build-authority'
import { loadGovernedAppImages } from './app-brand-assets'
import { renderAndroidSourceKit } from './app-source-kit'
import { withExecutionLock } from '../operations/execution-lock'
import { jobsQueueCap } from '../operations/job-admission'
import { queueJobGuarded } from '../operations/job-admission'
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
/** Internal adapter contract. The independently isolated executor receives only
 * the frozen spec and governed image bytes, never a Payload/DB handle, user
 * session or arbitrary executable paths. Registration remains disabled until
 * the installation has qualified its worker and reviewed signer. */
export type TrustedAndroidExecution = {
  artifacts: AppBuildArtifacts
  execute(
    input: {
      spec: AppSpec
      specDigest: string
      sourceDigest: string
      projectDigest: string
      icon: Buffer
      splash: Buffer
      output: 'apk' | 'aab'
    },
    signal: AbortSignal,
  ): Promise<{ bytes: Uint8Array; signerFingerprint: string; builderVersion: string }>
}
/** Claim, prepare exact governed source, run only an injected trusted executor,
 * and promote exclusively through the independent artifact verifier and lease
 * fence. The ordinary worker still has no configured production executor. */
export async function prepareClaimedAndroidSource(
  payload: Payload,
  store: AppBuildIntents,
  runId: string,
  workerId: string,
  executor?: TrustedAndroidExecution,
) {
  const claim = await store.claim(workerId, 60, runId)
  if (!claim) return { state: 'not-claimed' as const }
  const epoch = claim.epoch,
    scope = claim.intent,
    fail = async (
      code:
        | 'unconfigured'
        | 'unsupported-platform'
        | 'invalid-input'
        | 'runner-failed'
        | 'resource-limit',
    ) => ({
      state: (await store.fail(runId, workerId, epoch, code))
        ? ('failed' as const)
        : ('fenced' as const),
      failureCode: code,
    })
  if (scope.target !== 'android' || (scope.output !== 'apk' && scope.output !== 'aab'))
    return fail('unsupported-platform')
  const output = scope.output
  // A reclaimed run may already have a recorded source/progress. Never regress.
  const progress = (value: number, leaseSeconds = 60) =>
    store.progress(runId, workerId, epoch, Math.max(claim.progress, value), leaseSeconds)
  let directory: string | undefined
  try {
    if (!(await progress(5))) return { state: 'fenced' as const }
    const images = await loadGovernedAppImages(payload, claim.spec, scope.actorId)
    if (!(await progress(15))) return { state: 'fenced' as const }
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
    if (!executor)
      return {
        ...(await fail('unconfigured')),
        sourceDigest: kit.digest,
        sourceBytes: persisted.length,
      }
    const execution = await runWithBuildLease(
      () => progress(50),
      (signal) =>
        executor.execute(
          {
            spec: structuredClone(claim.spec),
            specDigest: scope.specDigest,
            sourceDigest: kit.digest,
            projectDigest: kit.projectDigest,
            icon: Buffer.from(images.icon),
            splash: Buffer.from(images.splash),
            output,
          },
          signal,
        ),
    )
    if (execution.state === 'fenced') return { state: 'fenced' as const }
    if (execution.state === 'timeout') return fail('resource-limit')
    if (execution.state !== 'completed') return fail('runner-failed')
    const result = execution.value
    if (result.bytes.byteLength < 1 || result.bytes.byteLength > 64 * 1024 * 1024)
      return fail('invalid-input')
    const bytes = Buffer.from(result.bytes)
    // The bounded independent SDK verifier and storage commit may take longer
    // than a normal execution heartbeat on a small host. Renew once before
    // verification; promotion still checks the same epoch and current scope.
    if (!(await progress(75, 120))) return { state: 'fenced' as const }
    const attestation = await executor.artifacts.promote(runId, workerId, epoch, bytes, {
      protocol: scope.protocol,
      siteId: scope.siteId,
      appId: scope.appId,
      origin: scope.origin,
      audience: scope.audience,
      jobId: runId,
      intentDigest: claim.intentDigest,
      specDigest: scope.specDigest,
      target: 'android',
      output,
      artifactDigest: createHash('sha256').update(bytes).digest('hex'),
      artifactBytes: bytes.length,
      signerFingerprint: result.signerFingerprint,
      builderVersion: result.builderVersion,
      completedAt: new Date().toISOString(),
    })
    return {
      state: 'succeeded' as const,
      attestation,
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
      await queueJobGuarded(payload, {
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
