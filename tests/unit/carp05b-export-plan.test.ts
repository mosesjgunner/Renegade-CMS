import { describe, expect, it } from 'vitest'
import {
  planStudioExport,
  serverExportQueueRequest,
} from '../../src/modules/creator-studio/carp/export-plan'
import {
  resolveComputePolicy,
  type SelectionContext,
  type WorkSpec,
} from '../../src/modules/core/compute-policy'
import {
  mediaEditQueue,
  mediaEditTaskSlug,
} from '../../src/modules/creator-studio/media-edit-recipe'

// CARP-05B completion: the Studio export plan routes work exactly
// where the CARP-01 contract sends it, and the server route builds
// the identical guarded-queue request the existing export path uses.

const spec = (over: Partial<WorkSpec> = {}): WorkSpec => ({
  specVersion: 1,
  operation: 'creator-studio.export',
  siteId: 'site-a',
  projectId: 'project-a',
  source: {
    digest: 'sha256:' + 'a'.repeat(64),
    bytes: 4_800_000,
    durationSeconds: 3,
    width: 1280,
    height: 720,
    frames: 90,
    channels: 2,
  },
  recipe: {
    id: 'web-video-v1',
    version: 2,
    normalized: { codec: 'avc1.640028', bitrate: 2_500_000, quality: 23 },
    outputProfile: 'web-baseline',
  },
  engineVersion: 'carp-client-1',
  attempt: { attemptId: 'attempt-1', fencingToken: 'fence-1' },
  ...over,
})

const ctx = (over: Partial<SelectionContext> = {}): SelectionContext => ({
  siteId: 'site-a',
  deploymentProfile: 'Standard',
  optedIn: true,
  client: {
    present: true,
    hasSource: true,
    capabilityHint: { tier: 'full', confidence: 'verified' },
    verifiedCompatible: true,
    authorized: true,
  },
  serverWorker: { present: true, healthy: true, admitted: true },
  serverEnabled: true,
  offline: false,
  ...over,
})

const clientPolicy = resolveComputePolicy({
  version: 1,
  enabled: true,
  mode: 'client-preferred',
})
const defaultPolicy = resolveComputePolicy({ version: 1 })

describe('planStudioExport', () => {
  it('routes to the client when the contract selects it', () => {
    const plan = planStudioExport({ spec: spec(), policy: clientPolicy, context: ctx() })
    expect(plan.route).toBe('client')
    expect(plan.decision.executor).toBe('client')
    expect(plan.fingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it('routes to the server under the default (disabled) policy', () => {
    const plan = planStudioExport({ spec: spec(), policy: defaultPolicy, context: ctx() })
    expect(plan.route).toBe('server')
  })

  it('defers when no executor is available', () => {
    const plan = planStudioExport({
      spec: spec(),
      policy: clientPolicy,
      context: ctx({
        client: {
          present: false,
          hasSource: false,
          verifiedCompatible: false,
          authorized: false,
        },
        serverWorker: { present: false, healthy: false, admitted: false },
      }),
    })
    expect(plan.route).toBe('deferred')
    expect(plan.decision.outcome).toBe('deferred')
  })

  it('refuses a server-only spec on the client route', () => {
    const plan = planStudioExport({
      spec: spec({ serverOnly: true }),
      policy: clientPolicy,
      context: ctx(),
    })
    expect(plan.route).toBe('server')
  })
})

describe('serverExportQueueRequest', () => {
  it('matches the existing guarded enqueue shape exactly', () => {
    expect(serverExportQueueRequest('export-123')).toEqual({
      task: mediaEditTaskSlug,
      queue: mediaEditQueue,
      input: { exportId: 'export-123' },
    })
    expect(mediaEditTaskSlug).toBe('creator-media-export')
    expect(mediaEditQueue).toBe('media-heavy')
  })
})
