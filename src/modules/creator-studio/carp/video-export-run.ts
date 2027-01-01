/**
 * CARP-06 — end-to-end Video Studio export orchestration.
 *
 * One call walks the whole CARP path for a browser video export:
 *
 * 1. **Qualify + spec** — `buildVideoExportSpec` compiles the
 *    canonical frame plan and builds the CARP-01 WorkSpec. A refusal
 *    here is final and explained (unqualified timeline shapes are
 *    never silently downgraded).
 * 2. **Decide** — the frozen CARP-01 contract (`selectExecution`)
 *    picks the route: reuse of a verified existing artifact, remux,
 *    client, admitted server queue, deferred, or rejected. This
 *    module follows the decision; it never reroutes it.
 * 3. **Execute** —
 *    - client: the 05B seam (`runBrowserWork`) runs the timeline
 *      executor; the journal records spec, decision, progress and
 *      the `unverified` receipt. The MP4 is the caller's local
 *      artifact first (download), and only an explicit upload choice
 *      sends it through CARP-04 intake, whose server-side verified
 *      finalize is the only verification this path ever claims.
 *    - server: returns the guarded-enqueue descriptor for the
 *      existing `creator-media-export` task (CARP-02 wrapper, the
 *      same request `media-edit-exports.ts` makes); the caller, who
 *      owns the export row, performs the enqueue.
 *    - reuse/remux/deferred/rejected: returned with the contract's
 *      reason codes and alternatives, untouched.
 * 4. **Stale guard** — the saved project revision is re-checked
 *    against the spec immediately before execution and again before
 *    upload; a mismatch stops the run rather than exporting an old
 *    edit under a new name.
 */

import {
  selectExecution,
  type Decision,
  type Receipt,
  type ResolvedComputePolicy,
  type SelectionContext,
  type WorkSpec,
} from '../../core/compute-policy'
import { mediaEditQueue, mediaEditTaskSlug } from '../media-edit-recipe'
import type { Cfr30FramePlanSource } from '../video-project/canonical-frame-plan'
import { runBrowserWork } from './browser-execution'
import { IntakeUploadClient, type IntakeSource } from './intake-upload'
import { TimelineClientExecutor, type TimelineMediaProvider } from './timeline-executor'
import { buildVideoExportSpec, type VideoExportFacts } from './video-export-spec'
import { WorkJournal } from './work-journal'

export type VideoExportRoute = 'client' | 'server' | 'reuse' | 'remux' | 'deferred' | 'refused'

export type VideoExportRunResult = {
  route: VideoExportRoute
  spec?: WorkSpec
  facts?: VideoExportFacts
  decision?: Decision
  receipt?: Receipt
  /** Client route: the finished MP4 (also handed to the output sink). */
  artifact?: { bytes: Uint8Array; digest: string }
  /** Present only after an explicit upload choice + server finalize. */
  upload?: { assetId: string; url: string; sessionId: string }
  /** Server route: the guarded enqueue the caller performs. */
  serverRequest?: {
    task: typeof mediaEditTaskSlug
    queue: typeof mediaEditQueue
    input: { exportId: string }
  }
  refusal?: { reason: string; detail: string }
}

const routeOf = (decision: Decision): VideoExportRoute =>
  decision.outcome === 'rejected'
    ? 'refused'
    : decision.outcome === 'deferred'
      ? 'deferred'
      : decision.executor === 'client'
        ? 'client'
        : decision.executor === 'existing-artifact'
          ? 'reuse'
          : decision.executor === 'remux'
            ? 'remux'
            : 'server'

export async function runVideoExport(input: {
  document: unknown
  sources: ReadonlyMap<string, Cfr30FramePlanSource>
  siteId: string
  projectId: string
  revision: string
  sourceDigest: string
  sourceBytes: number
  attemptId: string
  policy: ResolvedComputePolicy
  context: SelectionContext
  journal: WorkJournal
  provider: TimelineMediaProvider
  now: () => string
  /** Re-read the saved revision at each authority boundary. */
  currentRevision: () => Promise<string>
  /** Server route only: the export row the caller created. */
  exportId?: string
  /** Explicit upload choice. Absent = local artifact only, always. */
  upload?: {
    client: IntakeUploadClient
    filename: string
    title?: string
    onProgress?: (acknowledgedBytes: number, totalBytes: number) => void
    signal?: AbortSignal
  }
}): Promise<VideoExportRunResult> {
  const built = buildVideoExportSpec({
    document: input.document,
    sources: input.sources,
    siteId: input.siteId,
    projectId: input.projectId,
    revision: input.revision,
    sourceDigest: input.sourceDigest,
    sourceBytes: input.sourceBytes,
    attemptId: input.attemptId,
  })
  if (!built.ok)
    return { route: 'refused', refusal: { reason: built.reason, detail: built.detail } }
  const { spec, facts } = built

  const decision = selectExecution(spec, input.policy, input.context)
  const route = routeOf(decision)

  if (route === 'refused' || route === 'deferred') return { route, spec, facts, decision }
  if (route === 'reuse' || route === 'remux') return { route, spec, facts, decision }
  if (route === 'server') {
    if (!input.exportId)
      return {
        route: 'refused',
        spec,
        facts,
        decision,
        refusal: {
          reason: 'server',
          detail: 'server route requires the caller-created export row id',
        },
      }
    return {
      route,
      spec,
      facts,
      decision,
      serverRequest: {
        task: mediaEditTaskSlug,
        queue: mediaEditQueue,
        input: { exportId: input.exportId },
      },
    }
  }

  // Client route. Re-check the revision before spending any compute.
  if ((await input.currentRevision()) !== input.revision)
    return {
      route: 'refused',
      spec,
      facts,
      decision,
      refusal: { reason: 'stale', detail: 'the project changed after this export was planned' },
    }

  let artifact: { bytes: Uint8Array; digest: string } | undefined
  const executor = new TimelineClientExecutor({
    document: input.document,
    sources: input.sources,
    provider: input.provider,
    onOutput: async (bytes) => {
      artifact = { bytes, digest: '' }
    },
  })
  const outcome = await runBrowserWork({
    spec,
    policy: input.policy,
    context: input.context,
    journal: input.journal,
    executor,
    now: input.now,
  })
  if (!outcome.clientResult || !artifact)
    return { route, spec, facts, decision: outcome.decision, receipt: outcome.receipt }
  artifact = { bytes: artifact.bytes, digest: outcome.clientResult.outputDigest }

  if (!input.upload)
    return { route, spec, facts, decision: outcome.decision, receipt: outcome.receipt, artifact }

  // Upload is a separate, explicit choice — and the revision is
  // re-checked again before any bytes leave the device.
  if ((await input.currentRevision()) !== input.revision)
    return {
      route,
      spec,
      facts,
      decision: outcome.decision,
      receipt: outcome.receipt,
      artifact,
      refusal: { reason: 'stale', detail: 'the project changed during export; upload held' },
    }
  const bytes = artifact.bytes
  const source: IntakeSource = {
    size: bytes.byteLength,
    slice: async (start, end) => bytes.slice(start, end),
  }
  const uploaded = await input.upload.client.upload(source, {
    siteId: input.siteId,
    filename: input.upload.filename,
    checksum: artifact.digest,
    title: input.upload.title,
    onProgress: input.upload.onProgress,
    signal: input.upload.signal,
  })
  return {
    route,
    spec,
    facts,
    decision: outcome.decision,
    receipt: outcome.receipt,
    artifact,
    upload: { assetId: uploaded.assetId, url: uploaded.url, sessionId: uploaded.session.id },
  }
}
