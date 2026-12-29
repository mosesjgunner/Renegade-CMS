import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppBuildArtifacts } from '@/modules/app-builder/build-artifacts'
import { localMediaStorage } from '@/modules/media/storage'
import { afterAll, beforeAll, describe, it, expect } from 'vitest'
import { Pool } from 'pg'
import { getPayload, type Payload } from 'payload'
import config from '@payload-config'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'
import { AppBuildIntents } from '@/modules/app-builder/build-intents'
import {
  AppSpecSchema,
  canonicalAppJSON,
  type AppSpec,
  type VerifiedScope,
} from '@/modules/app-builder/contracts'
import type { AppSettingsPool } from '@/modules/app-builder/settings'
import fixture from '../fixtures/app-pro-v1/reader-a.json'

let payload: Payload, db: Pool
let spec: AppSpec, other: AppSpec
let store: AppBuildIntents
const actorId = randomUUID()
const hash = (v: unknown) => createHash('sha256').update(canonicalAppJSON(v)).digest('hex')
const scope = (s: AppSpec) => ({
  siteId: s.siteId,
  appId: s.appId,
  audience: s.audience,
  origin: s.origin,
  actorId,
  permissionRevision: 1,
})
let active = true,
  configured = true
let delayMs = 0
const request = (s: AppSpec) => ({
  protocol: s.protocol,
  ...scope(s),
  specRevision: s.revision,
  specDigest: hash(s),
  target: 'android',
  output: 'apk',
  correlationId: randomUUID(),
  idempotencyKey: randomUUID(),
})
const execution = (r: Awaited<ReturnType<AppBuildIntents['review']>>) => ({
  protocol: r.intent.protocol,
  ...scope(r.intent.siteId === spec.siteId ? spec : other),
  specRevision: r.intent.specRevision,
  specDigest: r.intent.specDigest,
  correlationId: r.intent.correlationId,
  intentId: r.id,
  intentDigest: r.digest,
  idempotencyKey: randomUUID(),
})
beforeAll(async () => {
  const url = process.env.INTEGRATION_DATABASE_URL ?? process.env.DATABASE_URL
  assertFixtureSafeDatabase(url)
  payload = await getPayload({ config })
  db = new Pool({ connectionString: url })
  store = new AppBuildIntents(
    db as unknown as AppSettingsPool,
    async (s) => {
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs))
      return active && s.actorId === actorId && s.permissionRevision === 1
    },
    () => configured,
    1,
  )
  const make = async () => {
    const tag = 'app' + randomUUID().replaceAll('-', '').slice(0, 10)
    const site = await payload.create({
      collection: 'sites',
      data: {
        name: tag,
        slug: tag,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up'],
      },
      overrideAccess: true,
    })
    const s = AppSpecSchema.parse({
      ...fixture,
      siteId: String(site.id),
      appId: randomUUID(),
      revision: 1,
      origin: 'https://' + tag + '.example.test',
      androidId: 'com.example.' + tag,
      iosId: 'com.example.' + tag,
    })
    await db.query(
      'INSERT INTO app_builder_apps(site_id,app_id,audience,latest_revision,android_id,version_code) VALUES($1,$2,$3,1,$4,1)',
      [s.siteId, s.appId, s.audience, s.androidId],
    )
    await db.query(
      'INSERT INTO app_builder_revisions(site_id,app_id,revision,spec,spec_digest,request_digest,idempotency_key,actor_id) VALUES($1,$2,1,$3,$4,$4,$5,$6)',
      [s.siteId, s.appId, JSON.stringify(s), hash(s), randomUUID(), actorId],
    )
    return s
  }
  spec = await make()
  other = await make()
})
afterAll(async () => {
  if (db) {
    for (const s of [spec, other].filter(Boolean)) {
      await db.query(
        'DELETE FROM app_builder_artifact_tickets WHERE artifact_id IN (SELECT id FROM app_builder_artifacts WHERE site_id=$1)',
        [s.siteId],
      )
      await db.query('DELETE FROM app_builder_artifacts WHERE site_id=$1', [s.siteId])
      await db.query('DELETE FROM app_builder_build_runs WHERE site_id=$1', [s.siteId])
      await db.query('DELETE FROM app_builder_build_intents WHERE site_id=$1', [s.siteId])
      await db.query('DELETE FROM app_builder_revisions WHERE site_id=$1', [s.siteId])
      await db.query('DELETE FROM app_builder_apps WHERE site_id=$1', [s.siteId])
    }
    await db.end()
  }
  await payload?.destroy()
})
describe('APP-02A staged durable admission and fenced leases', () => {
  it('deduplicates review/execute, rejects changed intent, unconfigured runner, cross-site and full queue', async () => {
    const req = request(spec)
    const [a, b] = await Promise.all([
      store.review(scope(spec), req),
      store.review(scope(spec), req),
    ])
    expect(a.id).toBe(b.id)
    await expect(
      store.review(scope(spec), { ...req, correlationId: randomUUID() }),
    ).rejects.toMatchObject({ status: 409 })
    const exe = execution(a)
    configured = false
    await expect(store.execute(scope(spec), exe)).rejects.toMatchObject({ status: 422 })
    configured = true
    await expect(store.execute(scope(other), exe)).rejects.toMatchObject({ status: 404 })
    const [r, t] = await Promise.all([
      store.execute(scope(spec), exe),
      store.execute(scope(spec), exe),
    ])
    expect(r.id).toBe(t.id)
    await expect(
      store.execute(scope(spec), { ...exe, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ status: 409 })
    const second = await store.review(scope(spec), request(spec))
    await expect(store.execute(scope(spec), execution(second))).rejects.toMatchObject({
      status: 429,
    })
    const sibling = await store.review(scope(other), request(other))
    await expect(store.execute(scope(other), execution(sibling))).rejects.toMatchObject({
      status: 429,
    })
    await expect(store.status(scope(other), r.id)).rejects.toMatchObject({ status: 404 })
    await expect(store.cancel(scope(spec), r.id)).resolves.toBe(true)
    expect((await store.status(scope(spec), r.id)).state).toBe('cancelled')
  })
  it('races workers, recovers expired lease, rejects stale callback and revokes access', async () => {
    const review = await store.review(scope(spec), request(spec))
    const run = await store.execute(scope(spec), execution(review))
    const claims = await Promise.all([store.claim('worker-a'), store.claim('worker-b')])
    const winner = claims.find(Boolean)!
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(winner.id).toBe(run.id)
    expect(await store.progress(run.id, winner.worker_id!, winner.epoch, 15)).toBe(true)
    await db.query(
      "UPDATE app_builder_build_runs SET lease_until=now()-interval '1 second' WHERE id=$1",
      [run.id],
    )
    const recovered = await store.claim('worker-recovery')
    expect(recovered?.epoch).toBe(winner.epoch + 1)
    expect(await store.progress(run.id, winner.worker_id!, winner.epoch, 20)).toBe(false)
    expect(await store.progress(run.id, 'worker-recovery', recovered!.epoch, 20)).toBe(true)
    active = false
    expect(await store.progress(run.id, 'worker-recovery', recovered!.epoch, 25)).toBe(false)
    await expect(store.status(scope(spec), run.id)).rejects.toMatchObject({ status: 404 })
    active = true
    expect(await store.status(scope(spec), run.id)).toMatchObject({
      state: 'failed',
      failureCode: 'permission-revoked',
      progress: 20,
    })
  })
  it('fences a previously claimed worker when the saved app revision changes and rejects stale failure callbacks', async () => {
    const review = await store.review(scope(spec), request(spec))
    const run = await store.execute(scope(spec), execution(review))
    const first = await store.claim('revision-worker')
    expect(first?.id).toBe(run.id)
    expect(await store.progress(run.id, 'revision-worker', first!.epoch, 10)).toBe(true)
    const changed = AppSpecSchema.parse({
      ...spec,
      revision: 2,
      versionCode: 2,
      name: 'Changed after claim',
    })
    await db.query(
      'INSERT INTO app_builder_revisions(site_id,app_id,revision,spec,spec_digest,request_digest,idempotency_key,actor_id) VALUES($1,$2,2,$3,$4,$4,$5,$6)',
      [spec.siteId, spec.appId, JSON.stringify(changed), hash(changed), randomUUID(), actorId],
    )
    await db.query(
      'UPDATE app_builder_apps SET latest_revision=2,version_code=2 WHERE site_id=$1 AND app_id=$2',
      [spec.siteId, spec.appId],
    )
    try {
      expect(await store.progress(run.id, 'revision-worker', first!.epoch, 20)).toBe(false)
      expect(await store.status(scope(spec), run.id)).toMatchObject({
        state: 'failed',
        failureCode: 'invalid-input',
        progress: 10,
      })
      expect(await store.fail(run.id, 'revision-worker', first!.epoch, 'runner-failed')).toBe(false)
    } finally {
      await db.query(
        'UPDATE app_builder_apps SET latest_revision=1,version_code=1 WHERE site_id=$1 AND app_id=$2',
        [spec.siteId, spec.appId],
      )
    }
    const next = await store.review(scope(spec), request(spec))
    const nextRun = await store.execute(scope(spec), execution(next))
    const claim = await store.claim('final-worker')
    expect(claim?.id).toBe(nextRun.id)
    expect(await store.fail(nextRun.id, 'other-worker', claim!.epoch, 'resource-limit')).toBe(false)
    expect(await store.fail(nextRun.id, 'final-worker', claim!.epoch + 1, 'resource-limit')).toBe(
      false,
    )
    expect(await store.fail(nextRun.id, 'final-worker', claim!.epoch, 'resource-limit')).toBe(true)
    expect(await store.progress(nextRun.id, 'final-worker', claim!.epoch, 50)).toBe(false)
    expect(await store.status(scope(spec), nextRun.id)).toMatchObject({
      state: 'failed',
      failureCode: 'resource-limit',
    })
  })
  it('refuses a callback whose lease expires during authority verification and fences cancellation', async () => {
    const review = await store.review(scope(spec), request(spec))
    const run = await store.execute(scope(spec), execution(review))
    const first = await store.claim('slow-worker', 1)
    expect(first?.id).toBe(run.id)
    delayMs = 1200
    try {
      expect(await store.progress(run.id, 'slow-worker', first!.epoch, 40)).toBe(false)
    } finally {
      delayMs = 0
    }
    const second = await store.claim('new-worker')
    expect(second?.epoch).toBe(first!.epoch + 1)
    expect(await store.cancel(scope(spec), run.id)).toBe(true)
    expect(await store.progress(run.id, 'new-worker', second!.epoch, 50)).toBe(false)
    expect(await store.status(scope(spec), run.id)).toMatchObject({
      state: 'cancelled',
      progress: 0,
    })
  })
})

describe('APP-02A CAP24 private artifact promotion and one-use owner downloads', () => {
  // This is a storage/queue contract fixture, not a claim that these bytes are an APK.
  // Actual Android APK/AAB signing is separately tested by native-android-binary.proof.mts.
  const bytes = Buffer.from('synthetic verified-executor receipt bytes')
  const digest = createHash('sha256').update(bytes).digest('hex')
  const signer = 'a'.repeat(64)
  const authorize = async (s: VerifiedScope) =>
    active && s.actorId === actorId && s.permissionRevision === 1
  async function prepared(worker: string) {
    const review = await store.review(scope(spec), request(spec))
    const run = await store.execute(scope(spec), execution(review))
    const claim = (await store.claim(worker))!
    expect(claim.id).toBe(run.id)
    expect(await store.recordPreparedSource(run.id, worker, claim.epoch, 'c'.repeat(64), 100)).toBe(
      true,
    )
    const attestation = {
      protocol: spec.protocol,
      siteId: spec.siteId,
      appId: spec.appId,
      origin: spec.origin,
      audience: spec.audience,
      jobId: run.id,
      intentDigest: review.digest,
      specDigest: hash(spec),
      target: 'android',
      output: 'apk',
      artifactDigest: digest,
      artifactBytes: bytes.length,
      builderVersion: 'fixture-contract',
      signerFingerprint: signer,
      completedAt: new Date().toISOString(),
    }
    return { run, claim, attestation }
  }
  it('rejects unverified output, promotes once, persists attestation and fences one-use download tickets', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cap24-'))
    try {
      const storage = localMediaStorage(directory)
      const a = new AppBuildArtifacts(
        db as unknown as AppSettingsPool,
        storage,
        authorize,
        () => configured,
        async (b, att) => Buffer.from(b).equals(bytes) && att.signerFingerprint === signer,
      )
      const blocked = new AppBuildArtifacts(
        db as unknown as AppSettingsPool,
        storage,
        authorize,
        () => configured,
      )
      const { run, claim, attestation } = await prepared('artifact-worker')
      await expect(
        blocked.promote(run.id, 'artifact-worker', claim.epoch, bytes, attestation),
      ).rejects.toMatchObject({ status: 404 })
      await expect(
        a.promote(run.id, 'artifact-worker', claim.epoch, bytes, {
          ...attestation,
          signerFingerprint: 'b'.repeat(64),
        }),
      ).rejects.toMatchObject({ status: 404 })
      await expect(
        a.promote(run.id, 'artifact-worker', claim.epoch, Buffer.from('wrong'), attestation),
      ).rejects.toMatchObject({ status: 404 })
      await expect(
        a.promote(run.id, 'different-worker', claim.epoch, bytes, attestation),
      ).rejects.toMatchObject({ status: 404 })
      expect(await a.promote(run.id, 'artifact-worker', claim.epoch, bytes, attestation)).toEqual(
        attestation,
      )
      expect(await a.promote(run.id, 'artifact-worker', claim.epoch, bytes, attestation)).toEqual(
        attestation,
      )
      expect(await store.status(scope(spec), run.id)).toMatchObject({
        state: 'succeeded',
        progress: 100,
        attestation,
      })
      expect((await store.events(scope(spec), run.id)).events.at(-1)).toMatchObject({
        kind: 'succeeded',
        state: 'succeeded',
        progress: 100,
      })
      const rows = await db.query('SELECT * FROM app_builder_artifacts WHERE run_id=$1', [run.id])
      expect(rows.rows).toHaveLength(1)
      expect(Buffer.from((await storage.get(rows.rows[0].storage_key))!)).toEqual(bytes)
      const session = randomUUID()
      await expect(a.issueTicket(scope(other), session, run.id)).rejects.toMatchObject({
        status: 404,
      })
      const first = await a.issueTicket(scope(spec), session, run.id)
      expect(
        JSON.stringify((await db.query('SELECT * FROM app_builder_artifact_tickets')).rows),
      ).not.toContain(first.token)
      const second = await a.issueTicket(scope(spec), session, run.id)
      await expect(a.download(scope(spec), session, run.id, first.token)).rejects.toMatchObject({
        status: 404,
      })
      await expect(
        a.download(scope(spec), randomUUID(), run.id, second.token),
      ).rejects.toMatchObject({ status: 404 })
      await expect(a.download(scope(other), session, run.id, second.token)).rejects.toMatchObject({
        status: 404,
      })
      active = false
      await expect(a.download(scope(spec), session, run.id, second.token)).rejects.toMatchObject({
        status: 404,
      })
      active = true
      const pair = await Promise.allSettled([
        a.download(scope(spec), session, run.id, second.token),
        a.download(scope(spec), session, run.id, second.token),
      ])
      expect(pair.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
      expect(
        Buffer.from(
          (
            pair.find((x) => x.status === 'fulfilled') as PromiseFulfilledResult<
              Awaited<ReturnType<typeof a.download>>
            >
          ).value.bytes,
        ),
      ).toEqual(bytes)
      const third = await a.issueTicket(scope(spec), session, run.id)
      await expect(a.revokeTicket(scope(spec), session, run.id, third.token)).resolves.toBe(true)
      await expect(a.download(scope(spec), session, run.id, third.token)).rejects.toMatchObject({
        status: 404,
      })
      const fourth = await a.issueTicket(scope(spec), session, run.id)
      await db.query(
        "UPDATE app_builder_artifact_tickets SET expires_at=now()-interval '1 second' WHERE token_hash=$1",
        [createHash('sha256').update(fourth.token).digest('hex')],
      )
      await expect(a.download(scope(spec), session, run.id, fourth.token)).rejects.toMatchObject({
        status: 404,
      })
      // Runner shutdown cannot erase a previously verified owner artifact. Module/access
      // disablement still fails through authorize (the revoked-authority case above).
      configured = false
      const preserved = await a.issueTicket(scope(spec), session, run.id)
      expect(
        Buffer.from((await a.download(scope(spec), session, run.id, preserved.token)).bytes),
      ).toEqual(bytes)
      configured = true
      const fifth = await a.issueTicket(scope(spec), session, run.id)
      await storage.put(
        rows.rows[0].storage_key,
        Buffer.concat([bytes, Buffer.from('trailing tamper')]),
        'application/octet-stream',
      )
      await expect(a.download(scope(spec), session, run.id, fifth.token)).rejects.toMatchObject({
        status: 404,
      })
    } finally {
      active = true
      configured = true
      await rm(directory, { recursive: true, force: true })
    }
  })
  it('fences quota reservations, removes partial writes on storage failure, and sweeps expired staging only', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cap24-quota-'))
    try {
      const storage = localMediaStorage(directory)
      const { run, claim, attestation } = await prepared('artifact-quota')
      const a = new AppBuildArtifacts(
        db as unknown as AppSettingsPool,
        storage,
        authorize,
        () => configured,
        async () => true,
      )
      // Synthetic reservations occupy the site budget without allocating 128 MiB.
      for (const epoch of [claim.epoch + 50, claim.epoch + 51]) {
        const id = randomUUID(),
          key = ['app-build-private', spec.siteId, spec.appId, run.id, String(epoch), id].join('/')
        await db.query(
          "INSERT INTO app_builder_artifacts(id,run_id,site_id,app_id,epoch,worker_id,format,digest,byte_count,storage_key,attestation,state,created_at) VALUES($1,$2,$3,$4,$5,'stale-fixture','apk',$6,67108864,$7,$8,'staging',now()-interval '31 minutes')",
          [id, run.id, spec.siteId, spec.appId, epoch, digest, key, JSON.stringify(attestation)],
        )
        await storage.put(key, bytes, 'application/octet-stream')
      }
      await expect(
        a.promote(run.id, 'artifact-quota', claim.epoch, bytes, attestation),
      ).rejects.toMatchObject({ status: 429 })
      expect(await a.sweepStaging()).toBe(2)
      const swept = await db.query(
        "SELECT * FROM app_builder_artifacts WHERE run_id=$1 AND state='purged'",
        [run.id],
      )
      expect(swept.rows).toHaveLength(2)
      for (const row of swept.rows) expect(await storage.get(row.storage_key)).toBeUndefined()
      const broken = new AppBuildArtifacts(
        db as unknown as AppSettingsPool,
        {
          ...storage,
          put: async (key, b, m) => {
            await storage.put(key, b, m)
            throw Error('fixture disk full')
          },
        },
        authorize,
        () => configured,
        async () => true,
      )
      await expect(
        broken.promote(run.id, 'artifact-quota', claim.epoch, bytes, attestation),
      ).rejects.toThrow('fixture disk full')
      const failed = (
        await db.query('SELECT * FROM app_builder_artifacts WHERE run_id=$1 AND epoch=$2', [
          run.id,
          claim.epoch,
        ])
      ).rows[0]
      expect(failed.state).toBe('purged')
      expect(await storage.get(failed.storage_key)).toBeUndefined()
      expect(await store.fail(run.id, 'artifact-quota', claim.epoch, 'resource-limit')).toBe(true)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  it('discards staged bytes when cancel wins and denies stale worker promotion', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cap24-cancel-'))
    try {
      const storage = localMediaStorage(directory)
      const { run, claim, attestation } = await prepared('artifact-cancel')
      const a = new AppBuildArtifacts(
        db as unknown as AppSettingsPool,
        {
          ...storage,
          put: async (key, b, m) => {
            await storage.put(key, b, m)
            await store.cancel(scope(spec), run.id)
          },
        },
        authorize,
        () => configured,
        async () => true,
      )
      await expect(
        a.promote(run.id, 'artifact-cancel', claim.epoch, bytes, attestation),
      ).rejects.toMatchObject({ status: 404 })
      expect(await store.status(scope(spec), run.id)).toMatchObject({ state: 'cancelled' })
      const row = (await db.query('SELECT * FROM app_builder_artifacts WHERE run_id=$1', [run.id]))
        .rows[0]
      expect(row.state).toBe('purged')
      expect(await storage.get(row.storage_key)).toBeUndefined()
      await expect(a.issueTicket(scope(spec), randomUUID(), run.id)).rejects.toMatchObject({
        status: 404,
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
