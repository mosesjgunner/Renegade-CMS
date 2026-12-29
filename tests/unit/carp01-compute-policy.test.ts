import { describe, expect, it } from 'vitest'

import {
  computeWorkFingerprint,
  estimateCost,
  makeReceipt,
  resolveComputePolicy,
  resolveComputePolicyFromEnv,
  selectExecution,
  sha256Hex,
  type SelectionContext,
  type WorkSpec,
} from '../../src/modules/core/compute-policy'

const spec = (over: Partial<WorkSpec> = {}): WorkSpec => ({
  specVersion: 1,
  operation: 'media.video-process',
  siteId: 'site-1',
  projectId: 'project-1',
  revision: 'r1',
  source: {
    digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    bytes: 4_800_000,
    durationSeconds: 12,
    width: 1280,
    height: 720,
    frames: 360,
    channels: 2,
  },
  recipe: {
    id: 'web-video-v1',
    version: 2,
    normalized: { codec: 'h264', quality: 23, profile: 'baseline' },
    outputProfile: 'web-baseline',
  },
  engineVersion: 'ffmpeg-9.1',
  attempt: { attemptId: 'attempt-1', fencingToken: 'fence-1' },
  ...over,
})

const ctx = (over: Partial<SelectionContext> = {}): SelectionContext => ({
  siteId: 'site-1',
  deploymentProfile: 'Standard',
  optedIn: true,
  client: {
    present: true,
    hasSource: true,
    capabilityHint: true,
    verifiedCompatible: true,
    authorized: true,
  },
  serverWorker: { present: true, healthy: true, admitted: true },
  serverEnabled: true,
  offline: false,
  ...over,
})

const on = resolveComputePolicy({ version: 1, enabled: true, mode: 'client-preferred' })
const adaptive = resolveComputePolicy({ version: 1, enabled: true, mode: 'adaptive' })
const serverPref = resolveComputePolicy({ version: 1, enabled: true, mode: 'server-preferred' })
const off = resolveComputePolicy(undefined)

describe('CARP-01 policy resolution', () => {
  it('defaults to disabled (opt-in first, current behavior)', () => {
    expect(off.settings.enabled).toBe(false)
    expect(off.source).toBe('default')
    expect(resolveComputePolicy(null).settings.enabled).toBe(false)
    expect(resolveComputePolicy({ version: 99, enabled: true }).settings.enabled).toBe(false)
    expect(resolveComputePolicy('nope').settings.enabled).toBe(false)
  })

  it('refuses automatic upload even when stored true', () => {
    const resolved = resolveComputePolicy({ version: 1, enabled: true, automaticUpload: true })
    expect(resolved.settings.automaticUpload).toBe(false)
    expect(resolved.warnings).toContain('compute_policy_automatic_upload_refused')
  })

  it('env resolution is backwards compatible and ignores deployment profile', () => {
    expect(resolveComputePolicyFromEnv({}).settings.enabled).toBe(false)
    const resolved = resolveComputePolicyFromEnv({
      CARP_COMPUTE_ENABLED: 'true',
      CARP_COMPUTE_MODE: 'adaptive',
      DEPLOYMENT_PROFILE: 'Lean',
    })
    expect(resolved.settings).toMatchObject({ enabled: true, mode: 'adaptive' })
  })
})

describe('CARP-01 fingerprint invariants', () => {
  it('sha256 matches standard vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    )
  })

  it('is canonical-order independent and version/site sensitive', () => {
    const a = spec()
    const b = spec({
      recipe: {
        id: 'web-video-v1',
        version: 2,
        normalized: { profile: 'baseline', quality: 23, codec: 'h264' },
        outputProfile: 'web-baseline',
      },
    })
    expect(computeWorkFingerprint(a)).toBe(computeWorkFingerprint(b))
    expect(computeWorkFingerprint(spec({ siteId: 'site-2' }))).not.toBe(computeWorkFingerprint(a))
    expect(
      computeWorkFingerprint(
        spec({
          recipe: { ...a.recipe, version: 3 },
        }),
      ),
    ).not.toBe(computeWorkFingerprint(a))
  })

  it('explicit quality changes the fingerprint and is preserved by selection', () => {
    const hq = spec({
      recipe: {
        id: 'web-video-v1',
        version: 2,
        normalized: { codec: 'h264', quality: 18, profile: 'baseline' },
        outputProfile: 'web-baseline',
      },
    })
    expect(computeWorkFingerprint(hq)).not.toBe(computeWorkFingerprint(spec()))
    const decision = selectExecution(hq, on, ctx())
    expect(decision.normalizedRecipe).toEqual({ codec: 'h264', quality: 18, profile: 'baseline' })
    expect(decision.outputProfile).toBe('web-baseline')
  })
})

describe('CARP-01 decision table', () => {
  it('reuse: existing verified matching artifact wins', () => {
    const s = spec()
    const d = selectExecution(
      s,
      on,
      ctx({
        existingArtifact: {
          present: true,
          verified: true,
          fresh: true,
          outputValid: true,
          siteId: 'site-1',
          fingerprint: computeWorkFingerprint(s),
        },
      }),
    )
    expect(d.executor).toBe('existing-artifact')
    expect(d.reasonCodes).toContain('existing_verified_artifact')
  })

  it('output missing: no artifact falls through to client under client-preferred', () => {
    const d = selectExecution(spec(), on, ctx())
    expect(d.executor).toBe('client')
  })

  it('stale asset is not reused', () => {
    const s = spec()
    const d = selectExecution(
      s,
      on,
      ctx({
        existingArtifact: {
          present: true,
          verified: true,
          fresh: false,
          outputValid: true,
          siteId: 'site-1',
          fingerprint: computeWorkFingerprint(s),
        },
      }),
    )
    expect(d.executor).not.toBe('existing-artifact')
    expect(d.reasonCodes).toContain('stale_artifact')
  })

  it('source/profile mismatch is not reused', () => {
    const d = selectExecution(
      spec(),
      on,
      ctx({
        existingArtifact: {
          present: true,
          verified: true,
          fresh: true,
          outputValid: true,
          siteId: 'site-1',
          fingerprint: 'deadbeef',
        },
      }),
    )
    expect(d.executor).not.toBe('existing-artifact')
    expect(d.reasonCodes).toContain('source_or_profile_mismatch')
  })

  it('wrong site: spec/site mismatch is rejected; foreign artifact is not reused', () => {
    expect(selectExecution(spec({ siteId: 'site-2' }), on, ctx()).outcome).toBe('rejected')
    const s = spec()
    const d = selectExecution(
      s,
      on,
      ctx({
        existingArtifact: {
          present: true,
          verified: true,
          fresh: true,
          outputValid: true,
          siteId: 'site-2',
          fingerprint: computeWorkFingerprint(s),
        },
      }),
    )
    expect(d.executor).not.toBe('existing-artifact')
    expect(d.reasonCodes).toContain('artifact_site_mismatch')
  })

  it('remux beats client when strictly eligible', () => {
    const d = selectExecution(spec(), on, ctx({ remux: { eligible: true } }))
    expect(d.executor).toBe('remux')
  })

  it('unsupported browser: hint-only capability never authorizes client', () => {
    const d = selectExecution(
      spec(),
      on,
      ctx({
        client: {
          present: true,
          hasSource: true,
          capabilityHint: true,
          verifiedCompatible: false,
          authorized: true,
        },
      }),
    )
    expect(d.executor).toBe('server-queued')
    expect(d.reasonCodes).toContain('client_capability_unverified_hint_only')
  })

  it('local-only source is never auto-uploaded to the server', () => {
    const local = spec({ source: { digest: 'sha256:bb', localOnly: true } })
    const d = selectExecution(
      local,
      serverPref,
      ctx({
        client: {
          present: false,
          hasSource: false,
          capabilityHint: false,
          verifiedCompatible: false,
          authorized: false,
        },
      }),
    )
    expect(d.outcome).toBe('deferred')
    expect(d.reasonCodes).toContain('upload_not_authorized')
    const consented = selectExecution(local, serverPref, ctx({ uploadConsent: true }))
    expect(consented.executor).toBe('server-queued')
  })

  it('server-disabled falls to client, then defers', () => {
    expect(selectExecution(spec(), on, ctx({ serverEnabled: false })).executor).toBe('client')
    const d = selectExecution(
      spec(),
      on,
      ctx({
        serverEnabled: false,
        client: {
          present: false,
          hasSource: false,
          capabilityHint: false,
          verifiedCompatible: false,
          authorized: false,
        },
      }),
    )
    expect(d.outcome).toBe('deferred')
    expect(d.reasonCodes).toContain('server_disabled')
  })

  it('offline: client with source still works; always-on work defers', () => {
    expect(selectExecution(spec(), on, ctx({ offline: true })).executor).toBe('client')
    const d = selectExecution(spec({ requiresAlwaysOn: true }), on, ctx({ offline: true }))
    expect(d.executor).not.toBe('client')
    expect(d.reasonCodes).toContain('offline')
  })

  it('server-only / autonomous work is never client', () => {
    const d = selectExecution(spec({ serverOnly: true }), on, ctx())
    expect(d.executor).toBe('server-queued')
    expect(d.reasonCodes).toContain('server_only_work')
  })

  it('opted-out user and flag-off both restore the legacy server path', () => {
    const optedOut = selectExecution(spec(), on, ctx({ optedIn: false }))
    expect(optedOut).toMatchObject({ executor: 'server-queued', legacy: true })
    expect(optedOut.reasonCodes).toContain('not_opted_in')
    const flagOff = selectExecution(spec(), off, ctx({ remux: { eligible: true } }))
    expect(flagOff).toMatchObject({ executor: 'server-queued', legacy: true })
    expect(flagOff.reasonCodes).toContain('policy_disabled')
  })

  it('override restricted: explicit client that is unauthorized is refused, not rerouted', () => {
    const d = selectExecution(
      spec({ explicitTarget: 'client' }),
      on,
      ctx({
        client: {
          present: true,
          hasSource: true,
          capabilityHint: true,
          verifiedCompatible: true,
          authorized: false,
        },
      }),
    )
    expect(d.outcome).toBe('deferred')
    expect(d.executor).toBe('none')
    expect(d.reasonCodes).toContain('explicit_target_restricted')
    expect(d.alternatives).toContain('server-queued')
  })

  it('force skips reuse and remux', () => {
    const s = spec({ force: true })
    const d = selectExecution(
      s,
      serverPref,
      ctx({
        remux: { eligible: true },
        existingArtifact: {
          present: true,
          verified: true,
          fresh: true,
          outputValid: true,
          siteId: 'site-1',
          fingerprint: computeWorkFingerprint(s),
        },
      }),
    )
    expect(d.executor).toBe('server-queued')
    expect(d.reasonCodes).toContain('forced_fresh_execution')
  })

  it('no worker: deferred with alternatives', () => {
    const d = selectExecution(
      spec(),
      serverPref,
      ctx({ serverWorker: { present: false, healthy: false, admitted: false } }),
    )
    expect(d.outcome).toBe('deferred')
    expect(d.reasonCodes).toContain('no_server_worker')
    expect(d.alternatives.length).toBeGreaterThan(0)
  })

  it('cancellation rejects before any reuse', () => {
    const s = spec({ cancelled: true })
    const d = selectExecution(
      s,
      on,
      ctx({
        existingArtifact: {
          present: true,
          verified: true,
          fresh: true,
          outputValid: true,
          siteId: 'site-1',
          fingerprint: computeWorkFingerprint(s),
        },
      }),
    )
    expect(d).toMatchObject({ executor: 'none', outcome: 'rejected' })
    expect(d.reasonCodes).toEqual(['cancelled'])
  })

  it('server-preferred mode does not select client without an explicit target', () => {
    const d = selectExecution(spec(), serverPref, ctx())
    expect(d.executor).toBe('server-queued')
    expect(adaptive.settings.mode).toBe('adaptive')
    expect(selectExecution(spec(), adaptive, ctx()).executor).toBe('client')
  })

  it('deployment profile does not change selection (separate axes)', () => {
    const lean = selectExecution(spec(), on, ctx({ deploymentProfile: 'Lean' }))
    const scale = selectExecution(spec(), on, ctx({ deploymentProfile: 'Scale' }))
    expect(lean.executor).toBe(scale.executor)
    expect(lean.reasonCodes).toEqual(scale.reasonCodes)
  })
})

describe('CARP-01 cost vectors and receipts', () => {
  it('known inputs produce a versioned heuristic estimate', () => {
    const cost = estimateCost(spec())
    expect(cost.heuristicVersion).toBe('carp-cost-v1')
    expect(cost.confidence).toBe('heuristic')
    expect(cost.pixels).toBe(1280 * 720)
    expect(cost.estimatedCpuMs).not.toBeNull()
  })

  it('unknown estimates stay unknown, bounded only by caps', () => {
    const unknown = estimateCost(spec({ source: { digest: 'sha256:cc' } }))
    expect(unknown.confidence).toBe('unknown')
    expect(unknown.estimatedCpuMs).toBeNull()
    expect(unknown.bounded).toBe(false)
    const bounded = estimateCost(
      spec({
        source: { digest: 'sha256:cc' },
        budgetHints: { capBytes: 250 * 1024 * 1024, capDurationSeconds: 900 },
      }),
    )
    expect(bounded.bounded).toBe(true)
    expect(bounded.upperBoundBytes).toBe(250 * 1024 * 1024)
  })

  it('receipt carries fingerprint, attempt/fencing and verification', () => {
    const s = spec()
    const d = selectExecution(s, on, ctx())
    const receipt = makeReceipt(s, d, { status: 'verified', provenance: 'domain-record' })
    expect(receipt.fingerprint).toBe(computeWorkFingerprint(s))
    expect(receipt.attemptId).toBe('attempt-1')
    expect(receipt.fencingToken).toBe('fence-1')
    expect(receipt.verification.status).toBe('verified')
    expect(receipt.failure).toBeNull()
  })
})
