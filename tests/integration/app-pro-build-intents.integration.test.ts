import { randomUUID, createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, it, expect } from 'vitest'
import { Pool } from 'pg'
import { getPayload, type Payload } from 'payload'
import config from '@payload-config'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'
import { AppBuildIntents } from '@/modules/app-builder/build-intents'
import { AppSpecSchema, canonicalAppJSON, type AppSpec } from '@/modules/app-builder/contracts'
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
