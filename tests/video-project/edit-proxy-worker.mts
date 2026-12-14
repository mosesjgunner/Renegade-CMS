import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { getPayload } from 'payload'
import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import { resolveFfmpegBinary } from '../../src/modules/media/ffmpeg'
import { mediaStorage } from '../../src/modules/media/storage'
import { ownedEditSource } from '../../src/modules/creator-studio/media-edit-projects'
import { uploadPrivateStudioFile } from '../../src/modules/creator-studio/studio-upload'
import {
  captureEditProxyMaster,
  renderPrivateEditProxyWindow,
} from '../../src/modules/creator-studio/video-project/edit-proxy-worker'
import {
  cleanupExpiredEditProxies,
  queuePrivateEditProxy,
  readReadyPrivateEditProxy,
  recoverInterruptedEditProxies,
} from '../../src/modules/creator-studio/edit-proxy-jobs'
import { runQueueOnce } from '../../src/modules/operations/job-runner'
import { withExecutionLock } from '../../src/modules/operations/execution-lock'

const db = new URL(process.env.DATABASE_URL ?? '')
if (
  db.hostname !== '127.0.0.1' ||
  !db.pathname.endsWith('_release_acceptance') ||
  process.env.STORAGE_DRIVER !== 'local'
)
  throw new Error('Use an isolated PostgreSQL acceptance database and local test storage.')
const payload = await getPayload({ config })
const app = loadConfig()
const access = { overrideAccess: true, depth: 0 } as const
const exec = promisify(execFile)
const signal = new AbortController().signal
const dir = await mkdtemp(join(tmpdir(), 'video-edit-proxy-test-'))
const snapshotDirs = async () =>
  (await readdir(tmpdir())).filter((name) => name.startsWith('renegade-edit-proxy-')).sort()
try {
  const site = await payload.create({
    collection: 'sites',
    ...access,
    data: {
      name: 'Edit proxy acceptance',
      slug: 'proxy-' + randomUUID(),
      lifecycle: 'active',
      visibility: 'public',
      communityRegistrationPolicy: 'invite',
      commentReactionCodes: ['thumbs_up'],
      creatorPolicy: {
        enabled: true,
        selfServiceSpaces: true,
        quotas: { bytes: 100_000_000, uploadCount: 4, exportJobs: 2, processingMinutes: 1 },
      },
    },
  })
  const createActor = async () => {
    const member = await payload.create({
      collection: 'members',
      ...access,
      data: {
        email: randomUUID() + '@example.test',
        displayName: 'Edit proxy creator',
        status: 'active',
      },
    })
    await payload.create({
      collection: 'member-site-roles',
      ...access,
      data: {
        site: site.id,
        member: member.id,
        role: 'contributor',
        creatorCapabilities: ['media.edit-own', 'media.upload'],
      },
    })
    return { siteId: site.id, memberId: member.id }
  }
  const actor = await createActor()
  const outsider = await createActor()
  const master = join(dir, 'master.mp4')
  await exec(resolveFfmpegBinary(), [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=3840x2160:r=30:d=9',
    '-vf',
    "drawbox=x=0:y=0:w=iw:h=ih:c=blue:t=fill:enable='gte(n,220)',scale=in_color_matrix=bt601:out_color_matrix=bt709,setsar=1,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709",
    '-filter_threads',
    '1',
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '2',
    '-bf',
    '2',
    '-g',
    '60',
    '-keyint_min',
    '60',
    '-sc_threshold',
    '0',
    '-x264-params',
    'open-gop=0:ref=1:b-pyramid=none',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+write_colr',
    master,
  ])
  const original = await readFile(master)
  const asset = await uploadPrivateStudioFile(
    payload,
    actor,
    new Request('http://localhost/upload?title=4K+Acceptance&alt=4K+Acceptance', {
      method: 'POST',
      headers: { 'content-type': 'video/mp4' },
      body: new Uint8Array(original),
    }),
  )
  const interval = { start: 196, end: 256 }
  const pin = await captureEditProxyMaster(payload, actor, asset.id, interval)
  const scratchBefore = await snapshotDirs()
  await assert.rejects(captureEditProxyMaster(payload, outsider, asset.id, interval))
  await assert.rejects(captureEditProxyMaster(payload, actor, asset.id, { start: 1, end: 62 }))
  await assert.rejects(renderPrivateEditProxyWindow(payload, app, outsider, pin, signal))
  await assert.rejects(
    renderPrivateEditProxyWindow(
      payload,
      app,
      actor,
      {
        ...pin,
        dependency: { ...pin.dependency, checksum: 'sha256:' + '0'.repeat(64) },
      },
      signal,
    ),
  )
  await assert.rejects(renderPrivateEditProxyWindow(payload, app, actor, pin, AbortSignal.abort()))
  await withExecutionLock(payload, 'creator-edit-proxy:engine', async () => {
    await assert.rejects(
      renderPrivateEditProxyWindow(payload, app, actor, pin, signal),
      /Another private editing copy/,
    )
  })
  const badRange = await captureEditProxyMaster(payload, actor, asset.id, { start: 260, end: 280 })
  await assert.rejects(renderPrivateEditProxyWindow(payload, app, actor, badRange, signal))
  const stored = await ownedEditSource(payload, actor, asset.id)
  const storage = mediaStorage(app)
  const storedOriginal = await storage.get(stored.key)
  assert(storedOriginal)
  assert.equal(
    'sha256:' + createHash('sha256').update(storedOriginal).digest('hex'),
    stored.dependency.checksum,
  )
  const altered = Buffer.from(storedOriginal)
  altered[altered.length - 15] ^= 1
  try {
    await storage.put(stored.key, altered)
    await assert.rejects(
      renderPrivateEditProxyWindow(payload, app, actor, pin, signal),
      /integrity/,
    )
  } finally {
    await storage.put(stored.key, storedOriginal)
  }
  const cancellation = new AbortController()
  let allocated = false
  const monitor = setInterval(() => {
    void snapshotDirs().then((dirs) => {
      if (dirs.some((name) => !scratchBefore.includes(name))) {
        allocated = true
        cancellation.abort()
      }
    })
  }, 2)
  try {
    await assert.rejects(
      renderPrivateEditProxyWindow(payload, app, actor, pin, cancellation.signal),
    )
    assert(allocated, 'cancellation must happen after allocating private temporary storage')
  } finally {
    clearInterval(monitor)
  }
  assert.deepEqual(await snapshotDirs(), scratchBefore)
  const result = await renderPrivateEditProxyWindow(payload, app, actor, pin, signal)
  assert.deepEqual(result.receipt.pin.window, interval)
  assert.equal(result.receipt.pin.dependency.checksum, stored.dependency.checksum)
  assert.equal(result.receipt.frames, 60)
  assert.equal(result.receipt.windows, 10)
  assert.equal(
    result.receipt.checksum,
    'sha256:' + createHash('sha256').update(result.bytes).digest('hex'),
  )
  const proxy = join(dir, 'proxy.mp4')
  await writeFile(proxy, result.bytes)
  const { stdout: raw } = await exec(
    resolveFfmpegBinary(),
    [
      '-v',
      'error',
      '-i',
      proxy,
      '-vf',
      'crop=2:2:64:64,scale=in_color_matrix=bt709',
      '-pix_fmt',
      'rgb24',
      '-threads:v',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { encoding: 'buffer' },
  )
  assert.equal(raw.length, 60 * 12)
  for (let i = 0; i < 60; i++) {
    const at = i * 12
    assert(raw[at + (i < 24 ? 0 : 2)] > 200, 'correct source frame at ' + (196 + i))
    assert(raw[at + (i < 24 ? 2 : 0)] < 40)
  }
  assert.deepEqual(await storage.get(stored.key), storedOriginal)
  assert.deepEqual(await snapshotDirs(), scratchBefore)
  const admissions = await Promise.all(
    Array.from({ length: 5 }, () => queuePrivateEditProxy(payload, actor, asset.id, interval)),
  )
  const { id } = admissions[0]
  assert(admissions.every((item) => item.id === id && item.state === 'queued'))
  await assert.rejects(readReadyPrivateEditProxy(payload, app, actor, id))
  const jobs = await payload.find({
    collection: 'payload-jobs',
    ...access,
    where: { taskSlug: { equals: 'creator-edit-proxy' } },
  })
  assert.equal(jobs.totalDocs, 1, 'only one durable Payload job for five admissions')
  assert.deepEqual(jobs.docs[0].input, { proxyId: id }, 'no raw source details in job input')
  const copy = 'private-edit-proxies/' + id + '.mp4'
  // Recreate the durable boundary after a prior worker wrote the object
  // but died before persisting readiness. This is not an actual SIGKILL.
  await storage.put(copy, Uint8Array.of(1, 2, 3), 'video/mp4')
  await payload.db.pool.query(
    "UPDATE payload_jobs SET processing=true, updated_at=now()-interval '10 minutes' WHERE id=$1",
    [jobs.docs[0].id],
  )
  await assert.rejects(readReadyPrivateEditProxy(payload, app, actor, id))
  await recoverInterruptedEditProxies(payload)
  await runQueueOnce(payload, {
    queue: 'media-heavy',
    schedules: false,
    where: { taskSlug: { equals: 'creator-edit-proxy' } },
    limit: 1,
    sequential: true,
  })
  const ready = await readReadyPrivateEditProxy(payload, app, actor, id)
  assert.deepEqual(ready.window, interval)
  assert.deepEqual(ready.bytes, new Uint8Array(result.bytes))
  assert.deepEqual(await queuePrivateEditProxy(payload, actor, asset.id, interval), {
    id,
    state: 'ready',
  })
  await assert.rejects(readReadyPrivateEditProxy(payload, app, outsider, id))
  await storage.put(copy, Uint8Array.of(1), 'video/mp4')
  await assert.rejects(readReadyPrivateEditProxy(payload, app, actor, id))
  await storage.put(copy, ready.bytes, 'video/mp4')
  await payload.update({
    collection: 'members',
    id: actor.memberId,
    ...access,
    data: { status: 'suspended' },
  })
  await assert.rejects(readReadyPrivateEditProxy(payload, app, actor, id))
  await payload.update({
    collection: 'members',
    id: actor.memberId,
    ...access,
    data: { status: 'active' },
  })
  // Force the second half of admission to fail in the real DB, after Payload
  // inserted its job. The encompassing transaction must leave no job behind.
  await payload.db.pool.query(`
    CREATE FUNCTION reject_proxy_acceptance_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'proxy acceptance rollback'; END $$;
    CREATE TRIGGER reject_proxy_insert BEFORE INSERT ON creator_edit_proxy_jobs
      FOR EACH ROW EXECUTE FUNCTION reject_proxy_acceptance_insert()
  `)
  try {
    await assert.rejects(queuePrivateEditProxy(payload, actor, asset.id, { start: 2, end: 3 }))
  } finally {
    await payload.db.pool.query(
      'DROP TRIGGER reject_proxy_insert ON creator_edit_proxy_jobs; DROP FUNCTION reject_proxy_acceptance_insert()',
    )
  }
  assert.equal(
    (
      await payload.find({
        collection: 'payload-jobs',
        ...access,
        where: { taskSlug: { equals: 'creator-edit-proxy' } },
      })
    ).totalDocs,
    1,
    'failed admission rolled back its Payload job',
  )
  const second = await queuePrivateEditProxy(payload, actor, asset.id, { start: 2, end: 3 })
  assert.notEqual(second.id, id)
  await assert.rejects(
    queuePrivateEditProxy(payload, actor, asset.id, { start: 3, end: 4 }),
    /limit has been reached/,
  )
  await payload.db.pool.query(
    "UPDATE creator_edit_proxy_jobs SET expires_at=now()-interval '1 second' WHERE id=$1",
    [id],
  )
  await assert.rejects(readReadyPrivateEditProxy(payload, app, actor, id))
  await cleanupExpiredEditProxies(payload, app)
  assert.equal(await storage.exists(copy), false)
  assert.deepEqual(await storage.get(stored.key), storedOriginal)
  console.log(
    'PASS five admissions used one job; interrupted-before-ready recovery, private and corrupt-copy refusal, quota, expiry, and original-preserving cleanup',
  )
  console.log(
    'PASS 4K owned source, private bounded copy, decoded interval, concurrent lock, foreign/stale/canceled/out-of-range and changed bytes rejected; originals unchanged and temporary files cleaned',
  )
} finally {
  await payload.destroy()
  await rm(dir, { recursive: true, force: true })
}
process.exit(0)
