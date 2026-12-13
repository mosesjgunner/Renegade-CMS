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
import {
  editStart,
  mediaEditQueue,
  newClip,
} from '../../src/modules/creator-studio/media-edit-recipe'
import { consumeMagicLink, issueMagicLink } from '../../src/modules/identity/member-identity'
import {
  createEditProject,
  editHash,
  listEditProjects,
  ownEditProject,
  saveEditProject,
} from '../../src/modules/creator-studio/media-edit-projects'
import {
  applyVideoClipMove,
  type VideoClipMove,
} from '../../src/modules/creator-studio/video-project/timeline-clip-move'
import { readOwnedVfrConform } from '../../src/modules/creator-studio/video-project/slip-source-proof'
import { applyVideoStillCut } from '../../src/modules/creator-studio/video-project/timeline-still-split'
import { applyVideoClipSlip } from '../../src/modules/creator-studio/video-project/timeline-clip-slip'
import { applyVideoClipTrim } from '../../src/modules/creator-studio/video-project/timeline-clip-trim'
import {
  applyVideoPointMarkerMove,
  applyVideoPointMarkerUpdate,
} from '../../src/modules/creator-studio/video-project/timeline-point-marker'
import type {
  VideoCheckpoint,
  VideoMarkerMoveReceipt,
  VideoMarkerUpdateReceipt,
  VideoSlipReceipt,
  VideoTrimReceipt,
} from '../../src/modules/creator-studio/video-project/video-checkpoint'
import { renderSavedStillTimeline } from '../../src/modules/creator-studio/video-project/still-v2-render'
import { loadConfig } from '../../src/modules/core/config'
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../../src/modules/media/ffmpeg'
import { uploadPrivateStudioFile } from '../../src/modules/creator-studio/studio-upload'
import {
  createVideoProject,
  readSavedVideoRenderInput,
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
    const marked = await createVideoProject(payload, actor, {
      ...input,
      sequences: [
        {
          ...input.sequences[0],
          markers: [
            { id: 'review', startFrame: 7, title: 'Review here', colorHex: '#22cc88' },
            { id: 'chapter', startFrame: 0, kind: 'chapter', title: 'Intro' },
            { id: 'range', startFrame: 12, durationFrames: 3, kind: 'marker' },
            { id: 'untitled', startFrame: 23, note: 'Keep the position and note' },
          ],
        },
      ],
    })
    const markerTarget = query + '&id=' + marked.id
    const changeMarker = (
      markerId: string,
      toFrame: number,
      revision = marked.revision,
      auth = signed,
    ) =>
      postMediaEdit(
        request(markerTarget, {
          auth,
          body: {
            action: 'marker.move',
            revision,
            operation: { sequenceId: 'main', markerId, toFrame },
          },
        }),
      )
    expect((await changeMarker('review', 15, marked.revision, signedOutsider)).status).toBe(404)
    expect((await changeMarker('review', 0.5)).status).toBe(400)
    expect((await changeMarker('review', 30)).status).toBe(409)
    expect((await changeMarker('range', 2)).status).toBe(409)
    expect((await changeMarker('chapter', 2)).status).toBe(409)
    expect(await (await changeMarker('review', 7)).json()).toEqual(marked)

    const movedResponse = await changeMarker('review', 15)
    expect(movedResponse.status, await movedResponse.clone().text()).toBe(200)
    const moved = await reopenVideoProject(payload, actor, marked.id)
    expect(await movedResponse.json()).toEqual(moved)
    expect(moved.sequences[0].markers).toEqual([
      { id: 'review', startFrame: 15, title: 'Review here', colorHex: '#22cc88' },
      ...marked.sequences[0].markers!.slice(1),
    ])
    expect(moved.sequences[0].tracks).toEqual(marked.sequences[0].tracks)
    expect(moved.media).toEqual(marked.media)
    const [earlier, later] = moved.history.versions as readonly VideoCheckpoint[]
    expect(later.dependencies).toEqual(earlier.dependencies)
    const [markerReceipt] = later.ops as readonly VideoMarkerMoveReceipt[]
    expect(markerReceipt).toMatchObject({
      type: 'marker.move',
      actorId: actor.memberId,
      baseRevision: marked.revision,
      inverse: {
        type: 'marker.move',
        payload: { sequenceId: 'main', markerId: 'review', toFrame: 7 },
      },
    })
    const replayedMarker = applyVideoPointMarkerMove(marked, markerReceipt)
    const invertedMarker = applyVideoPointMarkerMove(moved, markerReceipt.inverse)
    if (!replayedMarker.ok || !invertedMarker.ok) throw new Error('Marker receipt did not replay')
    const projectHash = (sequences: typeof marked.sequences, checkpoint: VideoCheckpoint) =>
      editHash({
        snapshot: { ...checkpoint.snapshot, sequences },
        dependencies: checkpoint.dependencies,
      })
    expect(projectHash(replayedMarker.document.sequences, later)).toBe(later.hash)
    expect(projectHash(invertedMarker.document.sequences, earlier)).toBe(earlier.hash)
    expect((await changeMarker('review', 10)).status).toBe(409)
    expect(await reopenVideoProject(payload, actor, marked.id)).toEqual(moved)

    const markerHistory = async (action: 'undo' | 'redo', revision: number) => {
      const response = await postMediaEdit(request(markerTarget, { body: { action, revision } }))
      expect(response.status, await response.clone().text()).toBe(200)
      return response.json()
    }
    const markerUndone = await markerHistory('undo', moved.revision)
    expect(markerUndone.sequences).toEqual(marked.sequences)
    const markerRedone = await markerHistory('redo', markerUndone.revision)
    expect(markerRedone.sequences).toEqual(moved.sequences)
    expect(await (await getMediaEdit(request(markerTarget))).json()).toEqual(markerRedone)
    const markerPins = await payload.find({
      collection: 'media-usages',
      ...access,
      where: { usageKey: { equals: `creator-edit:${marked.id}:source:${uploaded.id}` } },
    })
    expect(markerPins.docs).toMatchObject([{ targetRevision: String(markerRedone.revision) }])

    const beforeTitle = await reopenVideoProject(payload, actor, marked.id)
    const titleSelection = { sequenceId: 'main', markerId: 'untitled', title: 'Cut review • 2' }
    const renameMarker = (
      operation: Record<string, unknown> = titleSelection,
      revision = beforeTitle.revision,
      auth = signed,
    ) =>
      postMediaEdit(
        request(markerTarget, {
          auth,
          body: { action: 'marker.update', revision, operation },
        }),
      )
    expect((await renameMarker(titleSelection, beforeTitle.revision, signedOutsider)).status).toBe(
      404,
    )
    expect((await renameMarker({ ...titleSelection, markerId: 'range' })).status).toBe(409)
    expect((await renameMarker({ ...titleSelection, title: 'x'.repeat(201) })).status).toBe(400)
    expect((await renameMarker({ ...titleSelection, toFrame: 0 })).status).toBe(400)
    expect(await (await renameMarker({ ...titleSelection, title: null })).json()).toEqual(
      beforeTitle,
    )

    const renamed = await renameMarker()
    expect(renamed.status, await renamed.clone().text()).toBe(200)
    const named = await reopenVideoProject(payload, actor, marked.id)
    expect(await renamed.json()).toEqual(named)
    expect(named.sequences[0].markers).toEqual([
      ...beforeTitle.sequences[0].markers!.slice(0, -1),
      { ...beforeTitle.sequences[0].markers!.at(-1), title: titleSelection.title },
    ])
    expect(named.sequences[0].tracks).toEqual(beforeTitle.sequences[0].tracks)
    expect(named.media).toEqual(beforeTitle.media)
    const oldCheckpoint = beforeTitle.history.versions[
      beforeTitle.history.cursor
    ] as VideoCheckpoint
    const namedCheckpoint = named.history.versions[named.history.cursor] as VideoCheckpoint
    expect(namedCheckpoint.dependencies).toEqual(oldCheckpoint.dependencies)
    const [titleReceipt] = namedCheckpoint.ops as readonly VideoMarkerUpdateReceipt[]
    expect(titleReceipt).toMatchObject({
      type: 'marker.update',
      baseRevision: beforeTitle.revision,
      payload: titleSelection,
      inverse: { type: 'marker.update', payload: { ...titleSelection, title: null } },
    })
    const replayedTitle = applyVideoPointMarkerUpdate(beforeTitle, titleReceipt)
    const undoneTitle = applyVideoPointMarkerUpdate(named, titleReceipt.inverse)
    if (!replayedTitle.ok || !undoneTitle.ok) throw new Error('Title receipt did not replay')
    expect(projectHash(replayedTitle.document.sequences, namedCheckpoint)).toBe(
      namedCheckpoint.hash,
    )
    expect(projectHash(undoneTitle.document.sequences, oldCheckpoint)).toBe(oldCheckpoint.hash)
    expect((await renameMarker()).status).toBe(409)
    expect(await reopenVideoProject(payload, actor, marked.id)).toEqual(named)
    const pgUndone = await markerHistory('undo', named.revision)
    expect(pgUndone.sequences).toEqual(beforeTitle.sequences)
    expect(pgUndone.sequences[0].markers.at(-1)).not.toHaveProperty('title')
    const pgRedone = await markerHistory('redo', pgUndone.revision)
    expect(pgRedone.sequences).toEqual(named.sequences)
    expect(await (await getMediaEdit(request(markerTarget))).json()).toEqual(pgRedone)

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
    await payload.update({
      collection: 'sites',
      id: site.id,
      ...access,
      data: {
        creatorPolicy: {
          enabled: true,
          selfServiceSpaces: true,
          quotas: { bytes: 20_000_000, uploadCount: 5, exportJobs: 8, processingMinutes: 1 },
        },
      },
    })
    const red = await uploadPrivateStudioFile(
      payload,
      actor,
      new Request('http://localhost/upload?title=Red&alt=Red+square', {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: new Uint8Array(
          await sharp({ create: { width: 32, height: 32, channels: 3, background: '#aa3322' } })
            .png()
            .toBuffer(),
        ),
      }),
    )
    const recipe = {
      ...editStart(),
      title: 'Still recipe',
      // The first absolute boundary rounds to 5; the second to 9.
      // Rounding each 0.15s duration independently would incorrectly give 10.
      clips: [newClip(uploaded.id, 0.15), newClip(red.id, 0.15)],
      chapters: [
        { at: 0, title: 'Blue = start' },
        { at: 0.167, title: 'Red #2; finish' },
      ],
    }
    const v1 = await createEditProject(payload, actor, recipe)
    const savedLegacy = await saveEditProject(payload, actor, v1.id, {
      action: 'save',
      revision: v1.revision,
      recipe: {
        ...recipe,
        title: 'Alternate still recipe',
        chapters: [recipe.chapters[0], { at: 0.2, title: 'Alternate red' }],
      },
    })
    const current = await saveEditProject(payload, actor, v1.id, {
      action: 'undo',
      revision: savedLegacy.revision,
    })
    const oldUrl = '?id=' + v1.id
    const convertUrl = query + '&id=' + v1.id
    const cloneBody = { action: 'convert-still-recipe', revision: current.revision }
    const reject = await createEditProject(payload, actor, {
      ...recipe,
      clips: [{ ...recipe.clips[0], fadeIn: 0.05 }, recipe.clips[1]],
    })
    const blocked = await postMediaEdit(
      request(query + '&id=' + reject.id, {
        body: { ...cloneBody, revision: reject.revision },
      }),
    )
    expect(blocked.status).toBe(409)
    expect(await blocked.json()).toMatchObject({ error: expect.stringContaining('effects') })
    const betweenFrames = await createEditProject(payload, actor, {
      ...recipe,
      chapters: [recipe.chapters[0], { at: 0.15, title: 'Not on grid' }],
    })
    const refusedChapter = await postMediaEdit(
      request(query + '&id=' + betweenFrames.id, {
        body: { ...cloneBody, revision: betweenFrames.revision },
      }),
    )
    expect(refusedChapter.status).toBe(409)
    expect(await refusedChapter.json()).toMatchObject({
      error: expect.stringContaining('Chapter 2 cannot be preserved'),
    })
    expect(await (await getMediaEdit(request('?id=' + betweenFrames.id))).json()).toEqual(
      betweenFrames,
    )
    expect(
      (await postMediaEdit(request(convertUrl, { body: { ...cloneBody, revision: v1.revision } })))
        .status,
    ).toBe(409)
    expect(
      (await postMediaEdit(request(convertUrl, { auth: signedOutsider, body: cloneBody }))).status,
    ).toBe(404)
    expect(
      (await postMediaEdit(request(convertUrl, { host: otherOrigin, body: cloneBody }))).status,
    ).toBe(404)
    const copies = await Promise.all(
      [0, 1].map(() => postMediaEdit(request(convertUrl, { body: cloneBody }))),
    )
    expect(copies.map((item) => item.status).sort()).toEqual([200, 201])
    const documents = await Promise.all(copies.map((item) => item.json()))
    const [converted] = documents
    expect(documents[1]).toEqual(converted)
    expect(converted.id).not.toBe(v1.id)
    expect(converted).toMatchObject({
      title: recipe.title,
      origin: {
        kind: 'recipe-v1-converted',
        sourceProjectId: v1.id,
        sourceRecipeHash: current.hash,
      },
      history: {
        cursor: 0,
        versions: [{ dependencies: current.dependencies }, { dependencies: current.dependencies }],
      },
      metadata: {
        mappingReport: {
          frames: 9,
          availableExport: 'landscape-720p',
          preserved: expect.arrayContaining(['chapter titles and millisecond timing']),
        },
      },
      sequences: [
        {
          markers: [
            { kind: 'chapter', startFrame: 0, title: 'Blue = start' },
            { kind: 'chapter', startFrame: 5, title: 'Red #2; finish' },
          ],
          tracks: [
            {
              clips: [
                { timelineStartFrame: 0, durationFrames: 5 },
                { timelineStartFrame: 5, durationFrames: 4 },
              ],
            },
          ],
        },
      ],
    })
    const newUrl = query + '&id=' + converted.id
    const redoConverted = await postMediaEdit(
      request(newUrl, { body: { action: 'redo', revision: converted.revision } }),
    )
    expect(redoConverted.status, await redoConverted.clone().text()).toBe(200)
    const redone = await redoConverted.json()
    expect(redone).toMatchObject({
      title: savedLegacy.recipe.title,
      history: { cursor: 1 },
      sequences: [
        {
          markers: [
            { kind: 'chapter', startFrame: 0, title: 'Blue = start' },
            { kind: 'chapter', startFrame: 6, title: 'Alternate red' },
          ],
        },
      ],
    })
    const undoConverted = await postMediaEdit(
      request(newUrl, { body: { action: 'undo', revision: redone.revision } }),
    )
    expect(undoConverted.status, await undoConverted.clone().text()).toBe(200)
    const restoredCopy = await undoConverted.json()
    expect(restoredCopy).toMatchObject({ title: recipe.title, history: { cursor: 0 } })
    expect(restoredCopy.sequences[0].markers).toEqual(converted.sequences[0].markers)
    expect(await (await getMediaEdit(request(oldUrl))).json()).toEqual(current)
    expect(await (await getMediaEdit(request(newUrl))).json()).toEqual(restoredCopy)

    const runExport = async (url: string, revision: number, profile: string) => {
      const response = await postMediaEdit(
        request(url, { body: { action: 'export', revision, profile } }),
      )
      expect(response.status, await response.clone().text()).toBe(202)
      const pending = await response.json()
      const row = await payload.findByID({
        collection: 'media-edit-exports',
        id: pending.id,
        ...access,
      })
      await runQueueOnce(payload, {
        queue: mediaEditQueue,
        limit: 1,
        schedules: false,
        where: { id: { equals: row.jobId } },
      })
      const results = await (await getMediaEdit(request(url + '&exports=1'))).json()
      const output = results.find((item: { id: string }) => item.id === row.id)
      expect(output).toMatchObject({ state: 'ready' })
      const mp4 = await getMediaEdit(
        request(
          profile === 'landscape' ? '?asset=' + output.video : url + '&exportDownload=' + row.id,
        ),
      )
      expect(mp4.status).toBe(200)
      return Buffer.from(await mp4.arrayBuffer())
    }
    const oldMp4 = await runExport(oldUrl, current.revision, 'landscape')
    const newMp4 = await runExport(newUrl, restoredCopy.revision, profile)
    const renderCheckDir = await mkdtemp(join(tmpdir(), 'recipe-conversion-compare-'))
    try {
      const inspect = async (name: string, bytes: Buffer) => {
        const filename = join(renderCheckDir, name)
        await writeFile(filename, bytes)
        const { stdout } = await promisify(execFile)(resolveFfprobeBinary(), [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-count_frames',
          '-show_chapters',
          '-show_entries',
          'stream=nb_read_frames,width,height,avg_frame_rate:chapter=start_time,end_time:chapter_tags=title',
          '-of',
          'json',
          filename,
        ])
        const pixels = await promisify(execFile)(
          resolveFfmpegBinary(),
          [
            '-v',
            'error',
            '-i',
            filename,
            '-vf',
            'scale=2:2',
            '-pix_fmt',
            'rgb24',
            '-f',
            'rawvideo',
            'pipe:1',
          ],
          { encoding: 'buffer' },
        )
        const result = JSON.parse(stdout)
        return { stream: result.streams[0], chapters: result.chapters, pixels: pixels.stdout }
      }
      const oldOutput = await inspect('legacy.mp4', oldMp4)
      const newOutput = await inspect('converted.mp4', newMp4)
      expect(oldOutput.stream).toEqual({
        width: 1280,
        height: 720,
        avg_frame_rate: '30/1',
        nb_read_frames: '9',
      })
      expect(newOutput.stream).toEqual(oldOutput.stream)
      expect(oldOutput.chapters).toEqual([
        { start_time: '0.000000', end_time: '0.167000', tags: { title: 'Blue = start' } },
        { start_time: '0.167000', end_time: '0.300000', tags: { title: 'Red #2; finish' } },
      ])
      expect(newOutput.chapters).toEqual(oldOutput.chapters)
      for (const output of [oldOutput, newOutput]) {
        const frame = (index: number) => output.pixels.subarray(index * 12, index * 12 + 3)
        expect(frame(0)).toEqual(frame(4))
        expect(frame(5)).toEqual(frame(8))
        expect(frame(4)[2]).toBeGreaterThan(frame(4)[0])
        expect(frame(5)[0]).toBeGreaterThan(frame(5)[2])
      }
    } finally {
      await rm(renderCheckDir, { recursive: true, force: true })
    }
    // Captioned v1 exports remain available. P1 projects their cues but must
    // not publish a v2 result that silently omits the unimplemented track.
    const captionRecipe = {
      ...recipe,
      title: 'Captioned still recipe',
      captions: [
        { start: 0, end: 0.1, text: 'First scene' },
        { start: 0.167, end: 0.267, text: 'Second scène' },
      ],
    }
    const captionsV1 = await createEditProject(payload, actor, captionRecipe)
    const nextCaptions = await saveEditProject(payload, actor, captionsV1.id, {
      action: 'save',
      revision: captionsV1.revision,
      recipe: {
        ...captionRecipe,
        captions: [captionRecipe.captions[0], { start: 0.2, end: 0.3, text: 'Alternate' }],
      },
    })
    const legacyCaptionUrl = '?id=' + captionsV1.id
    const legacyCaption = await saveEditProject(payload, actor, captionsV1.id, {
      action: 'undo',
      revision: nextCaptions.revision,
    })
    const convertCaptions = (id: string, revision: number) =>
      postMediaEdit(
        request(query + '&id=' + id, { body: { action: 'convert-still-recipe', revision } }),
      )
    const convertedCaptions = await convertCaptions(captionsV1.id, legacyCaption.revision)
    expect(convertedCaptions.status, await convertedCaptions.clone().text()).toBe(201)
    const captionCopy = await convertedCaptions.json()
    expect(captionCopy).toMatchObject({
      captionTracks: [
        {
          id: 'legacy-captions',
          source: 'manual',
          language: 'en',
          cues: [
            { startFrame: 0, endFrame: 3, text: 'First scene' },
            { startFrame: 5, endFrame: 8, text: 'Second scène' },
          ],
        },
      ],
      sequences: [
        {
          tracks: [
            { kind: 'video' },
            {
              kind: 'caption',
              clips: [
                {
                  timelineStartFrame: 0,
                  durationFrames: 9,
                  captionRef: { captionTrackId: 'legacy-captions' },
                },
              ],
            },
          ],
        },
      ],
      metadata: {
        mappingReport: {
          availableExport: null,
          captionLanguageAssumption: expect.stringContaining('legacy recipe'),
        },
      },
      history: {
        cursor: 0,
        versions: [
          { dependencies: legacyCaption.dependencies },
          { dependencies: legacyCaption.dependencies },
        ],
      },
    })
    expect(await (await convertCaptions(captionsV1.id, legacyCaption.revision)).json()).toEqual(
      captionCopy,
    )
    const newCaptionUrl = query + '&id=' + captionCopy.id
    const captionCopyRedo = await postMediaEdit(
      request(newCaptionUrl, { body: { action: 'redo', revision: captionCopy.revision } }),
    )
    expect(captionCopyRedo.status).toBe(200)
    const captionRedone = await captionCopyRedo.json()
    expect(captionRedone.captionTracks[0].cues[1]).toMatchObject({
      startFrame: 6,
      endFrame: 9,
      text: 'Alternate',
    })
    const captionCopyUndo = await postMediaEdit(
      request(newCaptionUrl, { body: { action: 'undo', revision: captionRedone.revision } }),
    )
    expect(captionCopyUndo.status).toBe(200)
    const captionRestored = await captionCopyUndo.json()
    expect(captionRestored.captionTracks).toEqual(captionCopy.captionTracks)
    expect((await (await getMediaEdit(request(newCaptionUrl))).json()).captionTracks).toEqual(
      captionCopy.captionTracks,
    )
    const refusedCaptionExport = await postMediaEdit(
      request(newCaptionUrl, {
        body: { action: 'export', revision: captionRestored.revision, profile },
      }),
    )
    expect(refusedCaptionExport.status).toBe(409)
    expect(await refusedCaptionExport.json()).toMatchObject({
      error: expect.stringContaining('Export the original recipe instead'),
    })
    const offGridCaption = await createEditProject(payload, actor, {
      ...captionRecipe,
      captions: [{ start: 0.05, end: 0.15, text: 'In between frames' }],
    })
    const refusedCaptionCopy = await convertCaptions(offGridCaption.id, offGridCaption.revision)
    expect(refusedCaptionCopy.status).toBe(409)
    expect(await refusedCaptionCopy.json()).toMatchObject({
      error: expect.stringContaining('Caption 1 cannot be preserved'),
    })
    expect(await (await getMediaEdit(request('?id=' + offGridCaption.id))).json()).toEqual(
      offGridCaption,
    )
    const captionWitnessDir = await mkdtemp(join(tmpdir(), 'recipe-caption-compare-'))
    try {
      const filename = join(captionWitnessDir, 'legacy-captioned.mp4')
      await writeFile(
        filename,
        await runExport(legacyCaptionUrl, legacyCaption.revision, 'landscape'),
      )
      const { stdout } = await promisify(execFile)(resolveFfmpegBinary(), [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-i',
        filename,
        '-map',
        '0:s:0',
        '-f',
        'srt',
        'pipe:1',
      ])
      const decoded = stdout
        .trim()
        .split(/\n\n+/)
        .map((entry) => entry.split('\n').slice(1))
      const timestamp = (frame: number) =>
        '00:00:00,' + String(Math.round((frame * 1000) / 30)).padStart(3, '0')
      expect(decoded).toEqual(
        captionRestored.captionTracks[0].cues.map(
          ({
            startFrame,
            endFrame,
            text,
          }: {
            startFrame: number
            endFrame: number
            text: string
          }) => [`${timestamp(startFrame)} --> ${timestamp(endFrame)}`, text],
        ),
      )
      expect(await (await getMediaEdit(request(legacyCaptionUrl))).json()).toEqual(legacyCaption)
    } finally {
      await rm(captionWitnessDir, { recursive: true, force: true })
    }
    const footage = await mkdtemp(join(tmpdir(), 'video-slip-fixture-'))
    const uploadFootage = async (label: string, variable: boolean | 'long-vfr') => {
      const filename = join(
        footage,
        variable === 'long-vfr' ? 'vfr-end.mp4' : variable ? 'variable.mp4' : 'camera.mp4',
      )
      await promisify(execFile)(resolveFfmpegBinary(), [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=s=64x64:r=30',
        ...(variable
          ? [
              '-vf',
              variable === 'long-vfr'
                ? "settb=1/3000,setpts='floor(N*36100/174)+if(eq(N,174),0,mod(N,5)*7)'"
                : "settb=1/3000,setpts='PTS+if(eq(N,23),100,if(eq(mod(N,5),2),20,0))'",
              '-fps_mode',
              'vfr',
              '-enc_time_base',
              '1:3000',
              '-bf',
              '0',
            ]
          : []),
        '-frames:v',
        variable === 'long-vfr' ? '175' : '24',
        '-an',
        '-c:v',
        'libx264',
        ...(variable === 'long-vfr' ? ['-bsf:v', 'setts=duration=100'] : []),
        '-threads',
        '1',
        filename,
      ])
      // Both containers claim 30 fps on average. Only the decoded timestamps
      // distinguish the fixture with unequal frame intervals.
      const rate = await promisify(execFile)(resolveFfprobeBinary(), [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=avg_frame_rate',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filename,
      ])
      if (variable !== 'long-vfr') expect(rate.stdout.trim()).toBe('30/1')
      const body = await readFile(filename)
      return uploadPrivateStudioFile(
        payload,
        actor,
        new Request(origin + '/upload?' + new URLSearchParams({ title: label, alt: label }), {
          method: 'POST',
          headers: { 'content-type': 'video/mp4' },
          body: new Uint8Array(body),
        }),
      )
    }
    try {
      const camera = await uploadFootage('Slip camera', false)
      const variable = await uploadFootage('Variable rate clip', true)
      const footageProject = (
        assetId: string,
        { locked = false, durationFrames = 24 }: { locked?: boolean; durationFrames?: number } = {},
      ) =>
        createVideoProject(payload, actor, {
          ...input,
          title: 'Camera edit',
          renderPresets: [{ ...input.renderPresets[0], rate: { num: 30, den: 1 } }],
          media: [{ mediaId: 'camera', assetId, kind: 'video', durationFrames }],
          sequences: [
            {
              id: 'main',
              name: 'Main',
              width: 64,
              height: 64,
              rate: { num: 30, den: 1 },
              tracks: [
                {
                  id: 'picture',
                  kind: 'video',
                  locked,
                  clips: [
                    {
                      id: 'camera-clip',
                      timelineStartFrame: 10,
                      durationFrames: 8,
                      mediaRef: { mediaId: 'camera', sourceInFrame: 2, sourceOutFrame: 10 },
                    },
                  ],
                },
              ],
            },
          ],
        })
      const empty = await createVideoProject(payload, actor, {
        ...input,
        media: [],
        sequences: [
          {
            id: 'main',
            name: 'Main',
            width: 64,
            height: 64,
            rate: { num: 30, den: 1 },
            tracks: [{ id: 'picture', kind: 'video', clips: [] }],
          },
        ],
      })
      const add = (
        selected: string,
        revision = empty.revision,
        options: { auth?: Record<string, string>; host?: string; forged?: boolean } = {},
      ) =>
        postMediaEdit(
          request(query + '&id=' + empty.id, {
            ...options,
            body: {
              action: 'source.append-cfr',
              revision,
              operation: { assetId: selected, ...(options.forged ? { frameCount: 3 } : {}) },
            },
          }),
        )
      expect((await add(camera.id, 0)).status).toBe(409)
      expect((await add(camera.id, 1, { forged: true })).status).toBe(400)
      expect((await add(camera.id, 1, { auth: signedOutsider })).status).toBe(404)
      expect((await add(camera.id, 1, { host: otherOrigin })).status).toBe(404)
      expect((await add(variable.id)).status).toBe(409)
      expect(await reopenVideoProject(payload, actor, empty.id)).toEqual(empty)
      const appended = await add(camera.id)
      expect(appended.status, await appended.clone().text()).toBe(200)
      const placed = await appended.json()
      expect(placed).toMatchObject({
        revision: 2,
        media: [
          {
            assetId: camera.id,
            durationFrames: 24,
            sourceRate: { num: 30, den: 1 },
            sourceTimebase: { kind: 'cfr' },
            checksum: expect.stringMatching(/^sha256:/),
          },
        ],
        sequences: [
          {
            tracks: [
              {
                clips: [
                  {
                    timelineStartFrame: 0,
                    durationFrames: 24,
                    mediaRef: { sourceInFrame: 0, sourceOutFrame: 24 },
                  },
                ],
              },
            ],
          },
        ],
      })
      expect(await reopenVideoProject(payload, actor, empty.id)).toEqual(placed)
      expect((await add(camera.id)).status).toBe(409)
      // Separate synthetic witness; not the original 17-S7 fixture.
      const longVariable = await uploadFootage('Conform end-boundary witness', 'long-vfr')
      const saved = await footageProject(longVariable.id, { durationFrames: 362 })
      const { dependencies } = await readSavedVideoRenderInput(
        payload,
        actor,
        saved.id,
        saved.revision,
      )
      const pin = dependencies[0]
      const proof = await readOwnedVfrConform(payload, actor, pin, { num: 30, den: 1 })
      expect(proof.checksum).toBe(pin.checksum)
      expect(proof.sourceFrameCount).toBe(175)
      expect(proof.sourceEnd.ticks * proof.sourceEnd.numerator * 30n).toBe(
        362n * proof.sourceEnd.denominator,
      )
      expect(proof.conform.frameCount).toBe(362)
      expect(proof.conform.range(359, 362).at(-1)).toBe(174)
      expect(() => proof.conform.range(361, 363)).toThrow(RangeError)
      await expect(
        readOwnedVfrConform(
          payload,
          actor,
          { ...pin, checksum: '0'.repeat(64) },
          { num: 30, den: 1 },
        ),
      ).rejects.toThrow()

      // Harness only: convert the source with FFmpeg, sampling by the production
      // conform map. Lossless re-decode verifies the actual final source pixels.
      const ffmpeg = promisify(execFile)
      const decode = async (path: string) =>
        (
          await ffmpeg(
            resolveFfmpegBinary(),
            [
              '-v',
              'error',
              '-i',
              path,
              '-fps_mode',
              'passthrough',
              '-pix_fmt',
              'yuv420p',
              '-threads',
              '1',
              '-f',
              'rawvideo',
              'pipe:1',
            ],
            { encoding: 'buffer', maxBuffer: 3 * 1024 * 1024 },
          )
        ).stdout
      const natural = await decode(join(footage, 'vfr-end.mp4'))
      const stride = (64 * 64 * 3) / 2
      expect(natural.length).toBe(175 * stride)
      const frame = (index: number) => natural.subarray(index * stride, (index + 1) * stride)
      const mapped = Buffer.concat(proof.conform.range(0, 362).map(frame))
      await writeFile(join(footage, 'mapped.yuv'), mapped)
      const output = join(footage, 'true-cfr.mp4')
      await ffmpeg(resolveFfmpegBinary(), [
        '-v',
        'error',
        '-f',
        'rawvideo',
        '-pixel_format',
        'yuv420p',
        '-video_size',
        '64x64',
        '-framerate',
        '30',
        '-i',
        join(footage, 'mapped.yuv'),
        '-c:v',
        'libx264',
        '-qp',
        '0',
        '-threads',
        '1',
        '-video_track_timescale',
        '3000',
        output,
      ])
      const { stdout } = await ffmpeg(resolveFfprobeBinary(), [
        '-v',
        'error',
        '-show_frames',
        '-show_streams',
        '-show_entries',
        'stream=avg_frame_rate,time_base,duration_ts:frame=best_effort_timestamp',
        '-of',
        'json',
        output,
      ])
      const inspected = JSON.parse(stdout)
      expect(inspected.streams).toHaveLength(1)
      expect(inspected.streams[0]).toMatchObject({
        avg_frame_rate: '30/1',
        time_base: '1/3000',
        duration_ts: 36200,
      })
      expect(
        inspected.frames.map((x: { best_effort_timestamp: number }) => x.best_effort_timestamp),
      ).toEqual(Array.from({ length: 362 }, (_, i) => i * 100))
      const pixels = await decode(output)
      expect(pixels.equals(mapped)).toBe(true)
      expect(pixels.subarray(361 * stride).equals(frame(174))).toBe(true)
      expect(frame(174).equals(frame(0))).toBe(false)
      const before = await footageProject(camera.id)
      const movingOutput = await mkdtemp(join(footage, 'moving-output-'))
      const renderedClip = await renderSavedStillTimeline(
        payload,
        loadConfig(),
        actor,
        before.id,
        before.revision,
        movingOutput,
      )
      expect(renderedClip).toMatchObject({ frames: 18, width: 64, height: 64, fps: '30/1' })
      const originalPicture = await decode(join(footage, 'camera.mp4'))
      const renderedPicture = await decode(renderedClip.output)
      expect(renderedPicture.length).toBe(18 * stride)
      const luma = (bytes: Buffer, index: number) =>
        bytes.subarray(index * stride, index * stride + 64 * 64)
      const difference = (a: Buffer, b: Buffer) =>
        a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length
      for (let gap = 0; gap < 10; gap++)
        expect(luma(renderedPicture, gap).every((value) => value === 16)).toBe(true)
      expect(difference(luma(renderedPicture, 10), luma(originalPicture, 2))).toBeLessThan(3)
      expect(difference(luma(renderedPicture, 17), luma(originalPicture, 9))).toBeLessThan(3)
      expect(difference(luma(renderedPicture, 10), luma(originalPicture, 23))).toBeGreaterThan(3)
      expect(await reopenVideoProject(payload, actor, before.id)).toEqual(before)

      const vfrExport = await footageProject(variable.id)
      const vfrDir = await mkdtemp(join(footage, 'moving-vfr-denial-'))
      await expect(
        renderSavedStillTimeline(
          payload,
          loadConfig(),
          actor,
          vfrExport.id,
          vfrExport.revision,
          vfrDir,
        ),
      ).rejects.toMatchObject({ status: 409 })
      const operation = { sequenceId: 'main', clipId: 'camera-clip', deltaFrames: 5 }
      const slipAt = (
        id: string,
        revision: number,
        change: Record<string, unknown> = operation,
        options: { auth?: Record<string, string>; host?: string } = {},
      ) =>
        postMediaEdit(
          request(query + '&id=' + id, {
            ...options,
            body: { action: 'clip.slip', revision, operation: change },
          }),
        )
      expect(
        (await slipAt(before.id, before.revision, { ...operation, clipId: 'missing' })).status,
      ).toBe(409)
      expect(
        (await slipAt(before.id, before.revision, { ...operation, deltaFrames: -3 })).status,
      ).toBe(409)
      expect(
        (await slipAt(before.id, before.revision, { ...operation, deltaFrames: 15 })).status,
      ).toBe(409)
      expect(
        (
          await slipAt(before.id, before.revision, {
            ...operation,
            sourceEvidence: { frameCount: 900 },
          })
        ).status,
      ).toBe(400)
      expect(
        (await slipAt(before.id, before.revision, operation, { auth: signedOutsider })).status,
      ).toBe(404)
      expect(
        (await slipAt(before.id, before.revision, operation, { host: otherOrigin })).status,
      ).toBe(404)
      const splitAt = (
        id: string,
        revision: number,
        change: Record<string, unknown> = {
          sequenceId: 'main',
          clipId: 'camera-clip',
          atFrame: 13,
        },
        options: { auth?: Record<string, string>; host?: string } = {},
      ) =>
        postMediaEdit(
          request(query + '&id=' + id, {
            ...options,
            body: { action: 'clip.split', revision, operation: change },
          }),
        )
      const splitProject = await footageProject(camera.id)
      const cut = { sequenceId: 'main', clipId: 'camera-clip', atFrame: 13 }
      for (const atFrame of [10, 18, 13.5]) {
        expect((await splitAt(splitProject.id, 1, { ...cut, atFrame })).status).toBe(400)
      }
      expect(
        (await splitAt(splitProject.id, 1, { ...cut, sourceEvidence: { frameCount: 24 } })).status,
      ).toBe(400)
      expect((await splitAt(splitProject.id, 1, cut, { auth: signedOutsider })).status).toBe(404)
      expect(await reopenVideoProject(payload, actor, splitProject.id)).toEqual(splitProject)
      const splitVideo = await splitAt(splitProject.id, 1)
      expect(splitVideo.status, await splitVideo.clone().text()).toBe(200)
      const clipped = await splitVideo.json()
      expect(clipped.sequences[0].tracks[0].clips).toMatchObject([
        {
          id: 'camera-clip',
          timelineStartFrame: 10,
          durationFrames: 3,
          mediaRef: { sourceInFrame: 2, sourceOutFrame: 5 },
        },
        {
          timelineStartFrame: 13,
          durationFrames: 5,
          mediaRef: { sourceInFrame: 5, sourceOutFrame: 10 },
        },
      ])
      const splitReceipt = clipped.history.versions.at(-1).ops[0]
      expect(splitReceipt).toMatchObject({
        type: 'clip.split',
        baseRevision: 1,
        payload: {
          sourceEvidence: {
            frameCount: 24,
            rate: { num: 30, den: 1 },
            checksum: expect.stringMatching(/^sha256:/),
          },
        },
        inverse: {
          type: 'clip.join',
          payload: {
            leftClipId: 'camera-clip',
            rightClipId: clipped.sequences[0].tracks[0].clips[1].id,
          },
        },
      })
      const joined = applyVideoStillCut(
        clipped,
        'main',
        splitReceipt.inverse,
        splitReceipt.payload.sourceEvidence,
      )
      expect(joined.ok && joined.document.sequences).toEqual(splitProject.sequences)
      expect(await reopenVideoProject(payload, actor, splitProject.id)).toEqual(clipped)
      expect((await splitAt(splitProject.id, 1)).status).toBe(409)
      const locked = await footageProject(camera.id, { locked: true })
      expect((await slipAt(locked.id, locked.revision)).status).toBe(409)
      const overstated = await footageProject(camera.id, { durationFrames: 25 })
      expect((await slipAt(overstated.id, overstated.revision)).status).toBe(409)
      const vfr = await footageProject(variable.id)
      expect((await slipAt(vfr.id, vfr.revision)).status).toBe(409)
      expect((await splitAt(vfr.id, vfr.revision)).status).toBe(409)
      expect(await reopenVideoProject(payload, actor, vfr.id)).toEqual(vfr)
      expect(await reopenVideoProject(payload, actor, before.id)).toEqual(before)
      expect(await reopenVideoProject(payload, actor, overstated.id)).toEqual(overstated)
      const response = await slipAt(before.id, before.revision)
      expect(response.status, await response.clone().text()).toBe(200)
      const after = await response.json()
      expect(after).toMatchObject({
        revision: 2,
        sequences: [
          {
            tracks: [
              {
                clips: [
                  {
                    timelineStartFrame: 10,
                    durationFrames: 8,
                    mediaRef: { sourceInFrame: 7, sourceOutFrame: 15 },
                  },
                ],
              },
            ],
          },
        ],
      })
      expect(await reopenVideoProject(payload, actor, before.id)).toEqual(after)
      const receipt = after.history.versions[1].ops[0] as VideoSlipReceipt
      expect(receipt).toMatchObject({
        type: 'clip.slip',
        baseRevision: 1,
        payload: {
          sourceEvidence: {
            frameCount: 24,
            rate: { num: 30, den: 1 },
            checksum: expect.stringMatching(/^sha256:/),
          },
        },
        inverse: {
          type: 'clip.slip',
          payload: { sequenceId: 'main', clipId: 'camera-clip', deltaFrames: -5 },
        },
      })
      const retest = applyVideoClipSlip(before, 'main', receipt, receipt.payload.sourceEvidence)
      expect(retest).toMatchObject({ ok: true, document: { sequences: after.sequences } })
      if (!retest.ok) throw new Error(retest.reason)
      expect(
        applyVideoClipSlip(
          retest.document,
          'main',
          receipt.inverse,
          receipt.payload.sourceEvidence,
        ),
      ).toMatchObject({ ok: true, document: before })
      expect((await slipAt(before.id, before.revision)).status).toBe(409)
      const undo = await postMediaEdit(
        request(query + '&id=' + before.id, { body: { action: 'undo', revision: 2 } }),
      )
      expect(undo.status, await undo.clone().text()).toBe(200)
      expect(await undo.json()).toMatchObject({ revision: 3, sequences: before.sequences })
      const redo = await postMediaEdit(
        request(query + '&id=' + before.id, { body: { action: 'redo', revision: 3 } }),
      )
      expect(redo.status, await redo.clone().text()).toBe(200)
      expect(await redo.json()).toMatchObject({ revision: 4, sequences: after.sequences })
      const trimInput = { ...operation, edge: 'head', deltaFrames: 3, mode: 'trim' } as const
      const trimAt = (
        id: string,
        revision: number,
        selection: Record<string, unknown> = trimInput,
      ) =>
        postMediaEdit(
          request(query + '&id=' + id, {
            body: { action: 'clip.trim', revision, operation: selection },
          }),
        )
      expect((await trimAt(before.id, 4, { ...trimInput, mode: 'ripple' })).status).toBe(400)
      expect((await trimAt(before.id, 4, { ...trimInput, sourceEvidence: {} })).status).toBe(400)
      expect((await trimAt(before.id, 4, { ...trimInput, deltaFrames: 8 })).status).toBe(409)
      expect((await trimAt(locked.id, locked.revision)).status).toBe(409)
      expect((await trimAt(vfr.id, vfr.revision)).status).toBe(409)
      const beforeTrim = await reopenVideoProject(payload, actor, before.id)
      expect(beforeTrim.revision).toBe(4)
      const trimmed = await trimAt(before.id, 4)
      expect(trimmed.status, await trimmed.clone().text()).toBe(200)
      const afterTrim = await trimmed.json()
      const trimReceipt = afterTrim.history.versions.at(-1).ops[0] as VideoTrimReceipt
      expect(trimReceipt).toMatchObject({
        type: 'clip.trim',
        baseRevision: 4,
        payload: {
          ...trimInput,
          sourceEvidence: { frameCount: 24, checksum: receipt.payload.sourceEvidence.checksum },
        },
        inverse: { type: 'clip.trim', payload: { ...trimInput, deltaFrames: -3 } },
      })
      expect(afterTrim.sequences[0].tracks[0].clips[0]).toMatchObject({
        timelineStartFrame: 13,
        durationFrames: 5,
        mediaRef: { sourceInFrame: 10, sourceOutFrame: 15 },
      })
      const replay = applyVideoClipTrim(
        beforeTrim,
        'main',
        trimReceipt,
        trimReceipt.payload.sourceEvidence,
      )
      if (!replay.ok) throw new Error(replay.reason)
      expect(replay.document.sequences).toEqual(afterTrim.sequences)
      const reverse = applyVideoClipTrim(
        replay.document,
        'main',
        trimReceipt.inverse,
        trimReceipt.payload.sourceEvidence,
      )
      if (!reverse.ok) throw new Error(reverse.reason)
      expect(JSON.stringify(reverse.document)).toBe(JSON.stringify(beforeTrim))
      expect((await trimAt(before.id, 4)).status).toBe(409)
      const trimUndo = await postMediaEdit(
        request(query + '&id=' + before.id, { body: { action: 'undo', revision: 5 } }),
      )
      expect(trimUndo.status, await trimUndo.clone().text()).toBe(200)
      expect(await trimUndo.json()).toMatchObject({ revision: 6, sequences: beforeTrim.sequences })
      const trimRedo = await postMediaEdit(
        request(query + '&id=' + before.id, { body: { action: 'redo', revision: 6 } }),
      )
      expect(trimRedo.status, await trimRedo.clone().text()).toBe(200)
      expect(await trimRedo.json()).toMatchObject({ revision: 7, sequences: afterTrim.sequences })
      const unchanged = await reopenVideoProject(payload, actor, before.id)
      await payload.update({
        collection: 'media-assets',
        ...access,
        id: camera.id,
        data: { rightsExpiresAt: '2020-01-01T00:00:00.000Z' },
      })
      expect((await slipAt(before.id, 7)).status).toBe(404)
      expect((await trimAt(before.id, 7)).status).toBe(404)
      expect(await reopenVideoProject(payload, actor, before.id)).toEqual(unchanged)
    } finally {
      await rm(footage, { recursive: true, force: true })
    }
  } finally {
    await payload.updateGlobal({
      slug: 'site-settings',
      ...access,
      data: { canonicalOriginsBySite: oldOrigins },
    })
  }
}, 150_000)
