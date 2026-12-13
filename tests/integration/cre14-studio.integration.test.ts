import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { getPayload } from 'payload'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import config from '../../src/payload.config'
import { creatorWorkspace } from '../../src/modules/creator-studio/workspace'
import { studioOverview } from '../../src/modules/creator-studio/studio-overview'
import { uploadPrivateStudioFile } from '../../src/modules/creator-studio/studio-upload'
import { portfolioFromTemplate } from '../../src/modules/creator-studio/studio-templates'
import { listPortfolios, savePortfolio } from '../../src/modules/creator-studio/portfolio-service'
import {
  exportPortfolio,
  importPortfolio,
} from '../../src/modules/creator-studio/portfolio-portability'
import {
  createEditProject,
  editProjectView,
  ownEditProject,
  saveEditProject,
} from '../../src/modules/creator-studio/media-edit-projects'
import {
  editStart,
  mediaEditQueue,
  newClip,
} from '../../src/modules/creator-studio/media-edit-recipe'
import {
  exportEditBundle,
  importEditBundle,
  portableAsset,
} from '../../src/modules/creator-studio/edit-portability'
import { loadConfig } from '../../src/modules/core/config'
import {
  canManageRoom,
  createRoom,
  loadRoomBinding,
  roomQuery,
} from '../../src/modules/community/rooms'
import { mediaStorage } from '../../src/modules/media/storage'
import { resolveFfprobeBinary } from '../../src/modules/media/ffmpeg'
import { runQueueOnce } from '../../src/modules/operations/job-runner'
import {
  GET as readEdit,
  POST as requestEdit,
} from '../../src/app/(frontend)/api/creator-studio/media-edits/route'
import { consumeMagicLink, issueMagicLink } from '../../src/modules/identity/member-identity'
import {
  GET as readCapture,
  POST as createCapture,
} from '../../src/app/(frontend)/api/creator/capture-sessions/route'

it('onboards member creators, restores matching project files, and enforces export rights', async () => {
  const payload = await getPayload({ config })
  const key = randomUUID()
  const access = { overrideAccess: true, depth: 0 } as const
  try {
    const site = await payload.create({
      collection: 'sites',
      ...access,
      data: {
        name: 'Studio proof',
        slug: 'studio-' + key,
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
    const member = async (name: string) => {
      const person = await payload.create({
        collection: 'members',
        ...access,
        data: { email: name + key + '@example.test', displayName: name, status: 'active' },
      })
      await payload.create({
        collection: 'profiles',
        ...access,
        data: {
          member: person.id,
          displayName: name,
          handle: name + '-' + key,
          visibility: 'public',
        },
      })
      await payload.create({
        collection: 'member-site-roles',
        ...access,
        data: {
          site: site.id,
          member: person.id,
          role: 'contributor',
          creatorCapabilities: [
            'media.upload',
            'media.edit-own',
            'portfolio.manage-own',
            'space.manage-own',
            'content.draft-own',
            ...(name === 'author' ? ['live.host'] : []),
          ],
        },
      })
      return { siteId: site.id, memberId: person.id }
    }
    const author = await member('author')
    const recipient = await member('recipient')
    const origin = `https://studio-${key}.example.test`
    const target = origin + '/api/creator/capture-sessions'
    const settings = await payload.findGlobal({ slug: 'site-settings', ...access })
    const canonicalOrigins = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
    await payload.updateGlobal({
      slug: 'site-settings',
      ...access,
      data: {
        canonicalOriginsBySite: { ...canonicalOrigins, [site.id]: origin },
      },
    })
    try {
      const issued = await issueMagicLink(payload as never, 'author' + key + '@example.test')
      const session = await consumeMagicLink(payload as never, issued.token!)
      expect(session?.sessionToken).toBeTruthy()
      const csrf = randomUUID()
      const headers = {
        host: new URL(origin).host,
        cookie: `renegade-member=${session!.sessionToken}; renegade-member-csrf=${csrf}`,
        'x-member-csrf': csrf,
      }
      const createRequest = (callerOrigin?: string) =>
        new Request(target, {
          method: 'POST',
          headers: { ...headers, ...(callerOrigin ? { origin: callerOrigin } : {}) },
          body: '{}',
        })
      expect((await createCapture(createRequest('https://foreign.example.test'))).status).toBe(403)
      expect((await createCapture(createRequest())).status).toBe(403)
      expect((await createCapture(createRequest(origin))).status).toBe(400)
      expect(
        (await readCapture(new Request(target, { headers: { host: headers.host } }))).status,
      ).toBe(401)
      expect(
        (await readCapture(new Request(target + '?id=' + randomUUID(), { headers }))).status,
      ).toBe(404)
      const query = roomQuery(payload)
      const {
        rows: [ban],
      } = await query<{ id: string }>(
        `WITH action AS (
          INSERT INTO moderation_actions(site_id,actor,target_type,target_id,action,scope,reason,details)
          VALUES ($1,'studio-fixture','member',$2::uuid::text,'ban_member','site_global','Boundary fixture','{}')
          RETURNING id
        )
        INSERT INTO member_sanctions(site_id,member_id,action_id,sanction_type,scope)
        SELECT $1,$2::uuid,id,'ban_member','site_global' FROM action RETURNING id`,
        [site.id, author.memberId],
      )
      try {
        expect((await readCapture(new Request(target, { headers }))).status).toBe(403)
      } finally {
        await query('UPDATE member_sanctions SET revoked_at=now() WHERE id=$1', [ban.id])
      }
      await payload.update({
        collection: 'members',
        id: author.memberId,
        ...access,
        data: { status: 'suspended' },
      })
      expect((await readCapture(new Request(target, { headers }))).status).toBe(401)
    } finally {
      await payload.update({
        collection: 'members',
        id: author.memberId,
        ...access,
        data: { status: 'active' },
      })
      await payload.updateGlobal({
        slug: 'site-settings',
        ...access,
        data: { canonicalOriginsBySite: canonicalOrigins },
      })
    }
    const live = {
      siteId: site.id,
      title: 'My live room',
      mode: 'theater',
      accessPolicy: 'members',
      creatorTheater: true,
    } as const
    await expect(
      createRoom(payload, { ...live, creatorMemberId: recipient.memberId }),
    ).rejects.toMatchObject({ status: 403 })
    const room = await createRoom(payload, { ...live, creatorMemberId: author.memberId })
    const query = roomQuery(payload)
    const binding = (await loadRoomBinding(query, room.id))!
    expect(await canManageRoom(query, binding, author.memberId)).toBe(true)
    expect(await canManageRoom(query, binding, recipient.memberId)).toBe(false)
    await payload.db.pool.query(
      "UPDATE member_site_roles SET creator_capabilities=creator_capabilities-'live.host' WHERE site_id=$1 AND member_id=$2",
      [site.id, author.memberId],
    )
    expect(await canManageRoom(query, binding, author.memberId)).toBe(false)
    const initial = await creatorWorkspace(payload, author.siteId, author.memberId)
    expect(initial.space).toBeNull()
    expect((await listPortfolios(payload, author)).entries).toHaveLength(0)
    expect((await creatorWorkspace(payload, author.siteId, author.memberId)).space).toBeNull()
    const portfolio = await savePortfolio(payload, author, {
      action: 'save',
      collection: 'creator-projects',
      draft: { ...portfolioFromTemplate('photographer'), title: 'First project' },
    })
    expect(portfolio.draft.layout).toBe('masonry')
    expect((await creatorWorkspace(payload, author.siteId, author.memberId)).space).toBeTruthy()
    const portfolioBackup = await exportPortfolio(payload, author, 'creator-projects', portfolio.id)
    const portfolioCopy = await importPortfolio(payload, author, portfolioBackup)
    expect(portfolioCopy.id).not.toBe(portfolio.id)
    expect(portfolioCopy.draft.sections).toEqual(portfolio.draft.sections)
    const original = await sharp({
      create: { width: 32, height: 32, channels: 3, background: '#334e72' },
    })
      .png()
      .toBuffer()
    const request = (bytes: Uint8Array, type: string, extra = '') =>
      new Request('http://localhost/upload?title=Test+photo&alt=Blue+square' + extra, {
        method: 'POST',
        headers: { 'content-type': type },
        body: new Uint8Array(bytes),
      })
    const uploaded = await uploadPrivateStudioFile(payload, author, request(original, 'image/png'))
    expect(await uploadPrivateStudioFile(payload, author, request(original, 'image/png'))).toEqual(
      uploaded,
    )
    expect((await studioOverview(payload, author)).quota?.uploads.used).toBe(1)
    expect((await studioOverview(payload, recipient)).media).toHaveLength(0)
    const file = await portableAsset(payload, author, uploaded.id)
    expect(file.asset.publicPolicy).toBe('private')
    await expect(portableAsset(payload, recipient, uploaded.id)).rejects.toMatchObject({
      status: 404,
    })
    const project = await createEditProject(payload, author, {
      ...editStart(),
      title: 'Image edit',
      clips: [newClip(uploaded.id, 3)],
      captions: [{ start: 0, end: 1, text: 'Blue square' }],
    })
    const reopen = async () => editProjectView(await ownEditProject(payload, author, project.id))
    const readPin = async () =>
      (
        await payload.find({
          collection: 'media-usages',
          ...access,
          where: { usageKey: { equals: `creator-edit:${project.id}:source:${uploaded.id}` } },
          limit: 2,
        })
      ).docs

    const results = await Promise.allSettled(
      ['Saved from tab A', 'Saved from tab B'].map((title) =>
        saveEditProject(payload, author, project.id, {
          revision: project.revision,
          action: 'save',
          recipe: { ...project.recipe, title },
        }),
      ),
    )
    const [committed] = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toMatchObject({ status: 409 })
    const saved = await reopen()
    expect(saved).toEqual(committed.value)
    expect(saved.revision).toBe(project.revision + 1)
    expect(await readPin()).toMatchObject([{ targetRevision: String(saved.revision) }])

    const commit = vi
      .spyOn(payload.db, 'commitTransaction')
      .mockRejectedValueOnce(new Error('fixture disk write failed'))
    try {
      await expect(
        saveEditProject(payload, author, project.id, {
          revision: saved.revision,
          action: 'save',
          recipe: { ...saved.recipe, title: 'Do not acknowledge this save' },
        }),
      ).rejects.toThrow('fixture disk write failed')
    } finally {
      commit.mockRestore()
    }
    expect(await reopen()).toEqual(saved)
    expect(await readPin()).toMatchObject([{ targetRevision: String(saved.revision) }])
    const undone = await saveEditProject(payload, author, project.id, {
      revision: saved.revision,
      action: 'undo',
    })
    expect(undone.recipe).toEqual(project.recipe)
    const redone = await saveEditProject(payload, author, project.id, {
      revision: undone.revision,
      action: 'redo',
    })
    expect(await reopen()).toEqual(redone)
    expect(redone.recipe).toEqual(saved.recipe)

    const killDuringSave = async (pauseAt: 'before' | 'after', title: string) => {
      const dir = await mkdtemp(path.join(tmpdir(), 'studio-save-'))
      const inputFile = path.join(dir, 'input.json')
      const marker = path.join(dir, 'marker')
      await writeFile(
        inputFile,
        JSON.stringify({
          actor: author,
          projectId: project.id,
          input: {
            revision: redone.revision,
            action: 'save',
            recipe: { ...redone.recipe, title },
          },
        }),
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
        ],
        { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] },
      )
      let stderr = ''
      child.stderr?.on('data', (bytes) => {
        stderr = (stderr + String(bytes)).slice(-4000)
      })
      const exited = new Promise<string | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (_code, signal) => resolve(signal))
      })
      try {
        for (let elapsed = 0; elapsed < 30_000; elapsed += 100) {
          if ((await readFile(marker, 'utf8').catch(() => '')) === 'save-paused\n') break
          if (child.exitCode !== null || child.signalCode !== null)
            throw new Error('Save child exited before the pause: ' + stderr)
          if (elapsed === 29_900) throw new Error('Save never reached the pause: ' + stderr)
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        expect(await reopen()).toMatchObject({
          revision: redone.revision + (pauseAt === 'after' ? 1 : 0),
        })
        expect(child.kill('SIGKILL')).toBe(true)
        expect(await exited).toBe('SIGKILL')
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await exited.catch(() => undefined)
        await rm(dir, { recursive: true, force: true })
      }
    }
    await killDuringSave('before', 'Never committed')
    expect(await reopen()).toEqual(redone)
    expect(await readPin()).toMatchObject([{ targetRevision: String(saved.revision) }])
    await killDuringSave('after', 'Committed before connection loss')
    expect(await reopen()).toMatchObject({
      revision: redone.revision + 1,
      recipe: { ...redone.recipe, title: 'Committed before connection loss' },
    })
    expect(await readPin()).toMatchObject([{ targetRevision: String(redone.revision + 1) }])
    await expect(
      saveEditProject(payload, author, project.id, {
        revision: redone.revision,
        action: 'save',
        recipe: { ...redone.recipe, title: 'Do not duplicate the lost response' },
      }),
    ).rejects.toMatchObject({ status: 409 })

    await payload.updateGlobal({
      slug: 'site-settings',
      ...access,
      data: { canonicalOriginsBySite: { ...canonicalOrigins, [site.id]: origin } },
    })
    try {
      // Exercise the same route and worker as Video Studio: reopen the saved
      // recipe, request a portrait export and read the verified stored asset.
      const editUrl = new URL('/api/creator-studio/media-edits', origin)
      const editorHeaders = async (name: string) => {
        const issued = await issueMagicLink(payload as never, name + key + '@example.test')
        const session = await consumeMagicLink(payload as never, issued.token!)
        expect(session?.sessionToken).toBeTruthy()
        const csrf = randomUUID()
        return {
          host: editUrl.host,
          origin,
          cookie: `renegade-member=${session!.sessionToken}; renegade-member-csrf=${csrf}`,
          'x-member-csrf': csrf,
        }
      }
      const ownerHeaders = await editorHeaders('author')
      const readerHeaders = await editorHeaders('recipient')
      editUrl.searchParams.set('id', project.id)
      const reopened = await readEdit(new Request(editUrl, { headers: ownerHeaders }))
      expect(reopened.status, await reopened.clone().text()).toBe(200)
      const stored = await reopened.json()
      expect(stored).toMatchObject({
        revision: redone.revision + 1,
        recipe: { title: 'Committed before connection loss' },
      })
      const submit = (revision: number) =>
        requestEdit(
          new Request(editUrl, {
            method: 'POST',
            headers: { ...ownerHeaders, 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'export', revision, profile: 'vertical' }),
          }),
        )
      expect((await submit(stored.revision - 1)).status).toBe(409)
      const requested = await submit(stored.revision)
      expect(requested.status, await requested.clone().text()).toBe(202)
      const queued = await requested.json()
      expect(queued).toMatchObject({
        profile: 'vertical',
        revision: stored.revision,
        state: 'queued',
      })
      const same = await submit(stored.revision)
      expect(same.status).toBe(202)
      expect(await same.json()).toEqual(queued)
      const job = await payload.findByID({
        collection: 'media-edit-exports',
        id: queued.id,
        ...access,
      })
      expect(job.jobId).toBeTruthy()
      await runQueueOnce(payload, {
        queue: mediaEditQueue,
        limit: 1,
        schedules: false,
        where: { id: { equals: job.jobId } },
      })
      editUrl.searchParams.set('exports', '')
      const exportsResponse = await readEdit(new Request(editUrl, { headers: ownerHeaders }))
      expect(exportsResponse.status).toBe(200)
      const exports = await exportsResponse.json()
      expect(exports).toMatchObject([
        { id: queued.id, state: 'ready', profile: 'vertical', revision: stored.revision },
      ])
      const [rendered] = exports
      const assetUrl = new URL('/api/creator-studio/media-edits', origin)
      assetUrl.searchParams.set('asset', rendered.video)
      expect((await readEdit(new Request(assetUrl, { headers: readerHeaders }))).status).toBe(404)
      const response = await readEdit(new Request(assetUrl, { headers: ownerHeaders }))
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('video/mp4')
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      const portraitBytes = Buffer.from(await response.arrayBuffer())
      expect(rendered.report.videoChecksum).toBe(
        'sha256:' + createHash('sha256').update(portraitBytes).digest('hex'),
      )
      const directory = await mkdtemp(path.join(tmpdir(), 'studio-vertical-'))
      try {
        const filename = path.join(directory, 'vertical.mp4')
        await writeFile(filename, portraitBytes)
        const inspected = await promisify(execFile)(resolveFfprobeBinary(), [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_name,width,height:format=duration',
          '-of',
          'json',
          filename,
        ])
        const proof = JSON.parse(inspected.stdout)
        expect(proof.streams).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ codec_name: 'h264', width: 720, height: 1280 }),
            expect.objectContaining({ codec_name: 'aac' }),
            expect.objectContaining({ codec_name: 'mov_text' }),
          ]),
        )
        expect(Number(proof.format.duration)).toBeCloseTo(3, 1)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    } finally {
      await payload.updateGlobal({
        slug: 'site-settings',
        ...access,
        data: { canonicalOriginsBySite: canonicalOrigins },
      })
    }

    const exportData = await exportEditBundle(payload, author, project.id)
    expect(exportData.captions.vtt).toContain('Blue square')
    await expect(importEditBundle(payload, recipient, exportData)).rejects.toMatchObject({
      status: 409,
    })
    const bytes = await mediaStorage(loadConfig()).get(file.key)
    expect(bytes).toBeDefined()
    await expect(
      uploadPrivateStudioFile(
        payload,
        recipient,
        request(bytes!, 'image/webp', '&checksum=' + exportData.media[0].checksum),
      ),
    ).rejects.toMatchObject({ status: 409 })
    const restoredMedia = await uploadPrivateStudioFile(
      payload,
      recipient,
      request(bytes!, 'image/webp', '&rights=confirmed&checksum=' + exportData.media[0].checksum),
    )
    const restored = await importEditBundle(payload, recipient, exportData)
    expect(restored.recipe.clips[0].asset).toBe(restoredMedia.id)
    expect(restored.recipe.captions).toEqual(project.recipe.captions)
    await payload.update({
      collection: 'media-assets',
      id: uploaded.id,
      ...access,
      data: { originalExportAllowed: false },
    })
    await expect(exportEditBundle(payload, author, project.id)).rejects.toMatchObject({
      status: 403,
    })
  } finally {
    await payload.db.destroy?.()
  }
})
