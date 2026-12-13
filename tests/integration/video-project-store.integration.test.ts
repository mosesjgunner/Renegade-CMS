import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { getPayload } from 'payload'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'

import config from '../../src/payload.config'
import {
  GET as getMediaEdit,
  POST as postMediaEdit,
} from '../../src/app/(frontend)/api/creator-studio/media-edits/route'
import { runQueueOnce } from '../../src/modules/operations/job-runner'
import { mediaEditQueue } from '../../src/modules/creator-studio/media-edit-recipe'
import { consumeMagicLink, issueMagicLink } from '../../src/modules/identity/member-identity'
import {
  createEditProject,
  listEditProjects,
  ownEditProject,
} from '../../src/modules/creator-studio/media-edit-projects'
import {
  applyVideoClipMove,
  type VideoClipMove,
} from '../../src/modules/creator-studio/video-project/timeline-clip-move'
import { renderSavedStillTimeline } from '../../src/modules/creator-studio/video-project/still-v2-render'
import { loadConfig } from '../../src/modules/core/config'
import { resolveFfmpegBinary } from '../../src/modules/media/ffmpeg'
import { uploadPrivateStudioFile } from '../../src/modules/creator-studio/studio-upload'
import {
  createVideoProject,
  reopenVideoProject,
  restoreVideoProjectCheckpoint,
  saveVideoProject,
} from '../../src/modules/creator-studio/video-project/video-project-store'

it('persists native v2 revisions and owned source pins without converting v1 projects', async () => {
  const payload = await getPayload({ config })
  const access = { overrideAccess: true, depth: 0 } as const

  const newSite = () =>
    payload.create({
      collection: 'sites',
      ...access,
      data: {
        name: 'Video checkpoint proof',
        slug: 'video-checkpoint-' + randomUUID(),
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up'],
        creatorPolicy: {
          enabled: true,
          selfServiceSpaces: true,
          quotas: { bytes: 10_000_000, uploadCount: 4, exportJobs: 2, processingMinutes: 1 },
        },
      },
    })
  const [site, otherSite] = await Promise.all([newSite(), newSite()])
  const newMember = () =>
    payload.create({
      collection: 'members',
      ...access,
      data: {
        email: randomUUID() + '@example.test',
        displayName: 'Test creator',
        status: 'active',
      },
    })
  const [author, otherMember] = await Promise.all([newMember(), newMember()])
  const grant = async (siteId: string, memberId: string) => {
    await payload.create({
      collection: 'member-site-roles',
      ...access,
      data: {
        site: siteId,
        member: memberId,
        role: 'contributor',
        creatorCapabilities: ['media.upload', 'media.edit-own'],
      },
    })
    return { siteId, memberId }
  }
  const actor = await grant(site.id, author.id)
  const outsider = await grant(site.id, otherMember.id)
  const wrongSite = await grant(otherSite.id, author.id)
  const png = await sharp({
    create: { width: 32, height: 32, channels: 3, background: '#334e72' },
  })
    .png()
    .toBuffer()
  const uploaded = await uploadPrivateStudioFile(
    payload,
    actor,
    new Request('http://localhost/upload?title=Blue&alt=Blue+square', {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: new Uint8Array(png),
    }),
  )
  const rate = { num: 30_000, den: 1_001 }
  const input = {
    schema: 'renegade.videoProject',
    schemaVersion: 2,
    // The caller does not determine database id, site, owner or history.
    id: randomUUID(),
    siteId: otherSite.id,
    ownerId: otherMember.id,
    revision: 77,
    history: { cursor: 900, versions: [] },
    title: 'Native timeline',
    activeSequenceId: 'main',
    media: [{ mediaId: 'image', assetId: uploaded.id, kind: 'image' }],
    sequences: [
      {
        id: 'main',
        name: 'Main',
        rate,
        width: 64,
        height: 64,
        tracks: [
          {
            id: 'video',
            kind: 'video',
            clips: [
              {
                id: 'first',
                timelineStartFrame: 0,
                durationFrames: 30,
                mediaRef: { mediaId: 'image', sourceInFrame: 0, sourceOutFrame: 30 },
              },
            ],
          },
        ],
      },
    ],
    renderPresets: [{ id: 'wide', name: 'Wide', container: 'mp4', width: 64, height: 64, rate }],
    metadata: { 'test.keep': { value: true } },
  }

  const legacy = await createEditProject(payload, actor)
  await expect(createVideoProject(payload, outsider, input)).rejects.toMatchObject({ status: 404 })
  await expect(
    createVideoProject(payload, actor, { ...input, activeSequenceId: 'missing' }),
  ).rejects.toMatchObject({ status: 400 })
  const created = await createVideoProject(payload, actor, input)
  expect(created.id).not.toBe(input.id)
  expect(created).toMatchObject({ siteId: site.id, ownerId: author.id, revision: 1 })
  expect(await reopenVideoProject(payload, actor, created.id)).toEqual(created)
  await expect(reopenVideoProject(payload, outsider, created.id)).rejects.toMatchObject({
    status: 404,
  })
  await expect(reopenVideoProject(payload, wrongSite, created.id)).rejects.toMatchObject({
    status: 404,
  })
  await expect(ownEditProject(payload, actor, created.id)).rejects.toMatchObject({ status: 404 })
  await expect(reopenVideoProject(payload, actor, legacy.id)).rejects.toMatchObject({ status: 404 })
  expect(await listEditProjects(payload, actor)).toEqual([
    { id: legacy.id, title: legacy.recipe.title },
  ])

  const pins = async () =>
    (
      await payload.find({
        collection: 'media-usages',
        ...access,
        where: { usageKey: { equals: `creator-edit:${created.id}:source:${uploaded.id}` } },
      })
    ).docs

  expect(await pins()).toMatchObject([{ targetRevision: '1' }])
  const results = await Promise.allSettled(
    ['From tab one', 'From tab two'].map((title) =>
      saveVideoProject(payload, actor, created.id, 1, { ...input, title }),
    ),
  )
  expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
  expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
    reason: { status: 409 },
  })
  const saved = await reopenVideoProject(payload, actor, created.id)
  expect(saved).toMatchObject({ revision: 2, history: { cursor: 1 }, metadata: input.metadata })
  expect(saved.history.versions).toHaveLength(2)
  expect(await pins()).toMatchObject([{ targetRevision: '2' }])

  const commit = vi
    .spyOn(payload.db, 'commitTransaction')
    .mockRejectedValueOnce(new Error('test commit failure'))
  try {
    await expect(
      saveVideoProject(payload, actor, created.id, 2, { ...input, title: 'Do not persist' }),
    ).rejects.toThrow('test commit failure')
  } finally {
    commit.mockRestore()
  }
  expect(await reopenVideoProject(payload, actor, created.id)).toEqual(saved)
  expect(await pins()).toMatchObject([{ targetRevision: '2' }])

  const undo = await restoreVideoProjectCheckpoint(payload, actor, created.id, 2, 'undo')
  expect(undo).toMatchObject({ revision: 3, title: input.title, history: { cursor: 0 } })
  expect(await pins()).toMatchObject([{ targetRevision: '3' }])
  expect(await reopenVideoProject(payload, actor, created.id)).toEqual(undo)
  await expect(saveVideoProject(payload, actor, created.id, 2, input)).rejects.toMatchObject({
    status: 409,
  })
  await expect(
    restoreVideoProjectCheckpoint(payload, wrongSite, created.id, 3, 'redo'),
  ).rejects.toMatchObject({ status: 404 })
  const failedRestore = vi
    .spyOn(payload.db, 'commitTransaction')
    .mockRejectedValueOnce(new Error('test restore commit failure'))
  try {
    await expect(
      restoreVideoProjectCheckpoint(payload, actor, created.id, 3, 'redo'),
    ).rejects.toThrow('test restore commit failure')
  } finally {
    failedRestore.mockRestore()
  }
  expect(await reopenVideoProject(payload, actor, created.id)).toEqual(undo)
  expect(await pins()).toMatchObject([{ targetRevision: '3' }])
  const redone = await restoreVideoProjectCheckpoint(payload, actor, created.id, 3, 'redo')
  expect(redone).toMatchObject({ revision: 4, title: saved.title, history: { cursor: 1 } })
  await restoreVideoProjectCheckpoint(payload, actor, created.id, 4, 'undo')
  const branched = await saveVideoProject(payload, actor, created.id, 5, {
    ...input,
    title: 'New branch after undo',
  })
  expect(branched).toMatchObject({ revision: 6, history: { cursor: 1 } })
  expect(branched.history.versions).toHaveLength(2)
  expect(await restoreVideoProjectCheckpoint(payload, actor, created.id, 6, 'redo')).toEqual(
    branched,
  )

  await payload.update({
    collection: 'media-assets',
    ...access,
    id: uploaded.id,
    data: { rightsStatus: 'expired' },
  })
  await expect(
    restoreVideoProjectCheckpoint(payload, actor, created.id, 6, 'undo'),
  ).rejects.toMatchObject({ status: 404 })
  expect(await reopenVideoProject(payload, actor, created.id)).toEqual(branched)
  expect(await pins()).toMatchObject([{ targetRevision: '6' }])
  await payload.update({
    collection: 'media-assets',
    ...access,
    id: uploaded.id,
    data: { rightsStatus: 'pending' },
  })

  const crashSave = async (pauseAt: 'before' | 'after', title: string) => {
    const dir = await mkdtemp(join(tmpdir(), 'video-checkpoint-crash-'))
    const inputFile = join(dir, 'input.json')
    const marker = join(dir, 'marker')
    const document = { ...input, title }
    await writeFile(
      inputFile,
      JSON.stringify({ actor, projectId: created.id, input: { revision: 6, document } }),
      { mode: 0o600 },
    )
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        'tests/helpers/cre14-pause-project-save.ts',
        inputFile,
        marker,
        pauseAt,
        'video-project-v2',
      ],
      { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    child.stderr?.on('data', (bytes) => {
      stderr = (stderr + String(bytes)).slice(-4000)
    })
    const exited = new Promise<NodeJS.Signals | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (_code, signal) => resolve(signal))
    })
    void exited.catch(() => undefined)
    try {
      for (let elapsed = 0; elapsed < 30_000; elapsed += 100) {
        if ((await readFile(marker, 'utf8').catch(() => '')) === 'save-paused\n') break
        if (child.exitCode !== null || child.signalCode !== null)
          throw new Error('Save process exited before its commit marker: ' + stderr)
        if (elapsed === 29_900) throw new Error('Save process did not reach its marker: ' + stderr)
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      const revision = pauseAt === 'before' ? 6 : 7
      expect(await reopenVideoProject(payload, actor, created.id)).toMatchObject({ revision })
      expect(await pins()).toMatchObject([{ targetRevision: String(revision) }])
      expect(child.kill('SIGKILL')).toBe(true)
      expect(await exited).toBe('SIGKILL')
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited.catch(() => undefined)
      await rm(dir, { recursive: true, force: true })
    }
  }
  await crashSave('before', 'Must not survive rollback')
  expect(await reopenVideoProject(payload, actor, created.id)).toEqual(branched)
  expect(await pins()).toMatchObject([{ targetRevision: '6' }])
  await crashSave('after', 'Committed and recovered')
  const recovered = await reopenVideoProject(payload, actor, created.id)
  expect(recovered).toMatchObject({ title: 'Committed and recovered', revision: 7 })
  expect(recovered.history.versions).toHaveLength(3)
  expect(await pins()).toMatchObject([{ targetRevision: '7' }])
  await expect(
    saveVideoProject(payload, actor, created.id, 6, { ...input, title: 'Retry a lost response' }),
  ).rejects.toMatchObject({ status: 409 })
  expect(await reopenVideoProject(payload, actor, created.id)).toEqual(recovered)
  expect(await pins()).toMatchObject([{ targetRevision: '7' }])

  // Exercise the same authenticated HTTP handler an editor uses.
  const suffix = randomUUID()
  const origin = `https://creator-${suffix}.example.test`
  const otherOrigin = `https://other-creator-${suffix}.example.test`
  const settings = await payload.findGlobal({ slug: 'site-settings', ...access })
  const oldOrigins = settings.canonicalOriginsBySite
  await payload.updateGlobal({
    slug: 'site-settings',
    ...access,
    data: {
      canonicalOriginsBySite: {
        ...(oldOrigins as Record<string, string> | null),
        [site.id]: origin,
        [otherSite.id]: otherOrigin,
      },
    },
  })
  try {
    const auth = async (email: string | null | undefined) => {
      if (!email) throw new Error('The creator fixture needs an email.')
      const issued = await issueMagicLink(payload as never, email)
      const session = await consumeMagicLink(payload as never, issued.token!)
      expect(session?.sessionToken).toBeTruthy()
      const csrf = randomUUID()
      return {
        cookie: `renegade-member=${session!.sessionToken}; renegade-member-csrf=${csrf}`,
        'x-member-csrf': csrf,
      }
    }
    const signed = await auth(author.email)
    const signedOutsider = await auth(otherMember.email)
    const query = '?format=video-project-v2'
    const endpoint = '/api/creator-studio/media-edits'
    const request = (
      path: string,
      options: {
        host?: string
        auth?: Record<string, string>
        body?: unknown
        origin?: string
        headers?: Record<string, string>
      } = {},
    ) => {
      const host = options.host ?? origin
      return new Request(host + endpoint + path, {
        ...(options.body ? { method: 'POST', body: JSON.stringify(options.body) } : {}),
        headers: {
          host: new URL(host).host,
          origin: options.origin ?? host,
          ...(options.auth ?? signed),
          ...options.headers,
        },
      })
    }

    const create = await postMediaEdit(
      request(query, { body: { action: 'create', document: input } }),
    )
    expect(create.status, await create.clone().text()).toBe(201)
    expect(create.headers.get('cache-control')).toBe('private, no-store')
    const doc = await create.json()
    const target = query + '&id=' + doc.id
    const response = await getMediaEdit(request(target))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(doc)
    expect((await getMediaEdit(request(target, { auth: {} }))).status).toBe(401)
    expect((await getMediaEdit(request(target, { auth: signedOutsider }))).status).toBe(404)
    expect((await getMediaEdit(request(target, { host: otherOrigin }))).status).toBe(404)
    expect((await getMediaEdit(request('?id=' + doc.id))).status).toBe(404)
    expect((await getMediaEdit(request(query + '&id=' + legacy.id))).status).toBe(404)
    expect((await getMediaEdit(request('?id=' + legacy.id))).status).toBe(200)
    expect((await getMediaEdit(request(target + '&bundle=1'))).status).toBe(404)

    const saveBody = {
      action: 'save',
      revision: doc.revision,
      document: { ...input, title: 'Saved by API' },
    }
    expect((await postMediaEdit(request(target, { body: saveBody, auth: {} }))).status).toBe(403)
    expect(
      (await postMediaEdit(request(target, { body: saveBody, origin: otherOrigin }))).status,
    ).toBe(403)
    expect(
      (
        await postMediaEdit(
          request(query, { auth: signedOutsider, body: { action: 'create', document: input } }),
        )
      ).status,
    ).toBe(404)
    const written = await postMediaEdit(request(target, { body: saveBody }))
    expect(written.status, await written.clone().text()).toBe(200)
    expect(await written.json()).toMatchObject({ title: 'Saved by API', revision: 2 })
    expect((await postMediaEdit(request(target, { body: saveBody }))).status).toBe(409)
    expect((await postMediaEdit(request(target, { body: { action: 'export' } }))).status).toBe(409)
    expect(await (await getMediaEdit(request(target))).json()).toMatchObject({
      title: 'Saved by API',
      revision: 2,
    })
    const undoBody = { action: 'undo', revision: 2 }
    expect((await postMediaEdit(request(target, { body: undoBody, auth: {} }))).status).toBe(403)
    const restored = await postMediaEdit(request(target, { body: undoBody }))
    expect(restored.status, await restored.clone().text()).toBe(200)
    expect(await restored.json()).toMatchObject({ revision: 3, title: input.title })
    expect((await postMediaEdit(request(target, { body: undoBody }))).status).toBe(409)
    const redo = await postMediaEdit(request(target, { body: { action: 'redo', revision: 3 } }))
    expect(redo.status, await redo.clone().text()).toBe(200)
    expect(await redo.json()).toMatchObject({ revision: 4, title: 'Saved by API' })
    const beforeMove = await reopenVideoProject(payload, actor, doc.id)
    const renderPixels = async (revision: number, expectedFrames: number) => {
      const directory = await mkdtemp(join(tmpdir(), 'video-native-still-'))
      try {
        const rendered = await renderSavedStillTimeline(
          payload,
          loadConfig(),
          actor,
          doc.id,
          revision,
          directory,
        )
        expect(rendered).toMatchObject({
          frames: expectedFrames,
          fps: '30000/1001',
          width: 64,
          height: 64,
        })
        const { stdout } = await promisify(execFile)(
          resolveFfmpegBinary(),
          ['-v', 'error', '-i', rendered.output, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
          { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024, timeout: 20_000 },
        )
        expect(stdout.length).toBe(expectedFrames * 64 * 64 * 3)
        return (frame: number) => [
          ...stdout.subarray(
            (64 * 64 * frame + 32 * 64 + 32) * 3,
            (64 * 64 * frame + 32 * 64 + 32) * 3 + 3,
          ),
        ]
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }
    const beforePixels = await renderPixels(4, 30)
    expect(beforePixels(0)[2]).toBeGreaterThan(100)
    expect(beforePixels(29)[2]).toBeGreaterThan(100)
    const operation = { sequenceId: 'main', clipId: 'first', toFrame: 45 }
    const requestMove = { action: 'clip.move', revision: 4, operation }
    expect(
      (await postMediaEdit(request(target, { body: requestMove, auth: signedOutsider }))).status,
    ).toBe(404)
    expect(
      (
        await postMediaEdit(
          request(target, {
            body: { ...requestMove, operation: { ...operation, actorId: otherMember.id } },
          }),
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await postMediaEdit(
          request(target, { body: { ...requestMove, operation: { ...operation, toFrame: 1.5 } } }),
        )
      ).status,
    ).toBe(400)
    const noChange = await postMediaEdit(
      request(target, { body: { ...requestMove, operation: { ...operation, toFrame: 0 } } }),
    )
    expect(noChange.status).toBe(200)
    expect(await noChange.json()).toMatchObject({ revision: 4 })
    const failure = vi
      .spyOn(payload.db, 'commitTransaction')
      .mockRejectedValueOnce(new Error('move did not commit'))
    try {
      expect((await postMediaEdit(request(target, { body: requestMove }))).status).toBe(500)
    } finally {
      failure.mockRestore()
    }
    expect(await reopenVideoProject(payload, actor, doc.id)).toEqual(beforeMove)

    const result = await postMediaEdit(request(target, { body: requestMove }))
    expect(result.status, await result.clone().text()).toBe(200)
    const afterMove = await reopenVideoProject(payload, actor, doc.id)
    expect(afterMove).toMatchObject({ revision: 5, history: { cursor: 2 } })
    const savedHistory = afterMove.history.versions[2] as {
      ops: {
        type: 'clip.move'
        payload: { sequenceId: string } & VideoClipMove['payload']
        inverse: VideoClipMove
      }[]
    }
    expect(savedHistory.ops).toMatchObject([
      {
        type: 'clip.move',
        actorId: author.id,
        baseRevision: 4,
        payload: operation,
        inverse: {
          type: 'clip.move',
          payload: { clipId: 'first', toFrame: 0, toTrackId: 'video' },
        },
      },
    ])
    const [receipt] = savedHistory.ops
    const replayed = applyVideoClipMove(beforeMove, receipt.payload.sequenceId, receipt)
    expect(replayed).toMatchObject({ ok: true, document: { sequences: afterMove.sequences } })
    const reversed = applyVideoClipMove(afterMove, 'main', receipt.inverse)
    expect(reversed).toMatchObject({ ok: true, document: { sequences: beforeMove.sequences } })
    expect((await postMediaEdit(request(target, { body: requestMove }))).status).toBe(409)
    expect(await reopenVideoProject(payload, actor, doc.id)).toEqual(afterMove)
    const movePins = await payload.find({
      collection: 'media-usages',
      ...access,
      where: { usageKey: { equals: `creator-edit:${doc.id}:source:${uploaded.id}` } },
    })
    expect(movePins.docs).toMatchObject([{ targetRevision: '5' }])
    const afterPixels = await renderPixels(5, 75)
    expect(afterPixels(0).every((value) => value < 10)).toBe(true)
    expect(afterPixels(44).every((value) => value < 10)).toBe(true)
    expect(afterPixels(45)).toEqual(beforePixels(0))
    expect(afterPixels(74)).toEqual(beforePixels(29))
    const unsupported = await createVideoProject(payload, actor, {
      ...input,
      sequences: [
        {
          ...input.sequences[0],
          tracks: [...input.sequences[0].tracks, { id: 'extra', kind: 'audio', clips: [] }],
        },
      ],
    })
    const deniedDir = await mkdtemp(join(tmpdir(), 'video-native-still-denial-'))
    try {
      for (const [accessActor, projectId, revision, status] of [
        [wrongSite, doc.id, 5, 404],
        [actor, doc.id, 4, 409],
        [actor, unsupported.id, unsupported.revision, 409],
      ] as const) {
        await expect(
          renderSavedStillTimeline(
            payload,
            loadConfig(),
            accessActor,
            projectId,
            revision,
            deniedDir,
          ),
        ).rejects.toMatchObject({ status })
      }
    } finally {
      await rm(deniedDir, { recursive: true, force: true })
    }
    const profile = 'native-still-v2'
    const exportBody = { action: 'export', revision: 5, profile }
    const submitExport = (body: object) => postMediaEdit(request(target, { body }))
    const res = await submitExport(exportBody)
    expect(res.status, await res.clone().text()).toBe(202)
    const queued = await res.json()
    expect(queued).toMatchObject({ state: 'queued', revision: 5, profile, video: '' })
    const download = target + '&exportDownload=' + queued.id
    expect((await getMediaEdit(request(download))).status).toBe(404)
    expect(await (await submitExport(exportBody)).json()).toEqual(queued)
    expect((await submitExport({ ...exportBody, profile: 'vertical' })).status).toBe(409)
    expect((await submitExport({ ...exportBody, revision: 4 })).status).toBe(409)
    const tamperedResponse = await submitExport({ ...exportBody, requestKey: randomUUID() })
    expect(tamperedResponse.status, await tamperedResponse.clone().text()).toBe(202)
    const tampered = await tamperedResponse.json()
    expect((await submitExport({ ...exportBody, requestKey: randomUUID() })).status).toBe(409)
    const forged = await payload.findByID({
      collection: 'media-edit-exports',
      id: tampered.id,
      ...access,
    })
    await payload.update({
      collection: 'media-edit-exports',
      id: forged.id,
      ...access,
      data: { snapshot: { ...(forged.snapshot as object), hash: 'changed' } },
    })
    for (let revision = 5; revision < 29; revision++) {
      const response = await postMediaEdit(
        request(target, {
          body: { ...requestMove, revision, operation: { ...operation, toFrame: 45 + revision } },
        }),
      )
      expect(response.status, await response.clone().text()).toBe(200)
    }
    const bounded = await reopenVideoProject(payload, actor, doc.id)
    expect(bounded).toMatchObject({ revision: 29, history: { cursor: 23 } })
    expect(bounded.history.versions).toHaveLength(24)
    expect(bounded.history.versions[0]).toMatchObject({ ops: [] })
    expect(bounded.history.versions.at(-1)).toMatchObject({ ops: [{ type: 'clip.move' }] })
    // The queued renderer must use revision 5 even after its checkpoint has
    // rotated out of the current project. A digest mismatch produces no output.
    for (const id of [queued.id, tampered.id]) {
      const row = await payload.findByID({ collection: 'media-edit-exports', id, ...access })
      expect(row.jobId).toBeTruthy()
      await runQueueOnce(payload, {
        queue: mediaEditQueue,
        limit: 1,
        schedules: false,
        where: { id: { equals: row.jobId } },
      })
    }
    const list = await getMediaEdit(request(target + '&exports=1'))
    expect(list.status).toBe(200)
    const results = await list.json()
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: queued.id,
          state: 'ready',
          revision: 5,
          report: expect.objectContaining({ frames: 75, fps: '30000/1001' }),
        }),
        expect.objectContaining({ id: tampered.id, state: 'failed', video: '' }),
      ]),
    )
    expect((await getMediaEdit(request(target + '&exportDownload=' + tampered.id))).status).toBe(
      404,
    )
    expect((await getMediaEdit(request(download, { auth: {} }))).status).toBe(401)
    expect((await getMediaEdit(request(download, { auth: signedOutsider }))).status).toBe(404)
    expect((await getMediaEdit(request(download, { host: otherOrigin }))).status).toBe(404)
    const mp4 = await getMediaEdit(request(download))
    expect(
      mp4.status,
      await mp4
        .clone()
        .text()
        .then((text) => text.slice(0, 120)),
    ).toBe(200)
    expect(mp4.headers.get('content-type')).toBe('video/mp4')
    expect(mp4.headers.get('cache-control')).toBe('private, no-store')
    expect(mp4.headers.get('x-content-type-options')).toBe('nosniff')
    expect(mp4.headers.get('content-disposition')).toMatch(/^attachment;/)
    const bytes = Buffer.from(await mp4.arrayBuffer())
    expect(bytes.subarray(4, 8).toString()).toBe('ftyp')
    expect(results.find((item: { id: string }) => item.id === queued.id).report.videoChecksum).toBe(
      'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    )
    const range = await getMediaEdit(request(download, { headers: { range: 'bytes=0-15' } }))
    expect(range.status).toBe(206)
    expect(range.headers.get('content-range')).toBe('bytes 0-15/' + bytes.length)
    expect(Buffer.from(await range.arrayBuffer())).toEqual(bytes.subarray(0, 16))
  } finally {
    await payload.updateGlobal({
      slug: 'site-settings',
      ...access,
      data: { canonicalOriginsBySite: oldOrigins },
    })
  }
}, 150_000)
