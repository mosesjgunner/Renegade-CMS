import { randomUUID } from 'node:crypto'
import { getPayload } from 'payload'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'

import config from '../../src/payload.config'
import {
  createEditProject,
  listEditProjects,
  ownEditProject,
} from '../../src/modules/creator-studio/media-edit-projects'
import { uploadPrivateStudioFile } from '../../src/modules/creator-studio/studio-upload'
import {
  createVideoProject,
  reopenVideoProject,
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
  const rate = { num: 30, den: 1 }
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
        width: 1280,
        height: 720,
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
    renderPresets: [{ id: 'wide', name: 'Wide', container: 'mp4', width: 1280, height: 720, rate }],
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
}, 60_000)
