import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { chromium, expect } from '@playwright/test'
import { getPayload } from 'payload'
import sharp from 'sharp'
import config from '../../src/payload.config'
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../../src/modules/media/ffmpeg'
import { uploadPrivateStudioFile } from '../../src/modules/creator-studio/studio-upload'
import { runQueueOnce } from '../../src/modules/operations/job-runner'
import { createEditProject } from '../../src/modules/creator-studio/media-edit-projects'
import {
  editStart,
  mediaEditQueue,
  newClip,
} from '../../src/modules/creator-studio/media-edit-recipe'
import { consumeMagicLink, issueMagicLink } from '../../src/modules/identity/member-identity'

const origin = new URL(process.env.APP_URL ?? '')
const database = new URL(process.env.DATABASE_URL ?? '')
if (
  origin.protocol !== 'http:' ||
  origin.hostname !== '127.0.0.1' ||
  database.hostname !== '127.0.0.1' ||
  !database.pathname.endsWith('_release_acceptance')
)
  throw new Error('Browser smoke expects the isolated Video Studio database.')
const access = { depth: 0, overrideAccess: true } as const
const payload = await getPayload({ config })
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  const handle = 'video-checkpoint-browser-' + randomUUID().slice(0, 8)
  const site = await payload.create({
    collection: 'sites',
    ...access,
    data: {
      name: 'Timeline Browser',
      slug: handle,
      lifecycle: 'active',
      visibility: 'public',
      communityRegistrationPolicy: 'invite',
      commentReactionCodes: ['thumbs_up'],
      creatorPolicy: {
        enabled: true,
        selfServiceSpaces: true,
        // This isolated creator exports ten revisions across the full fixture.
        quotas: { bytes: 10_000_000, uploadCount: 9, exportJobs: 12, processingMinutes: 1 },
      },
    },
  })
  await payload.updateGlobal({
    slug: 'site-settings',
    ...access,
    data: {
      siteName: 'Video Browser',
      canonicalOrigin: origin.origin,
      canonicalOriginsBySite: { [site.id]: origin.origin },
      launchState: 'live',
    },
  })
  const email = handle + '@example.test'
  const member = await payload.create({
    collection: 'members',
    ...access,
    data: { email, displayName: handle, status: 'active' },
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
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#335588' } })
    .png()
    .toBuffer()
  const assets: string[] = []
  for (const title of ['Blue still', 'Second still']) {
    const uploaded = await uploadPrivateStudioFile(
      payload,
      { siteId: site.id, memberId: member.id },
      new Request(origin.origin + '/upload?' + new URLSearchParams({ title, alt: title }), {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: new Uint8Array(png),
      }),
    )
    assets.push(uploaded.id)
  }
  // Canonical test WAV. The ordinary ingest path remuxes it before the
  // timeline proof reads the owned original.
  function testWav(rate: number) {
    const size = 8 * (rate / 30) * 2
    const wav = Buffer.alloc(44 + size)
    wav.write('RIFF', 0)
    wav.writeUInt32LE(size + 36, 4)
    wav.write('WAVEfmt ', 8)
    wav.writeUInt32LE(16, 16)
    wav.writeUInt16LE(1, 20)
    wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(rate, 24)
    wav.writeUInt32LE(rate * 2, 28)
    wav.writeUInt16LE(2, 32)
    wav.writeUInt16LE(16, 34)
    wav.write('data', 36)
    wav.writeUInt32LE(size, 40)
    for (let i = 0; i < size / 2; i++)
      wav.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * 2400 * i) / rate)), 44 + i * 2)
    return wav
  }
  const otherAudioOwner = await payload.create({
    collection: 'members',
    ...access,
    data: { email: 'other-' + email, displayName: 'Other soundtrack owner', status: 'active' },
  })
  await payload.create({
    collection: 'member-site-roles',
    ...access,
    data: {
      site: site.id,
      member: otherAudioOwner.id,
      role: 'contributor',
      creatorCapabilities: ['media.edit-own', 'media.upload'],
    },
  })
  const soundtrackAssets = []
  for (const [title, rate, ownerId] of [
    ['Independent test soundtrack', 48_000, member.id],
    ['Unsupported soundtrack rate', 44_100, member.id],
    ['Other owner soundtrack', 48_000, otherAudioOwner.id],
  ] as const) {
    const uploaded = await uploadPrivateStudioFile(
      payload,
      { siteId: site.id, memberId: ownerId },
      new Request(origin.origin + '/upload?' + new URLSearchParams({ title, alt: title }), {
        method: 'POST',
        headers: { 'content-type': 'audio/wav' },
        body: new Uint8Array(testWav(rate)),
      }),
    )
    soundtrackAssets.push(uploaded.id)
  }
  const videoDir = await mkdtemp(join(tmpdir(), 'video-browser-source-'))
  try {
    const filename = join(videoDir, 'camera.mp4')
    await promisify(execFile)(resolveFfmpegBinary(), [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=64x64:r=30',
      '-frames:v',
      '24',
      '-an',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      filename,
    ])
    const content = await readFile(filename)
    await uploadPrivateStudioFile(
      payload,
      { siteId: site.id, memberId: member.id },
      new Request(origin.origin + '/upload?title=Private+camera&alt=Private+camera', {
        method: 'POST',
        headers: { 'content-type': 'video/mp4' },
        body: new Uint8Array(content),
      }),
    )
    for (const [title, audioTracks, color, tone] of [
      ['Private camera with sound', 1, 'red', 1000],
      ['Second camera with sound', 1, 'lime', 1700],
      ['Unsupported multiple audio tracks', 2, 'blue', 1000],
    ] as const) {
      const withSound = join(videoDir, `camera-${tone}-${audioTracks}-audio.mp4`)
      await promisify(execFile)(resolveFfmpegBinary(), [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `color=c=${color}:s=64x64:r=30:d=0.8`,
        '-f',
        'lavfi',
        '-i',
        `aevalsrc=if(lt(t\\,1/6)\\,0\\,0.16*sin(2*PI*${tone}*t)):s=48000:d=0.8`,
        ...(audioTracks === 1
          ? [
              '-vf',
              `drawbox=x=0:y=0:w=iw:h=ih:c=blue:t=fill:enable='lt(n,5)+gte(n,${tone === 1000 ? 13 : 11})'`,
            ]
          : []),
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        ...(audioTracks === 2 ? ['-map', '1:a:0'] : []),
        '-c:v',
        'libx264',
        '-threads:v',
        '1',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        withSound,
      ])
      const bytes = await readFile(withSound)
      const params = new URLSearchParams({ title, alt: title })
      if (audioTracks === 2) {
        // Ordinary upload intentionally remuxes to its first audio track.
        // The checksum-verified restore path retains the exact original.
        params.set('checksum', 'sha256:' + createHash('sha256').update(bytes).digest('hex'))
        params.set('rights', 'confirmed')
      }
      await uploadPrivateStudioFile(
        payload,
        { siteId: site.id, memberId: member.id },
        new Request(origin.origin + '/upload?' + params, {
          method: 'POST',
          headers: { 'content-type': 'video/mp4' },
          body: new Uint8Array(bytes),
        }),
      )
    }
  } finally {
    await rm(videoDir, { recursive: true, force: true })
  }
  const recipe = await createEditProject(
    payload,
    { siteId: site.id, memberId: member.id },
    {
      ...editStart(),
      title: 'Original still recipe',
      clips: assets.map((id) => newClip(id, 0.2)),
      captions: [
        { start: 0.033, end: 0.167, text: 'Café intro' },
        { start: 0.233, end: 0.367, text: 'Second cue' },
      ],
      chapters: [
        { at: 0, title: 'Intro' },
        { at: 0.2, title: 'Next still' },
      ],
    },
  )
  const issued = await issueMagicLink(payload as never, email)
  const session = await consumeMagicLink(payload as never, issued.token!)
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  })
  const context = await browser.newContext()
  await context.addCookies([
    { name: 'renegade-member', value: session!.sessionToken, url: origin.origin, httpOnly: true },
    { name: 'renegade-member-csrf', value: randomUUID(), url: origin.origin },
  ])
  await context.route(/^https?:/, (route) =>
    new URL(route.request().url()).origin === origin.origin ? route.continue() : route.abort(),
  )
  const editorURL = origin.origin + '/studio/media-edit'
  const first = await context.newPage()
  await first.goto(editorURL, { timeout: 120_000 })
  await expect(first.getByRole('heading', { name: 'Media editor', exact: true })).toBeVisible()
  await first.getByRole('button', { name: 'Reject non-essential' }).click()
  await first.getByRole('link', { name: 'Try the timeline preview' }).click()
  await expect(first.getByRole('heading', { name: 'Video Studio timeline preview' })).toBeVisible()
  await first.getByLabel('Project title').fill('Browser private timeline')
  await first.getByLabel('Sequence name').fill('Opening sequence')
  await first.getByRole('button', { name: 'Create timeline' }).click()
  await expect(first.getByText('Saved revision 1.', { exact: true })).toBeVisible({
    timeout: 30_000,
  })
  const saved = new URL(first.url())
  expect(saved.searchParams.get('project')).toBeTruthy()

  for (const label of ['Blue still', 'Second still']) {
    await first.getByLabel('Your images').selectOption({ label }, { timeout: 30_000 })
    await first.getByRole('button', { name: 'Add image to timeline' }).click()
  }
  const blue = first
    .getByRole('region', { name: 'Timeline clips' })
    .getByRole('listitem')
    .filter({ hasText: 'Blue still' })
  await expect(blue).toContainText('Frame 0')
  await blue.getByLabel('Start frame').fill('15')
  await blue.getByRole('button', { name: 'Move clip' }).click()
  await expect(first.getByText('That position is not available', { exact: false })).toBeVisible()
  await expect(blue).toContainText('Frame 0')
  await blue.getByLabel('Start frame').fill('75')
  await blue.getByRole('button', { name: 'Move clip' }).click()
  await expect(blue).toContainText('Frame 75')
  await first.getByRole('button', { name: 'Save timeline' }).click()
  await expect(first.getByText('Saved revision 2.', { exact: true })).toBeVisible()
  await first.getByRole('button', { name: 'Undo last save' }).click()
  await expect(first.getByText('Saved revision 3.', { exact: true })).toBeVisible()
  await expect(blue).toHaveCount(0)
  await first.getByRole('button', { name: 'Redo last save' }).click()
  await expect(first.getByText('Saved revision 4.', { exact: true })).toBeVisible()
  await expect(blue).toContainText('Frame 75')
  const secondStill = first
    .getByRole('region', { name: 'Timeline clips' })
    .getByRole('listitem')
    .filter({ hasText: 'Second still' })
  await secondStill.getByLabel('Start frame').fill('35')
  await secondStill.getByLabel('Start frame').press('Enter')
  await expect(secondStill).toContainText('Frame 35')
  const projectAPI =
    origin.origin +
    '/api/creator-studio/media-edits?format=video-project-v2&id=' +
    saved.searchParams.get('project')
  const notSaved = await first.request.get(projectAPI)
  expect(await notSaved.json()).toMatchObject({ revision: 4 })
  const write = first.waitForResponse(
    (response) => response.url() === projectAPI && response.request().method() === 'POST',
  )
  await first.getByRole('button', { name: 'Save timeline' }).press('Enter')
  const savedMove = await write
  expect(savedMove.request().postDataJSON()).toMatchObject({ action: 'clip.move', revision: 4 })
  expect(await savedMove.json()).toMatchObject({
    history: {
      versions: expect.arrayContaining([
        expect.objectContaining({
          revision: 5,
          ops: [expect.objectContaining({ type: 'clip.move', baseRevision: 4 })],
        }),
      ]),
    },
  })
  await expect(first.getByText('Saved revision 5.', { exact: true })).toBeVisible()
  const second = await context.newPage()
  await second.goto(saved.href)
  await expect(second.getByLabel('Project title')).toHaveValue('Browser private timeline')
  await expect(second.getByLabel('Sequence name')).toHaveValue('Opening sequence')
  await expect(second.getByText('Blue still · Frame 75 · 30 frames')).toBeVisible({
    timeout: 30_000,
  })
  await first.getByLabel('Sequence name').fill('Saved from first tab')
  await secondStill.getByLabel('Start frame').fill('37')
  await secondStill.getByLabel('Start frame').press('Enter')
  const mixedWrite = first.waitForResponse(
    (response) => response.url() === projectAPI && response.request().method() === 'POST',
  )
  await first.getByRole('button', { name: 'Save timeline' }).click()
  expect((await mixedWrite).request().postDataJSON()).toMatchObject({ action: 'save', revision: 5 })
  await expect(first.getByText('Saved revision 6.', { exact: true })).toBeVisible()
  await second.getByLabel('Sequence name').fill('Unsaved second tab')
  await second.getByRole('button', { name: 'Save timeline' }).click()
  await expect(second.getByRole('main').getByRole('alert')).toContainText(
    'Your edits are still here',
  )
  await expect(second.getByLabel('Sequence name')).toHaveValue('Unsaved second tab')

  const reopened = await context.newPage()
  await reopened.goto(saved.href)
  await expect(reopened.getByLabel('Sequence name')).toHaveValue('Saved from first tab')
  await expect(reopened.getByText('Second still · Frame 37 · 30 frames')).toBeVisible()
  const blueBeforeSplit = reopened
    .getByRole('listitem')
    .filter({ hasText: 'Blue still · Frame 75 · 30 frames' })
  await blueBeforeSplit.getByLabel('Split frame').fill('86')
  await blueBeforeSplit.getByLabel('Split frame').press('Enter')
  await expect(reopened.getByText('Blue still · Frame 75 · 11 frames')).toBeVisible()
  await expect(reopened.getByText('Blue still · Frame 86 · 19 frames')).toBeVisible()
  expect(await (await reopened.request.get(projectAPI)).json()).toMatchObject({ revision: 6 })
  const pendingSplit = reopened.waitForResponse(
    (response) => response.url() === projectAPI && response.request().method() === 'POST',
  )
  await reopened.getByRole('button', { name: 'Save timeline' }).press('Enter')
  const savedSplit = await pendingSplit
  expect(savedSplit.status(), await savedSplit.text()).toBe(200)
  expect(savedSplit.request().postDataJSON()).toMatchObject({
    action: 'clip.split',
    revision: 6,
    operation: { atFrame: 86 },
  })
  const splitDoc = await savedSplit.json()
  const cut = splitDoc.history.versions.at(-1).ops[0]
  expect(cut).toMatchObject({
    type: 'clip.split',
    baseRevision: 6,
    payload: { atFrame: 86 },
    inverse: {
      type: 'clip.join',
      payload: { leftClipId: cut.payload.clipId, rightClipId: cut.payload.rightClipId },
    },
  })
  expect(splitDoc.sequences[0].tracks[0].clips.slice(-2)).toMatchObject([
    { durationFrames: 11, mediaRef: { sourceInFrame: 0, sourceOutFrame: 11 } },
    {
      id: cut.payload.rightClipId,
      durationFrames: 19,
      mediaRef: { sourceInFrame: 11, sourceOutFrame: 30 },
    },
  ])
  await expect(reopened.getByText('Saved revision 7.', { exact: true })).toBeVisible()
  await reopened.getByRole('button', { name: 'Undo last save' }).press('Enter')
  await expect(reopened.getByText('Saved revision 8.', { exact: true })).toBeVisible()
  await expect(blueBeforeSplit).toBeVisible()
  await reopened.getByRole('button', { name: 'Redo last save' }).press('Enter')
  await expect(reopened.getByText('Saved revision 9.', { exact: true })).toBeVisible()
  await reopened.reload()
  await expect(reopened.getByText('Blue still · Frame 86 · 19 frames')).toBeVisible()
  const exports = reopened.getByRole('region', { name: 'Private still exports' })
  const exportButton = exports.getByRole('button', { name: 'Export saved still MP4' })
  await reopened.getByLabel('Sequence name').fill('Temporary unsaved title')
  await expect(exportButton).toBeDisabled()
  await reopened.getByLabel('Sequence name').fill('Saved from first tab')
  const queueResponse = reopened.waitForResponse(
    (response) => response.url() === projectAPI && response.request().method() === 'POST',
  )
  await exportButton.press('Enter')
  const queued = await queueResponse
  expect(queued.status()).toBe(202)
  const queuedExport = await queued.json()
  await expect(exports.getByText('Revision 9: Queued')).toBeVisible()
  await expect(exports.getByRole('link', { name: /Download/ })).toHaveCount(0)
  const exportRow = await payload.findByID({
    collection: 'media-edit-exports',
    id: queuedExport.id,
    ...access,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    limit: 1,
    schedules: false,
    where: { id: { equals: exportRow.jobId } },
  })
  await exports.getByRole('button', { name: 'Refresh exports' }).click()
  const downloadLink = exports.getByRole('link', { name: 'Download revision 9 MP4' })
  await expect(downloadLink).toBeVisible({ timeout: 20_000 })
  const downloaded = reopened.waitForEvent('download')
  await downloadLink.click()
  const download = await downloaded
  expect(download.suggestedFilename()).toMatch(/\.mp4$/)
  const downloadedBytes = await readFile(await download.path())
  expect(downloadedBytes.subarray(4, 8).toString()).toBe('ftyp')
  const { stdout: rendered } = await promisify(execFile)(resolveFfprobeBinary(), [
    '-v',
    'error',
    '-count_frames',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=nb_read_frames,avg_frame_rate',
    '-of',
    'json',
    (await download.path())!,
  ])
  expect(JSON.parse(rendered).streams[0]).toMatchObject({
    nb_read_frames: '105',
    avg_frame_rate: '30/1',
  })
  await reopened.getByLabel('Your MP4 videos').selectOption({ label: 'Private camera' })
  const addVideo = reopened.getByRole('button', { name: 'Check and add video' })
  await reopened.getByLabel('Sequence name').fill('Keep this draft')
  await expect(addVideo).toBeDisabled()
  await reopened.getByLabel('Sequence name').fill('Saved from first tab')
  await addVideo.press('Enter')
  await expect(reopened.getByText('Saved revision 10.', { exact: true })).toBeVisible()
  const camera = reopened.getByText('Private camera · Frame 105 · 24 frames')
  await expect(camera).toBeVisible()
  await expect(
    reopened.getByText('Timelines with video can export at most two clips on one picture track.'),
  ).toBeVisible()
  await expect(reopened.getByRole('button', { name: 'Export saved still MP4' })).toHaveCount(0)
  await reopened.getByRole('button', { name: 'Undo last save' }).press('Enter')
  await expect(reopened.getByText('Saved revision 11.', { exact: true })).toBeVisible()
  await expect(camera).toHaveCount(0)
  await expect(reopened.getByRole('button', { name: 'Export saved still MP4' })).toBeVisible()
  await reopened.getByRole('button', { name: 'Redo last save' }).press('Enter')
  await expect(reopened.getByText('Saved revision 12.', { exact: true })).toBeVisible()
  await reopened.reload()
  await expect(camera).toBeVisible()
  const cameraClip = reopened
    .getByRole('listitem')
    .filter({ hasText: 'Private camera · Frame 105 · 24 frames' })
  await cameraClip.getByLabel('Split frame').fill('114')
  await reopened.getByLabel('Sequence name').fill('Unsaved footage title')
  await expect(
    cameraClip.getByRole('button', { name: 'Check, split and save video' }),
  ).toBeDisabled()
  await reopened.getByLabel('Sequence name').fill('Saved from first tab')
  await cameraClip.getByRole('button', { name: 'Check, split and save video' }).press('Enter')
  await expect(reopened.getByText('Saved revision 13.', { exact: true })).toBeVisible()
  const leftVideo = reopened.getByText('Private camera · Frame 105 · 9 frames')
  const rightVideo = reopened.getByText('Private camera · Frame 114 · 15 frames')
  await expect(leftVideo).toBeVisible()
  await expect(rightVideo).toBeVisible()
  await reopened.getByRole('button', { name: 'Undo last save' }).press('Enter')
  await expect(reopened.getByText('Saved revision 14.', { exact: true })).toBeVisible()
  await expect(camera).toBeVisible()
  await reopened.getByRole('button', { name: 'Redo last save' }).press('Enter')
  await expect(reopened.getByText('Saved revision 15.', { exact: true })).toBeVisible()
  await reopened.reload()
  await expect(rightVideo).toBeVisible()
  const trim = async (clipText: string, edge: 'head' | 'tail', frames: number) => {
    const clip = reopened.getByRole('listitem').filter({ hasText: clipText })
    const form = clip.getByRole('form', { name: 'Trim video' })
    await form.getByLabel('Trim from').selectOption(edge)
    await form.getByLabel('Frames to remove').fill(String(frames))
    const requested = reopened.waitForResponse(
      (response) => response.url() === projectAPI && response.request().method() === 'POST',
    )
    await form.getByLabel('Frames to remove').press('Enter')
    const result = await requested
    expect(result.status(), await result.text()).toBe(200)
    expect(result.request().postDataJSON()).toMatchObject({
      action: 'clip.trim',
      operation: { edge, deltaFrames: edge === 'head' ? frames : -frames, mode: 'trim' },
    })
    return result.json()
  }
  await reopened.getByLabel('Sequence name').fill('Dirty trim draft')
  await expect(
    reopened.getByRole('button', { name: 'Check, trim and save video' }).first(),
  ).toBeDisabled()
  await expect(reopened.getByLabel('Sequence name')).toHaveValue('Dirty trim draft')
  await reopened.getByLabel('Sequence name').fill('Saved from first tab')
  const headTrim = await trim('Private camera · Frame 114 · 15 frames', 'head', 3)
  expect(headTrim.revision).toBe(16)
  expect(headTrim.sequences[0].tracks[0].clips.slice(-2)).toMatchObject([
    {
      timelineStartFrame: 105,
      durationFrames: 9,
      mediaRef: { sourceInFrame: 0, sourceOutFrame: 9 },
    },
    {
      timelineStartFrame: 117,
      durationFrames: 12,
      mediaRef: { sourceInFrame: 12, sourceOutFrame: 24 },
    },
  ])
  const tailTrim = await trim('Private camera · Frame 105 · 9 frames', 'tail', 2)
  expect(tailTrim.revision).toBe(17)
  expect(tailTrim.sequences[0].tracks[0].clips.slice(-2)).toMatchObject([
    {
      timelineStartFrame: 105,
      durationFrames: 7,
      mediaRef: { sourceInFrame: 0, sourceOutFrame: 7 },
    },
    {
      timelineStartFrame: 117,
      durationFrames: 12,
      mediaRef: { sourceInFrame: 12, sourceOutFrame: 24 },
    },
  ])
  expect(tailTrim.history.versions.at(-1).ops[0]).toMatchObject({
    type: 'clip.trim',
    payload: { sourceEvidence: { frameCount: 24 } },
    inverse: { type: 'clip.trim', payload: { edge: 'tail', deltaFrames: 2, mode: 'trim' } },
  })
  await reopened.getByRole('button', { name: 'Undo last save' }).press('Enter')
  await expect(reopened.getByText('Saved revision 18.', { exact: true })).toBeVisible()
  await expect(leftVideo).toBeVisible()
  await reopened.getByRole('button', { name: 'Redo last save' }).press('Enter')
  await expect(reopened.getByText('Saved revision 19.', { exact: true })).toBeVisible()
  await reopened.reload()
  await expect(reopened.getByText('Private camera · Frame 105 · 7 frames')).toBeVisible()
  await expect(reopened.getByText('Private camera · Frame 117 · 12 frames')).toBeVisible()
  const slipClip = reopened
    .getByRole('listitem')
    .filter({ hasText: 'Private camera · Frame 105 · 7 frames' })
  const slipForm = slipClip.getByRole('form', { name: 'Shift video source' })
  const sourceRange = (start: number, end: number) =>
    slipForm.getByText(`Source frames ${start} through ${end}.`, { exact: false })
  const shift = slipForm.getByRole('button', { name: 'Check, shift and save video' })
  const shiftFrames = slipForm.getByLabel('Frames to shift')
  await expect(sourceRange(0, 6)).toBeVisible()
  await reopened.getByLabel('Sequence name').fill('Keep this unrelated draft')
  await expect(shift).toBeDisabled()
  await expect(shiftFrames).toBeDisabled()
  await expect(reopened.getByLabel('Sequence name')).toHaveValue('Keep this unrelated draft')
  await reopened.getByLabel('Sequence name').fill('Saved from first tab')
  const submitSlip = async (direction: 'earlier' | 'later', amount: number) => {
    await slipForm.getByLabel('Shift direction').selectOption(direction)
    await shiftFrames.fill(String(amount))
    const requested = reopened.waitForResponse(
      (response) => response.url() === projectAPI && response.request().method() === 'POST',
    )
    await shiftFrames.press('Enter')
    return requested
  }
  const rejectedSlip = await submitSlip('earlier', 1)
  expect(rejectedSlip.status()).toBe(409)
  await expect(
    reopened.getByRole('alert').filter({ hasText: 'This edit would go past the source' }),
  ).toBeVisible()
  await expect(sourceRange(0, 6)).toBeVisible()
  const savedSlip = await submitSlip('later', 3)
  expect(savedSlip.status(), await savedSlip.text()).toBe(200)
  expect(savedSlip.request().postDataJSON()).toMatchObject({
    action: 'clip.slip',
    revision: 19,
    operation: { deltaFrames: 3 },
  })
  const slipped = await savedSlip.json()
  expect(slipped.revision).toBe(20)
  const originalClips = tailTrim.sequences[0].tracks[0].clips
  const left = originalClips.at(-2)
  expect(slipped.sequences[0].tracks[0].clips).toEqual([
    ...originalClips.slice(0, -2),
    { ...left, mediaRef: { ...left.mediaRef, sourceInFrame: 3, sourceOutFrame: 10 } },
    originalClips.at(-1),
  ])
  expect(slipped.history.versions.at(-1).ops[0]).toMatchObject({
    type: 'clip.slip',
    payload: { deltaFrames: 3, sourceEvidence: { frameCount: 24 } },
    inverse: { type: 'clip.slip', payload: { deltaFrames: -3 } },
  })
  await expect(sourceRange(3, 9)).toBeVisible()
  await reopened.getByRole('button', { name: 'Undo last save' }).press('Enter')
  await expect(reopened.getByText('Saved revision 21.', { exact: true })).toBeVisible()
  await expect(sourceRange(0, 6)).toBeVisible()
  await reopened.getByRole('button', { name: 'Redo last save' }).press('Enter')
  await expect(reopened.getByText('Saved revision 22.', { exact: true })).toBeVisible()
  await expect(sourceRange(3, 9)).toBeVisible()
  await reopened.reload()
  await expect(sourceRange(3, 9)).toBeVisible()
  const movingPage = await context.newPage()
  await movingPage.goto(editorURL + '?format=video-project-v2')
  await movingPage.getByLabel('Project title').fill('Private moving export')
  await movingPage.getByRole('button', { name: 'Create timeline' }).click()
  await expect(movingPage.getByText('Saved revision 1.', { exact: true })).toBeVisible()
  await movingPage.getByLabel('Your MP4 videos').selectOption({ label: 'Private camera' })
  await movingPage.getByRole('button', { name: 'Check and add video' }).click()
  await expect(movingPage.getByText('Private camera · Frame 0 · 24 frames')).toBeVisible()
  const trimMoving = movingPage.getByRole('form', { name: 'Trim video' })
  await trimMoving.getByLabel('Trim from').selectOption('tail')
  await trimMoving.getByLabel('Frames to remove').fill('5')
  await trimMoving.getByRole('button', { name: 'Check, trim and save video' }).click()
  await expect(movingPage.getByText('Saved revision 3.', { exact: true })).toBeVisible()
  await movingPage.reload()
  await expect(movingPage.getByText('Private camera · Frame 0 · 19 frames')).toBeVisible()

  const movingClip = movingPage
    .getByRole('listitem')
    .filter({ hasText: 'Private camera · Frame 0' })
  await movingClip.getByRole('button', { name: 'Preview clip' }).click()
  const preview = movingClip.getByRole('region', { name: 'Source clip preview' })
  const picture = preview.getByLabel('Trimmed source video')
  const frame = preview.getByRole('slider', { name: 'Clip frame' })
  await expect(frame).toBeEnabled()
  await expect(frame).toHaveAttribute('max', '18')
  await frame.press('End')
  await expect(frame).toHaveValue('18')
  await expect
    .poll(() => picture.evaluate((node) => (node as HTMLVideoElement).currentTime))
    .toBeGreaterThan(0.59)
  await frame.press('Home')
  await expect(frame).toHaveValue('0')
  await preview.getByRole('button', { name: 'Play clip' }).click()
  await expect
    .poll(() => picture.evaluate((node) => (node as HTMLVideoElement).currentTime))
    .toBeGreaterThan(0.35)
  await expect(preview.getByRole('button', { name: 'Play clip' })).toBeVisible()
  const stoppedAt = await picture.evaluate((node) => (node as HTMLVideoElement).currentTime)
  expect(stoppedAt).toBeLessThanOrEqual(19 / 30 + 0.001)
  expect(stoppedAt).toBeGreaterThanOrEqual(18 / 30)
  const previewSource = (await picture.getAttribute('src'))!
  await movingClip.getByRole('button', { name: 'Close clip preview' }).click()
  await expect(picture).toHaveCount(0)

  const movingExports = movingPage.getByRole('region', { name: 'Private video export' })
  const movingQueued = movingPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  await movingExports.getByRole('button', { name: 'Export saved video MP4' }).click()
  const queuedMovingResponse = await movingQueued
  expect(queuedMovingResponse.status(), await queuedMovingResponse.text()).toBe(202)
  const movingRow = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: (await queuedMovingResponse.json()).id,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    schedules: false,
    limit: 1,
    where: { id: { equals: movingRow.jobId } },
  })
  await movingExports.getByRole('button', { name: 'Refresh exports' }).click()
  const movingLink = movingExports.getByRole('link', { name: 'Download revision 3 MP4' })
  await expect(movingLink).toBeVisible({ timeout: 20_000 })
  const movingDownloadPromise = movingPage.waitForEvent('download')
  await movingLink.click()
  const movingDownload = await movingDownloadPromise
  const { stdout: movingProbe } = await promisify(execFile)(resolveFfprobeBinary(), [
    '-v',
    'error',
    '-count_frames',
    '-show_entries',
    'stream=codec_type,nb_read_frames,avg_frame_rate',
    '-of',
    'json',
    (await movingDownload.path())!,
  ])
  expect(JSON.parse(movingProbe).streams).toEqual([
    { codec_type: 'video', avg_frame_rate: '30/1', nb_read_frames: '19' },
  ])

  const soundPage = await context.newPage()
  await soundPage.goto(editorURL + '?format=video-project-v2')
  await soundPage.getByLabel('Project title').fill('Trimmed picture and original sound')
  await soundPage.getByRole('button', { name: 'Create timeline' }).click()
  await expect(soundPage.getByText('Saved revision 1.', { exact: true })).toBeVisible()
  const sourcePicker = soundPage.getByLabel('Your MP4 videos')
  await sourcePicker.selectOption({ label: 'Unsupported multiple audio tracks' })
  const unsupportedResponse = soundPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'source.append-cfr',
  )
  await soundPage.getByRole('button', { name: 'Check and add video' }).click()
  expect((await unsupportedResponse).status()).toBe(409)
  await expect(
    soundPage.getByRole('alert').filter({ hasText: 'one aligned 48 kHz AAC-LC track' }),
  ).toBeVisible()
  await sourcePicker.selectOption({ label: 'Private camera with sound' })
  await soundPage.getByRole('button', { name: 'Check and add video' }).click()
  await expect(soundPage.getByText('Private camera with sound · Frame 0 · 24 frames')).toBeVisible()
  const trimSound = soundPage.getByRole('form', { name: 'Trim video' })
  await trimSound.getByLabel('Trim from').selectOption('head')
  await trimSound.getByLabel('Frames to remove').fill('5')
  await trimSound.getByRole('button', { name: 'Check, trim and save video' }).click()
  await expect(soundPage.getByText('Saved revision 3.', { exact: true })).toBeVisible()
  await soundPage.reload()
  await expect(soundPage.getByText('Private camera with sound · Frame 5 · 19 frames')).toBeVisible()
  await soundPage.getByRole('button', { name: 'Preview clip' }).click()
  const soundPreview = soundPage.getByRole('region', { name: 'Source clip preview' })
  const soundPicture = soundPreview.getByLabel('Trimmed source video')
  const playSound = soundPreview.getByRole('button', { name: 'Play clip' })
  await expect(playSound).toBeEnabled()
  // Capture levels from the actual playing HTML video, not a second fixture player.
  await playSound.evaluate((button) => {
    const video = button.closest('section')!.querySelector('video')!
    button.addEventListener(
      'click',
      () => {
        const audio = new AudioContext()
        const media = audio.createMediaElementSource(video)
        const analyser = audio.createAnalyser()
        const data = new Float32Array(analyser.fftSize)
        media.connect(analyser)
        analyser.connect(audio.destination)
        void audio.resume()
        video.addEventListener(
          'playing',
          () => {
            const timer = setInterval(() => {
              analyser.getFloatTimeDomainData(data)
              if (data.some((x) => Math.abs(x) > 0.03)) {
                video.dataset.audible = 'true'
                clearInterval(timer)
              } else if (video.paused) clearInterval(timer)
            }, 15)
          },
          { once: true },
        )
      },
      { once: true },
    )
  })
  await playSound.click()
  await expect(soundPicture).toHaveAttribute('data-audible', 'true')
  const soundExports = soundPage.getByRole('region', { name: 'Private video export' })
  const soundQueued = soundPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  await soundExports.getByRole('button', { name: 'Export saved video MP4' }).click()
  const soundResponse = await soundQueued
  expect(soundResponse.status(), await soundResponse.text()).toBe(202)
  const soundRow = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: (await soundResponse.json()).id,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    schedules: false,
    limit: 1,
    where: { id: { equals: soundRow.jobId } },
  })
  await soundExports.getByRole('button', { name: 'Refresh exports' }).click()
  const soundLink = soundExports.getByRole('link', { name: 'Download revision 3 MP4' })
  await expect(soundLink).toBeVisible({ timeout: 20_000 })
  const soundDownloadPromise = soundPage.waitForEvent('download')
  await soundLink.click()
  const soundFile = (await (await soundDownloadPromise).path())!
  const { stdout: soundProbe } = await promisify(execFile)(resolveFfprobeBinary(), [
    '-v',
    'error',
    '-count_frames',
    '-show_entries',
    'stream=codec_type,nb_read_frames,start_time,duration,sample_rate',
    '-of',
    'json',
    soundFile,
  ])
  expect(JSON.parse(soundProbe).streams).toEqual([
    { codec_type: 'video', start_time: '0.000000', duration: '0.800000', nb_read_frames: '24' },
    expect.objectContaining({
      codec_type: 'audio',
      start_time: '0.000000',
      duration: '0.800000',
      sample_rate: '48000',
    }),
  ])
  const { stdout: pcm } = await promisify(execFile)(
    resolveFfmpegBinary(),
    ['-v', 'error', '-i', soundFile, '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
    { encoding: 'buffer' },
  )
  let quietPeak = 0
  let retainedPeak = 0
  for (let sample = 200; sample < 7500; sample++)
    quietPeak = Math.max(quietPeak, Math.abs(pcm.readInt16LE(sample * 2)))
  for (let sample = 10560; sample < 14400; sample++)
    retainedPeak = Math.max(retainedPeak, Math.abs(pcm.readInt16LE(sample * 2)))
  expect(quietPeak).toBeLessThan(35)
  expect(retainedPeak).toBeGreaterThan(1000)

  // Keep the same project: export the original revision before testing composition.
  const firstCut = soundPage
    .getByRole('listitem')
    .filter({ hasText: 'Private camera with sound ·' })
  const secondCut = soundPage
    .getByRole('listitem')
    .filter({ hasText: 'Second camera with sound ·' })
  async function cutClip(
    clip: ReturnType<typeof soundPage.getByRole>,
    edge: 'head' | 'tail',
    frames: string,
    revision: number,
  ) {
    const form = clip.getByRole('form', { name: 'Trim video' })
    await form.getByLabel('Trim from').selectOption(edge)
    await form.getByLabel('Frames to remove').fill(frames)
    await form.getByRole('button', { name: 'Check, trim and save video' }).click()
    await expect(
      soundPage.getByText('Saved revision ' + revision + '.', { exact: true }),
    ).toBeVisible()
  }
  await cutClip(firstCut, 'tail', '11', 4)
  await sourcePicker.selectOption({ label: 'Second camera with sound' })
  await soundPage.getByRole('button', { name: 'Check and add video' }).click()
  await expect(secondCut).toContainText('Frame 13 · 24 frames')
  await cutClip(secondCut, 'head', '5', 6)
  await cutClip(secondCut, 'tail', '13', 7)
  await secondCut.getByLabel('Start frame').fill('16')
  await secondCut.getByRole('button', { name: 'Move clip' }).click()
  await soundPage.getByRole('button', { name: 'Save timeline' }).click()
  await expect(soundPage.getByText('Saved revision 8.', { exact: true })).toBeVisible()
  await soundPage.reload()
  await expect(firstCut).toContainText('Frame 5 · 8 frames')
  await expect(secondCut).toContainText('Frame 16 · 6 frames')

  await soundPage.getByRole('button', { name: 'Open timeline preview' }).click()
  const sequencePreview = soundPage.getByRole('region', { name: 'Timeline preview' })
  const position = sequencePreview.getByRole('slider', { name: 'Timeline frame' })
  const playTimeline = sequencePreview.getByRole('button', { name: 'Play timeline' })
  const pauseTimeline = sequencePreview.getByRole('button', { name: 'Pause timeline' })
  const pictures = sequencePreview.locator('video')
  await expect(position).toBeEnabled()
  await position.press('End')
  const previewPicture = sequencePreview.getByRole('img', { name: 'Timeline picture' })
  await expect(previewPicture).toHaveAttribute('data-cut', '1')
  const green = await previewPicture.evaluate((canvas: HTMLCanvasElement) =>
    Array.from(
      canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data,
    ),
  )
  expect(green[1]).toBeGreaterThan(220)
  await position.press('Home')
  await expect(sequencePreview.getByText('Empty timeline frame')).toBeVisible()
  await expect(previewPicture).not.toHaveAttribute('data-cut', /./)

  await playTimeline.press('Enter')
  await expect(pauseTimeline).toBeVisible()
  await pauseTimeline.press('Enter')
  await expect(playTimeline).toBeVisible()
  const pausedAt = await position.inputValue()
  expect(
    await pictures.evaluateAll((videos) =>
      videos.every((video) => (video as HTMLVideoElement).paused),
    ),
  ).toBe(true)
  expect(await position.inputValue()).toBe(pausedAt)
  await position.press('Home')

  await sequencePreview.evaluate((region) => {
    const items = Array.from(region.querySelectorAll('video'))
    region.addEventListener(
      'click',
      () => {
        const audio = new AudioContext()
        void audio.resume()
        const analysers = items.map((video) => {
          const source = audio.createMediaElementSource(video)
          const analyser = audio.createAnalyser()
          source.connect(analyser)
          analyser.connect(audio.destination)
          return analyser
        })
        const samples = new Float32Array(2048)
        const seen = new Set<string>()
        const canvas = region.querySelector('canvas')!
        const picture = canvas.getContext('2d')!
        const stop = setInterval(() => {
          const frame = Number(region.querySelector('input')?.value)
          const cut = canvas.dataset.cut
          if (cut !== undefined) {
            const [red, green, blue] = picture.getImageData(
              canvas.width / 2,
              canvas.height / 2,
              1,
              1,
            ).data
            if (blue > 100) seen.add('uncut')
            if (cut === '0' && red > 220) seen.add('cut-0')
            if (cut === '1' && green > 220) seen.add('cut-1')
          }
          for (let i = 0; i < items.length; i++) {
            const video = items[i]
            if (video.paused || video.seeking) continue
            analysers[i].getFloatTimeDomainData(samples)
            if (samples.some((sample) => Math.abs(sample) > 0.02)) seen.add('audio-' + i)
          }
          if (
            frame >= 13 &&
            frame < 16 &&
            cut === undefined &&
            items.every((video) => video.paused)
          )
            seen.add('gap')
          region.setAttribute('data-observed', Array.from(seen).sort().join(' '))
        }, 6)
        setTimeout(() => {
          clearInterval(stop)
          void audio.close()
        }, 5000)
      },
      { once: true },
    )
  })
  await playTimeline.click()
  await expect(sequencePreview).toHaveAttribute(
    'data-observed',
    'audio-0 audio-1 cut-0 cut-1 gap',
    { timeout: 10_000 },
  )
  await expect(playTimeline).toBeVisible()
  await expect(position).toHaveValue('21')
  await expect(sequencePreview.getByRole('alert')).toHaveCount(0)
  await sequencePreview.getByRole('button', { name: 'Close timeline preview' }).click()
  await expect(sequencePreview).toHaveCount(0)

  const compositionQueued = soundPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  await soundExports.getByRole('button', { name: 'Export saved video MP4' }).click()
  const compositionResponse = await compositionQueued
  expect(compositionResponse.status(), await compositionResponse.text()).toBe(202)
  const compositionRow = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: (await compositionResponse.json()).id,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    schedules: false,
    limit: 1,
    where: { id: { equals: compositionRow.jobId } },
  })
  await soundExports.getByRole('button', { name: 'Refresh exports' }).click()
  const compositionLink = soundExports.getByRole('link', { name: 'Download revision 8 MP4' })
  await expect(compositionLink).toBeVisible({ timeout: 20_000 })
  const compositionDownload = soundPage.waitForEvent('download')
  await compositionLink.click()
  const compositionFile = (await (await compositionDownload).path())!
  const { stdout: pixels } = await promisify(execFile)(
    resolveFfmpegBinary(),
    [
      '-v',
      'error',
      '-i',
      compositionFile,
      '-map',
      '0:v:0',
      '-vf',
      'crop=2:2:(in_w-2)/2:(in_h-2)/2',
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
  expect(pixels.length).toBe(22 * 12)
  for (let frame = 0; frame < 22; frame++) {
    const [red, green, blue] = pixels.subarray(frame * 12, frame * 12 + 3)
    if (frame >= 5 && frame < 13) {
      expect(red).toBeGreaterThan(220)
      expect(Math.max(green, blue)).toBeLessThan(25)
    } else if (frame >= 16) {
      expect(green).toBeGreaterThan(220)
      expect(Math.max(red, blue)).toBeLessThan(25)
    } else expect(Math.max(red, green, blue)).toBeLessThan(20)
  }
  const { stdout: joinedSound } = await promisify(execFile)(
    resolveFfmpegBinary(),
    ['-v', 'error', '-i', compositionFile, '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
    { encoding: 'buffer' },
  )
  function signalAt(from: number, to: number) {
    let upwardCrossings = 0
    let peak = 0
    for (let sample = from; sample < to; sample++) {
      const value = joinedSound.readInt16LE(sample * 2)
      if (value > 0 && joinedSound.readInt16LE((sample - 1) * 2) <= 0) upwardCrossings++
      peak = Math.max(peak, Math.abs(value))
    }
    return { frequency: (upwardCrossings * 48_000) / (to - from), peak }
  }
  expect(signalAt(10_000, 16_000).frequency).toBeCloseTo(1000, -2)
  expect(signalAt(22_000, 24_000).peak).toBeLessThan(50)
  expect(signalAt(27_500, 33_500).frequency).toBeCloseTo(1700, -2)
  expect(
    await fetch(new URL((await compositionLink.getAttribute('href'))!, origin)).then(
      (r) => r.status,
    ),
  ).toBe(401)

  const audioProjectAPI = compositionResponse.url()
  const soundtrackHeaders = {
    Origin: origin.origin,
    'x-member-csrf': (await compositionResponse.request().headerValue('x-member-csrf'))!,
  }
  const beforeSoundtrack = await (await context.request.get(audioProjectAPI)).json()
  const [soundtrackId, invalidSoundtrackId, foreignSoundtrackId] = soundtrackAssets
  for (const [revision, operation, status] of [
    [7, { assetId: soundtrackId, startFrame: 10 }, 409],
    [8, { assetId: foreignSoundtrackId, startFrame: 10 }, 404],
    [8, { assetId: invalidSoundtrackId, startFrame: 10 }, 409],
    [8, { assetId: soundtrackId, startFrame: 15 }, 409],
    [8, { assetId: soundtrackId, startFrame: 10, gain: 10 }, 400],
  ] as const) {
    const reject = await context.request.post(audioProjectAPI, {
      data: { action: 'soundtrack.add', revision, operation },
      headers: soundtrackHeaders,
    })
    expect(reject.status(), await reject.text()).toBe(status)
  }
  expect((await (await context.request.get(audioProjectAPI)).json()).revision).toBe(8)

  const soundtrackForm = soundPage.getByRole('form', { name: 'Add soundtrack' })
  await soundtrackForm
    .getByLabel('Soundtrack WAV')
    .selectOption({ label: 'Independent test soundtrack' })
  await soundtrackForm.getByLabel('Soundtrack start frame').fill('10')
  const soundtrackSaved = soundPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'soundtrack.add',
  )
  await soundtrackForm.getByRole('button', { name: 'Check and add soundtrack' }).click()
  const soundtrackResponse = await soundtrackSaved
  expect(soundtrackResponse.status(), await soundtrackResponse.text()).toBe(200)
  const withSoundtrack = await soundtrackResponse.json()
  expect(withSoundtrack.revision).toBe(9)
  expect(withSoundtrack.sequences[0].tracks[0]).toEqual(beforeSoundtrack.sequences[0].tracks[0])
  expect(withSoundtrack.sequences[0].tracks[1]).toMatchObject({
    kind: 'audio',
    clips: [
      {
        timelineStartFrame: 10,
        durationFrames: 8,
        mediaRef: { sourceInFrame: 0, sourceOutFrame: 8 },
      },
    ],
  })
  expect(withSoundtrack.media.slice(0, -1)).toEqual(beforeSoundtrack.media)
  expect(withSoundtrack.media.at(-1)).toMatchObject({
    assetId: soundtrackId,
    kind: 'audio',
    audioChannels: 1,
    durationSamples: 12_800,
    checksum: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
  })
  await soundPage.addInitScript(() => {
    // Tap the actual mix destination via the existing gain nodes, without
    // replacing their output or playing a second copy of the fixture.
    const connect = GainNode.prototype.connect
    const analyses = new WeakMap<BaseAudioContext, AnalyserNode>()
    GainNode.prototype.connect = function (...args: unknown[]) {
      const result = Reflect.apply(connect, this, args)
      if (args[0] !== this.context.destination) return result
      let analysis = analyses.get(this.context)
      if (!analysis) {
        analysis = this.context.createAnalyser()
        analysis.fftSize = 512
        analyses.set(this.context, analysis)
        const analyser = analysis
        const samples = new Float32Array(analyser.fftSize)
        const html = document.documentElement
        const timer = setInterval(() => {
          if (this.context.state === 'closed') {
            clearInterval(timer)
            return
          }
          const region = document.querySelector('section[aria-label="Timeline preview"]')
          const frame = Number(region?.querySelector('input')?.value)
          const cut = region?.querySelector('canvas')?.dataset.cut
          analyser.getFloatTimeDomainData(samples)
          const [first, second, bed] = [1000, 1700, 2400].map((hz) => {
            let sin = 0
            let cos = 0
            for (let k = 0; k < samples.length; k++) {
              const phase = (2 * Math.PI * hz * k) / this.context.sampleRate
              sin += samples[k] * Math.sin(phase)
              cos += samples[k] * Math.cos(phase)
            }
            return (2 * Math.hypot(sin, cos)) / samples.length
          })
          html.dataset.dualTones = [first, second, bed].join(',')
          const seen =
            frame >= 2 && frame <= 3 && !cut && first < 0.008 && second < 0.008 && bed < 0.008
              ? 'quiet'
              : frame >= 7 &&
                  frame <= 9 &&
                  cut === '0' &&
                  first > 0.025 &&
                  second < 0.012 &&
                  bed < 0.012
                ? 'first'
                : frame >= 11 &&
                    frame <= 12 &&
                    cut === '0' &&
                    first > 0.025 &&
                    second < 0.012 &&
                    bed > 0.035
                  ? 'first-mix'
                  : frame >= 14 &&
                      frame <= 15 &&
                      !cut &&
                      first < 0.012 &&
                      second < 0.012 &&
                      bed > 0.035
                    ? 'gap'
                    : frame === 17 && cut !== '0' && first < 0.012 && second > 0.025 && bed > 0.035
                      ? 'second-mix'
                      : frame >= 19 &&
                          frame <= 21 &&
                          cut === '1' &&
                          first < 0.012 &&
                          second > 0.025 &&
                          bed < 0.012
                        ? 'second'
                        : ''
          const prior = (html.dataset.dualWitness ?? '').split(',')
          if (seen && !prior.includes(seen)) html.dataset.dualWitness = [...prior, seen].join(',')
        }, 5)
      }
      Reflect.apply(connect, this, [analysis])
      return result
    } as typeof connect
  })
  await soundPage.reload()
  await expect(
    soundPage.getByText('Soundtrack: Independent test soundtrack · Frame 10 · 8 frames'),
  ).toBeVisible()
  const openDual = soundPage.getByRole('button', { name: 'Open timeline preview' })
  await openDual.click()
  const dualRegion = soundPage.getByRole('region', { name: 'Timeline preview' })
  const dualPlay = dualRegion.getByRole('button', { name: 'Play timeline' })
  const dualPause = dualRegion.getByRole('button', { name: 'Pause timeline' })
  const dualSlider = dualRegion.getByRole('slider', { name: 'Timeline frame' })
  const shutDual = dualRegion.getByRole('button', { name: 'Close timeline preview' })
  const dualProbe = soundPage.locator('html')
  await expect(dualPlay).toBeEnabled()
  await dualPlay.click()
  await expect(dualProbe).toHaveAttribute(
    'data-dual-witness',
    ',quiet,first,first-mix,gap,second-mix,second',
  )
  await expect(dualPlay).toBeVisible()
  await expect(dualSlider).toHaveValue('21')
  await expect(dualRegion.getByRole('alert')).toHaveCount(0)
  await dualSlider.press('Home')
  await dualPlay.click()
  await soundPage.waitForFunction(
    () => Number(document.documentElement.dataset.dualTones?.split(',')[0]) > 0.025,
  )
  await dualPause.click()
  await expect(dualPlay).toBeVisible()
  await soundPage.waitForFunction(() =>
    document.documentElement.dataset.dualTones?.split(',').every((v) => Number(v) < 0.008),
  )
  await dualSlider.press('End')
  await dualSlider.press('ArrowLeft')
  await dualSlider.press('ArrowLeft')
  await dualPlay.click()
  await soundPage.waitForFunction(
    () => {
      const [first, second, bed] = (document.documentElement.dataset.dualTones ?? '')
        .split(',')
        .map(Number)
      return first < 0.012 && second > 0.025 && bed < 0.012
    },
    undefined,
    { polling: 5 },
  )
  await expect(dualPlay).toBeVisible()
  await shutDual.click()

  const secondAsset = withSoundtrack.media.find(
    (asset: { mediaId: string }) =>
      asset.mediaId === withSoundtrack.sequences[0].tracks[0].clips[1].mediaRef.mediaId,
  ).assetId
  const secondSource = new URL('/api/creator-studio/media-edits?asset=' + secondAsset, origin)
  expect(await fetch(secondSource).then((response) => response.status)).toBe(401)
  await soundPage.route(secondSource.href, (route) => route.fulfill({ status: 403 }))
  await openDual.click()
  await expect(dualRegion.getByRole('alert')).toContainText(
    'could not verify both picture and camera sound',
  )
  await expect(dualPlay).toBeDisabled()
  await shutDual.click()
  await soundPage.unroute(secondSource.href)

  const soundtrackQueued = soundPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  await soundExports.getByRole('button', { name: 'Export saved video MP4' }).click()
  const exportSoundtrack = await soundtrackQueued
  expect(exportSoundtrack.status(), await exportSoundtrack.text()).toBe(202)
  const soundtrackRow = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: (await exportSoundtrack.json()).id,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    schedules: false,
    limit: 1,
    where: { id: { equals: soundtrackRow.jobId } },
  })
  await soundExports.getByRole('button', { name: 'Refresh exports' }).click()
  const soundtrackLink = soundExports.getByRole('link', { name: 'Download revision 9 MP4' })
  await expect(soundtrackLink).toBeVisible({ timeout: 20_000 })
  const soundtrackDownload = soundPage.waitForEvent('download')
  await soundtrackLink.click()
  const soundtrackFile = (await (await soundtrackDownload).path())!
  const { stdout: soundtrackPcm } = await promisify(execFile)(
    resolveFfmpegBinary(),
    ['-v', 'error', '-i', soundtrackFile, '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
    { encoding: 'buffer' },
  )
  // Correlate frequencies in interior windows to allow normal lossy AAC
  // ringing at cut edges, without conflating the two source tones and bed.
  function band(from: number, to: number, hz: number, pcm = soundtrackPcm) {
    let sin = 0
    let cos = 0
    for (let i = from; i < to; i++) {
      const phase = (2 * Math.PI * hz * i) / 48_000
      const sample = pcm.readInt16LE(i * 2)
      sin += sample * Math.sin(phase)
      cos += sample * Math.cos(phase)
    }
    return (2 * Math.hypot(sin, cos)) / (to - from)
  }
  // Starting picture gap is quiet; source-only, mixed, bed-only and
  // source-only windows remain in their expected positions.
  expect(band(2000, 6000, 2400)).toBeLessThan(25)
  expect(band(10_000, 14_000, 1000)).toBeGreaterThan(1300)
  expect(band(10_000, 14_000, 2400)).toBeLessThan(50)
  expect(band(17_000, 19_500, 1000)).toBeGreaterThan(1300)
  expect(band(17_000, 19_500, 2400)).toBeGreaterThan(2200)
  expect(band(22_000, 24_000, 2400)).toBeGreaterThan(2200)
  expect(band(22_000, 24_000, 1000)).toBeLessThan(100)
  expect(band(22_000, 24_000, 1700)).toBeLessThan(100)
  expect(band(26_500, 27_900, 1700)).toBeGreaterThan(1300)
  expect(band(26_500, 27_900, 2400)).toBeGreaterThan(2200)
  expect(band(30_000, 33_500, 1700)).toBeGreaterThan(1300)
  expect(band(30_000, 33_500, 2400)).toBeLessThan(100)
  const { stdout: soundtrackPicture } = await promisify(execFile)(
    resolveFfmpegBinary(),
    [
      '-v',
      'error',
      '-i',
      soundtrackFile,
      '-map',
      '0:v:0',
      '-vf',
      'crop=2:2:(in_w-2)/2:(in_h-2)/2',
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
  expect(soundtrackPicture.equals(pixels)).toBe(true)
  expect(
    await fetch(new URL((await soundtrackLink.getAttribute('href'))!, origin)).then(
      (r) => r.status,
    ),
  ).toBe(401)
  await soundPage.getByRole('button', { name: 'Undo last save' }).click()
  await expect(soundPage.getByText('Saved revision 10.', { exact: true })).toBeVisible()
  expect((await (await context.request.get(audioProjectAPI)).json()).sequences[0].tracks).toEqual(
    beforeSoundtrack.sequences[0].tracks,
  )
  await soundPage.getByRole('button', { name: 'Redo last save' }).click()
  await expect(soundPage.getByText('Saved revision 11.', { exact: true })).toBeVisible()
  expect((await (await context.request.get(audioProjectAPI)).json()).sequences[0].tracks).toEqual(
    withSoundtrack.sequences[0].tracks,
  )
  await soundPage.getByRole('button', { name: 'Undo last save' }).click()
  await expect(soundPage.getByText('Saved revision 12.', { exact: true })).toBeVisible()

  await soundPage.getByLabel('Your images').selectOption({ label: 'Blue still' })
  await soundPage.getByRole('button', { name: 'Add image to timeline' }).click()
  await soundPage.getByRole('button', { name: 'Save timeline' }).click()
  await expect(soundPage.getByText('Saved revision 13.', { exact: true })).toBeVisible()
  await expect(
    soundPage.getByText('Timelines with video can export at most two clips on one picture track.'),
  ).toBeVisible()
  await expect(soundExports).toHaveCount(0)
  const mixed = await context.request.post(compositionResponse.url(), {
    data: { action: 'export', revision: 13, profile: 'native-still-v2' },
    headers: {
      Origin: origin.origin,
      'x-member-csrf': (await compositionResponse.request().headerValue('x-member-csrf'))!,
    },
  })
  expect(mixed.status(), await mixed.text()).toBe(409)

  const mixedPage = await context.newPage()
  await mixedPage.goto(editorURL + '?format=video-project-v2')
  await mixedPage.getByLabel('Project title').fill('Still title and moving footage')
  await mixedPage.getByRole('button', { name: 'Create timeline' }).click()
  await mixedPage.getByLabel('Your images').selectOption({ label: 'Blue still' })
  await mixedPage.getByRole('button', { name: 'Add image to timeline' }).click()
  await mixedPage.getByRole('button', { name: 'Save timeline' }).click()
  await expect(mixedPage.getByText('Saved revision 2.', { exact: true })).toBeVisible()
  await mixedPage.getByLabel('Your MP4 videos').selectOption({ label: 'Private camera with sound' })
  await mixedPage.getByRole('button', { name: 'Check and add video' }).click()
  await expect(mixedPage.getByText('Saved revision 3.', { exact: true })).toBeVisible()
  const mixedTrim = mixedPage.getByRole('form', { name: 'Trim video' })
  for (const [edge, count, revision] of [
    ['head', '5', '4'],
    ['tail', '11', '5'],
  ]) {
    await mixedTrim.getByLabel('Trim from').selectOption(edge)
    await mixedTrim.getByLabel('Frames to remove').fill(count)
    await mixedTrim.getByRole('button', { name: 'Check, trim and save video' }).click()
    await expect(
      mixedPage.getByText('Saved revision ' + revision + '.', { exact: true }),
    ).toBeVisible()
  }
  await mixedPage.reload()
  await expect(mixedPage.getByText('Blue still · Frame 0 · 30 frames')).toBeVisible()
  await expect(mixedPage.getByText('Private camera with sound · Frame 35 · 8 frames')).toBeVisible()

  await mixedPage.getByRole('button', { name: 'Open timeline preview' }).click()
  const mixedPreview = mixedPage.getByRole('region', { name: 'Timeline preview' })
  const mixedPlay = mixedPreview.getByRole('button', { name: 'Play timeline' })
  const mixedSlider = mixedPreview.getByRole('slider', { name: 'Timeline frame' })
  await expect(mixedPlay).toBeEnabled()
  await mixedSlider.press('End')
  await expect(mixedPreview.getByRole('img', { name: 'Timeline picture' })).toHaveAttribute(
    'data-cut',
    '1',
  )
  await mixedSlider.press('Home')
  const blueIntro = await mixedPreview
    .getByRole('img', { name: 'Timeline picture' })
    .evaluate((canvas: HTMLCanvasElement) =>
      Array.from(
        canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data,
      ),
    )
  // Compare against the actual decoded private image, not the pre-upload
  // fixture bytes: normal upload may normalize color slightly.
  const storedIntro = await mixedPreview.locator('img').evaluate((image: HTMLImageElement) => {
    const pixel = document.createElement('canvas').getContext('2d')!
    pixel.drawImage(image, 0, 0, 1, 1)
    return Array.from(pixel.getImageData(0, 0, 1, 1).data)
  })
  // Canvas scaling can round an 8-bit channel slightly. Distinguish this
  // blue still from the red clip/black gap without assuming byte equality.
  for (let channel = 0; channel < 3; channel++)
    expect(Math.abs(blueIntro[channel] - storedIntro[channel])).toBeLessThanOrEqual(2)
  expect(blueIntro[3]).toBe(255)
  expect(storedIntro[2]).toBeGreaterThan(storedIntro[1])
  const imageURL = await mixedPreview.locator('img').getAttribute('src')
  expect(await fetch(new URL(imageURL!, origin)).then((response) => response.status)).toBe(401)
  await mixedPreview.evaluate((region) => {
    const canvas = region.querySelector('canvas')!
    const video = region.querySelector('video')!
    region.addEventListener(
      'click',
      () => {
        const observed: string[] = []
        const stop = setInterval(() => {
          const frame = Number(region.querySelector('input')?.value)
          const cut = canvas.dataset.cut
          const stage =
            cut === '0' && video.paused && frame < 30
              ? 'still'
              : cut === undefined && video.paused && frame >= 30 && frame < 35
                ? 'gap'
                : cut === '1' && !video.paused && frame >= 35
                  ? 'moving'
                  : undefined
          if (stage && observed.at(-1) !== stage) observed.push(stage)
          region.setAttribute('data-mixed-observed', observed.join(' '))
        }, 8)
        setTimeout(() => clearInterval(stop), 4500)
      },
      { once: true },
    )
  })
  await mixedPlay.click()
  await expect(mixedPreview).toHaveAttribute('data-mixed-observed', 'still gap moving')
  await expect(mixedPlay).toBeVisible()
  await expect(mixedSlider).toHaveValue('42')
  await expect(mixedPreview.getByRole('alert')).toHaveCount(0)

  const mixedQueued = mixedPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  const mixedExport = mixedPage.getByRole('region', { name: 'Private video export' })
  await mixedExport.getByRole('button', { name: 'Export saved video MP4' }).click()
  const mixedResponse = await mixedQueued
  expect(mixedResponse.status(), await mixedResponse.text()).toBe(202)
  const mixedRow = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: (await mixedResponse.json()).id,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    schedules: false,
    limit: 1,
    where: { id: { equals: mixedRow.jobId } },
  })
  await mixedExport.getByRole('button', { name: 'Refresh exports' }).click()
  const mixedLink = mixedExport.getByRole('link', { name: 'Download revision 5 MP4' })
  await expect(mixedLink).toBeVisible({ timeout: 20_000 })
  const mixedDownload = mixedPage.waitForEvent('download')
  await mixedLink.click()
  const mixedFile = (await (await mixedDownload).path())!
  const { stdout: mixedPixels } = await promisify(execFile)(
    resolveFfmpegBinary(),
    [
      '-v',
      'error',
      '-i',
      mixedFile,
      '-map',
      '0:v:0',
      '-vf',
      'crop=2:2:(in_w-2)/2:(in_h-2)/2',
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
  expect(mixedPixels.length).toBe(43 * 12)
  for (let frame = 0; frame < 43; frame++) {
    const [red, green, blue] = mixedPixels.subarray(frame * 12, frame * 12 + 3)
    if (frame < 30) {
      expect(Math.abs(red - 51)).toBeLessThan(10)
      expect(Math.abs(green - 85)).toBeLessThan(10)
      expect(Math.abs(blue - 136)).toBeLessThan(10)
    } else if (frame < 35) expect(Math.max(red, green, blue)).toBeLessThan(20)
    else {
      expect(red).toBeGreaterThan(220)
      expect(Math.max(green, blue)).toBeLessThan(25)
    }
  }
  const { stdout: mixedAudio } = await promisify(execFile)(
    resolveFfmpegBinary(),
    ['-v', 'error', '-i', mixedFile, '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
    { encoding: 'buffer' },
  )
  let mixedQuiet = 0
  let mixedSound = 0
  for (let sample = 0; sample < 55_000; sample++)
    mixedQuiet = Math.max(mixedQuiet, Math.abs(mixedAudio.readInt16LE(sample * 2)))
  for (let sample = 57_000; sample < 65_000; sample++)
    mixedSound = Math.max(mixedSound, Math.abs(mixedAudio.readInt16LE(sample * 2)))
  expect(mixedQuiet).toBeLessThan(50)
  expect(mixedSound).toBeGreaterThan(1000)
  expect(
    await fetch(new URL((await mixedLink.getAttribute('href'))!, origin)).then((r) => r.status),
  ).toBe(401)

  // Add a continuous bed that starts on the title, crosses the black gap,
  // and overlaps camera sound. Exercise the same saved revision in the
  // browser and in a real worker export.
  await mixedPreview.getByRole('button', { name: 'Close timeline preview' }).click()
  const movingCut = mixedPage.getByRole('listitem').filter({
    hasText: 'Private camera with sound · Frame 35',
  })
  await movingCut.getByLabel('Start frame').fill('32')
  await movingCut.getByRole('button', { name: 'Move clip' }).click()
  await mixedPage.getByRole('button', { name: 'Save timeline' }).click()
  await expect(mixedPage.getByText('Saved revision 6.', { exact: true })).toBeVisible()
  const mixedSoundtrack = mixedPage.getByRole('form', { name: 'Add soundtrack' })
  await mixedSoundtrack
    .getByLabel('Soundtrack WAV')
    .selectOption({ label: 'Independent test soundtrack' })
  await mixedSoundtrack.getByLabel('Soundtrack start frame').fill('27')
  await mixedSoundtrack.getByRole('button', { name: 'Check and add soundtrack' }).click()
  await expect(mixedPage.getByText('Saved revision 7.', { exact: true })).toBeVisible()

  await mixedPage.bringToFront()
  await mixedPage.addInitScript(() => {
    const connect = GainNode.prototype.connect
    const analyses = new WeakMap<BaseAudioContext, AnalyserNode>()
    GainNode.prototype.connect = function (...args: unknown[]) {
      const result = Reflect.apply(connect, this, args)
      if (args[0] !== this.context.destination) return result
      let analysis = analyses.get(this.context)
      if (!analysis) {
        analysis = this.context.createAnalyser()
        analysis.fftSize = 512
        analyses.set(this.context, analysis)
        const analyser = analysis
        const samples = new Float32Array(analyser.fftSize)
        const html = document.documentElement
        const timer = setInterval(() => {
          if (this.context.state === 'closed') {
            clearInterval(timer)
            return
          }
          const region = document.querySelector('section[aria-label="Timeline preview"]')
          const frame = Number(region?.querySelector('input')?.value)
          const canvas = region?.querySelector('canvas')
          if (!canvas || frame < 28 || frame > 39) return
          analyser.getFloatTimeDomainData(samples)
          const [camera, bed] = [1000, 2400].map((hz) => {
            let sin = 0
            let cos = 0
            for (let k = 0; k < samples.length; k++) {
              const phase = (2 * Math.PI * hz * k) / this.context.sampleRate
              sin += samples[k] * Math.sin(phase)
              cos += samples[k] * Math.cos(phase)
            }
            return (2 * Math.hypot(sin, cos)) / samples.length
          })
          const stage =
            frame >= 28 && frame < 30 && canvas.dataset.cut === '0' && bed > 0.035 && camera < 0.012
              ? 'title-bed'
              : frame >= 30 && frame < 32 && !canvas.dataset.cut && bed > 0.035 && camera < 0.012
                ? 'gap-bed'
                : frame >= 32 &&
                    frame < 35 &&
                    canvas.dataset.cut === '1' &&
                    bed > 0.035 &&
                    camera > 0.025
                  ? 'footage-mix'
                  : frame >= 35 && canvas.dataset.cut === '1' && bed < 0.012 && camera > 0.025
                    ? 'footage-alone'
                    : ''
          const prior = (html.dataset.hybridWitness ?? '').split(',')
          if (!stage || prior.includes(stage)) return
          const [r, g, b] = canvas
            .getContext('2d')!
            .getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
          const expectedPicture =
            stage === 'title-bed'
              ? b > 110 && b > g && g > r
              : stage === 'gap-bed'
                ? Math.max(r, g, b) < 20
                : r > 210 && Math.max(g, b) < 30
          if (expectedPicture) html.dataset.hybridWitness = [...prior, stage].join(',')
        }, 5)
      }
      Reflect.apply(connect, this, [analysis])
      return result
    } as typeof connect
  })
  await mixedPage.reload()
  await expect(mixedPage.getByText('Private camera with sound · Frame 32 · 8 frames')).toBeVisible()
  await mixedPage.getByRole('button', { name: 'Open timeline preview' }).click()
  await expect(mixedPlay).toBeEnabled()
  await mixedPlay.click()
  await expect(mixedPage.locator('html')).toHaveAttribute(
    'data-hybrid-witness',
    ',title-bed,gap-bed,footage-mix,footage-alone',
  )
  await expect(mixedPlay).toBeVisible()
  await expect(mixedSlider).toHaveValue('39')
  await expect(mixedPreview.getByRole('alert')).toHaveCount(0)

  await mixedPreview.getByRole('button', { name: 'Close timeline preview' }).click()
  const corruptImageURL = new URL(imageURL!, origin).href
  await mixedPage.route(corruptImageURL, (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: 'not a decodable image' }),
  )
  await mixedPage.reload()
  await mixedPage.getByRole('button', { name: 'Open timeline preview' }).click()
  await expect(mixedPreview.getByRole('alert')).toContainText(
    'A private source could not be loaded or decoded',
  )
  await expect(mixedPlay).toBeDisabled()
  await mixedPreview.getByRole('button', { name: 'Close timeline preview' }).click()
  await mixedPage.unroute(corruptImageURL)

  const hybridQueued = mixedPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  await mixedExport.getByRole('button', { name: 'Export saved video MP4' }).click()
  const hybridResponse = await hybridQueued
  expect(hybridResponse.status(), await hybridResponse.text()).toBe(202)
  const hybridRow = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: (await hybridResponse.json()).id,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    schedules: false,
    limit: 1,
    where: { id: { equals: hybridRow.jobId } },
  })
  await mixedExport.getByRole('button', { name: 'Refresh exports' }).click()
  const hybridLink = mixedExport.getByRole('link', { name: 'Download revision 7 MP4' })
  await expect(hybridLink).toBeVisible({ timeout: 20_000 })
  const hybridDownload = mixedPage.waitForEvent('download')
  await hybridLink.click()
  const hybridFile = (await (await hybridDownload).path())!
  const { stdout: hybridPixels } = await promisify(execFile)(
    resolveFfmpegBinary(),
    [
      '-v',
      'error',
      '-i',
      hybridFile,
      '-map',
      '0:v:0',
      '-vf',
      'crop=2:2:(in_w-2)/2:(in_h-2)/2',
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
  expect(hybridPixels.length).toBe(40 * 12)
  for (let frame = 0; frame < 40; frame++) {
    const [r, g, b] = hybridPixels.subarray(frame * 12, frame * 12 + 3)
    if (frame < 30) expect(b > 110 && b > g && g > r).toBe(true)
    else if (frame < 32) expect(Math.max(r, g, b)).toBeLessThan(20)
    else expect(r > 220 && Math.max(g, b) < 25).toBe(true)
  }
  const { stdout: hybridPcm } = await promisify(execFile)(
    resolveFfmpegBinary(),
    ['-v', 'error', '-i', hybridFile, '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
    { encoding: 'buffer' },
  )
  for (const [frame, camera, bed] of [
    [25, false, false],
    [29, false, true],
    [31, false, true],
    [33, true, true],
    [37, true, false],
  ] as const) {
    const firstSample = frame * 1600 + 200
    const cameraStrength = band(firstSample, firstSample + 1200, 1000, hybridPcm)
    if (camera) expect(cameraStrength).toBeGreaterThan(1300)
    else expect(cameraStrength).toBeLessThan(100)
    const bedStrength = band(firstSample, firstSample + 1200, 2400, hybridPcm)
    if (bed) expect(bedStrength).toBeGreaterThan(2200)
    else expect(bedStrength).toBeLessThan(100)
  }

  // Native captioning belongs to the moving project, not a converted recipe.
  // Remove the independent WAV first; the moving clip's own AAC stays intact.
  const nativeCaptionApi =
    origin.origin +
    '/api/creator-studio/media-edits?format=video-project-v2&id=' +
    new URL(mixedPage.url()).searchParams.get('project')
  const nativeHeaders = {
    Origin: origin.origin,
    'x-member-csrf': (await hybridResponse.request().headerValue('x-member-csrf'))!,
  }
  const nativeCue = { startFrame: 33, endFrame: 37, text: 'In the camera cut' }
  const nativeAction = (revision: number, operation: unknown) =>
    context.request.post(nativeCaptionApi, {
      data: { action: 'caption.add', revision, operation },
      headers: nativeHeaders,
    })
  expect((await nativeAction(7, nativeCue)).status()).toBe(409)
  await mixedPage.getByRole('button', { name: 'Undo last save' }).click()
  await expect(mixedPage.getByText('Saved revision 8.', { exact: true })).toBeVisible()
  const beforeNativeCaption = await (await context.request.get(nativeCaptionApi)).json()
  expect((await nativeAction(7, nativeCue)).status()).toBe(409)
  expect((await nativeAction(8, { ...nativeCue, text: '<i>not plain</i>' })).status()).toBe(400)
  expect((await nativeAction(8, { ...nativeCue, startFrame: 38, endFrame: 41 })).status()).toBe(400)
  expect((await nativeAction(8, { ...nativeCue, layer: 2 })).status()).toBe(400)
  const stranger = await issueMagicLink(payload as never, 'other-' + email)
  const strangerSession = await consumeMagicLink(payload as never, stranger.token!)
  const strangerContext = await browser.newContext()
  try {
    await strangerContext.addCookies([
      {
        name: 'renegade-member',
        value: strangerSession!.sessionToken,
        url: origin.origin,
        httpOnly: true,
      },
      { name: 'renegade-member-csrf', value: nativeHeaders['x-member-csrf'], url: origin.origin },
    ])
    const denied = await strangerContext.request.post(nativeCaptionApi, {
      data: { action: 'caption.add', revision: 8, operation: nativeCue },
      headers: nativeHeaders,
    })
    expect(denied.status(), await denied.text()).toBe(404)
  } finally {
    await strangerContext.close()
  }

  const nativeCaptionForm = mixedPage.getByRole('form', { name: 'Add caption', exact: true })
  await nativeCaptionForm.getByLabel('New caption text', { exact: true }).fill(nativeCue.text)
  await nativeCaptionForm.getByLabel('New caption start frame', { exact: true }).fill('33')
  await nativeCaptionForm
    .getByLabel('New caption end frame (exclusive)', { exact: true })
    .fill('37')
  await nativeCaptionForm.getByRole('button', { name: 'Add caption', exact: true }).press('Enter')
  await expect(mixedPage.getByText('Saved revision 9.', { exact: true })).toBeVisible()
  const withNativeCaption = await (await context.request.get(nativeCaptionApi)).json()
  expect(withNativeCaption.media).toEqual(beforeNativeCaption.media)
  expect(withNativeCaption.sequences[0].tracks[0]).toEqual(
    beforeNativeCaption.sequences[0].tracks[0],
  )
  expect(withNativeCaption.sequences[0].tracks[1]).toMatchObject({
    id: 'native-caption-lane',
    kind: 'caption',
    clips: [
      {
        timelineStartFrame: 0,
        durationFrames: 40,
        captionRef: { captionTrackId: 'native-captions' },
      },
    ],
  })
  expect(withNativeCaption.captionTracks[0].cues[0]).toMatchObject(nativeCue)
  expect((await nativeAction(9, { ...nativeCue, startFrame: 36, endFrame: 39 })).status()).toBe(400)
  await mixedPage.reload()
  await mixedPage.getByRole('button', { name: 'Open timeline preview' }).click()
  const nativeCaption = mixedPreview.getByRole('status', { name: 'Preview caption' })
  const nativePicture = mixedPreview.getByRole('img', { name: 'Timeline picture' })
  await expect(mixedPlay).toBeEnabled()
  await mixedSlider.press('End')
  await expect(nativeCaption).toHaveCount(0)
  for (let i = 0; i < 3; i++) await mixedSlider.press('ArrowLeft')
  await expect(mixedSlider).toHaveValue('36')
  await expect(nativeCaption).toHaveText(nativeCue.text)
  await expect(nativePicture).toHaveAttribute('data-cut', '1')
  await mixedSlider.press('ArrowRight')
  await expect(mixedSlider).toHaveValue('37')
  await expect(nativeCaption).toHaveCount(0)
  for (let i = 0; i < 5; i++) await mixedSlider.press('ArrowLeft')
  await expect(mixedSlider).toHaveValue('32')
  await expect(nativeCaption).toHaveCount(0)
  await mixedPlay.click()
  await expect(nativeCaption).toHaveText(nativeCue.text)
  await expect(mixedPlay).toBeVisible()
  await expect(nativeCaption).toHaveCount(0)

  const nativeQueued = mixedPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  await mixedExport.getByRole('button', { name: 'Export saved video MP4' }).click()
  const nativeExportResponse = await nativeQueued
  expect(nativeExportResponse.status(), await nativeExportResponse.text()).toBe(202)
  const nativeExportRow = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: (await nativeExportResponse.json()).id,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    schedules: false,
    limit: 1,
    where: { id: { equals: nativeExportRow.jobId } },
  })
  await mixedExport.getByRole('button', { name: 'Refresh exports' }).click()
  const nativeLink = mixedExport.getByRole('link', { name: 'Download revision 9 MP4' })
  await expect(nativeLink).toBeVisible({ timeout: 20_000 })
  const nativeDownload = mixedPage.waitForEvent('download')
  await nativeLink.click()
  const nativeFile = (await (await nativeDownload).path())!
  const { stdout: nativeSrt } = await promisify(execFile)(resolveFfmpegBinary(), [
    '-v',
    'error',
    '-i',
    nativeFile,
    '-map',
    '0:s:0',
    '-f',
    'srt',
    'pipe:1',
  ])
  expect(nativeSrt.trim()).toBe('1\n00:00:01,100 --> 00:00:01,233\n' + nativeCue.text)
  const { stdout: nativePixels } = await promisify(execFile)(
    resolveFfmpegBinary(),
    [
      '-v',
      'error',
      '-i',
      nativeFile,
      '-map',
      '0:v:0',
      '-vf',
      'crop=2:2:(in_w-2)/2:(in_h-2)/2',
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
  expect(nativePixels.equals(hybridPixels)).toBe(true)
  const { stdout: nativePcm } = await promisify(execFile)(
    resolveFfmpegBinary(),
    ['-v', 'error', '-i', nativeFile, '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
    { encoding: 'buffer' },
  )
  expect(band(48_200, 49_400, 1000, nativePcm)).toBeLessThan(100)
  expect(band(53_200, 54_400, 1000, nativePcm)).toBeGreaterThan(2500)
  expect(band(53_200, 54_400, 2400, nativePcm)).toBeLessThan(100)

  await mixedPage.getByRole('button', { name: 'Undo last save' }).click()
  await expect(mixedPage.getByText('Saved revision 10.', { exact: true })).toBeVisible()
  expect((await (await context.request.get(nativeCaptionApi)).json()).captionTracks).toBeUndefined()
  await mixedPage.getByRole('button', { name: 'Redo last save' }).click()
  await expect(mixedPage.getByText('Saved revision 11.', { exact: true })).toBeVisible()
  await mixedPage.reload()
  await expect(mixedPage.getByRole('form', { name: 'Edit caption text' })).toBeVisible()
  await mixedPage.getByRole('button', { name: 'Remove selected caption' }).click()
  await expect(mixedPage.getByText('Saved revision 12.', { exact: true })).toBeVisible()
  expect((await (await context.request.get(nativeCaptionApi)).json()).sequences).toEqual(
    beforeNativeCaption.sequences,
  )
  await expect(nativeCaptionForm).toBeVisible()

  const legacy = await context.newPage()
  await legacy.goto(editorURL + '?project=' + recipe.id)
  await expect(legacy.getByLabel('Project title')).toHaveValue('Original still recipe')
  await legacy.getByRole('button', { name: 'Create timeline copy', exact: true }).click()
  const openCopy = legacy.getByRole('link', { name: 'Open timeline copy' })
  await expect(openCopy).toBeVisible()
  expect(new URL(legacy.url()).searchParams.get('project')).toBe(recipe.id)
  const convertedURL = new URL((await openCopy.getAttribute('href'))!, origin)
  expect(convertedURL.searchParams.get('project')).not.toBe(recipe.id)
  await openCopy.click()
  await expect(legacy.getByRole('heading', { name: 'Video Studio timeline preview' })).toBeVisible()
  await expect(legacy.getByLabel('Project title')).toHaveValue('Original still recipe')
  await expect(legacy.getByText('Blue still · Frame 0 · 6 frames')).toBeVisible()
  await expect(legacy.getByText('Second still · Frame 6 · 6 frames')).toBeVisible()
  await legacy.getByRole('button', { name: 'Open timeline preview' }).click()
  const captionPreview = legacy.getByRole('region', { name: 'Timeline preview' })
  const captionSlider = captionPreview.getByRole('slider', { name: 'Timeline frame' })
  const captionPicture = captionPreview.getByRole('img', { name: 'Timeline picture' })
  const visibleCue = captionPreview.getByRole('status', { name: 'Preview caption' })
  await expect(captionSlider).toBeEnabled()
  await expect(captionSlider).toHaveValue('0')
  await expect(visibleCue).toHaveCount(0)
  await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('1')
  await expect(visibleCue).toHaveText('Café intro')
  await expect(captionPicture).toHaveAttribute('data-cut', '0')
  const firstStill = await captionPreview.evaluate((region) => {
    const canvas = region.querySelector('canvas')!
    const source = region.querySelector('img')!
    const reference = document.createElement('canvas').getContext('2d')!
    reference.drawImage(source, 0, 0, 1, 1)
    const rgb = canvas
      .getContext('2d')!
      .getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
    return {
      picture: Array.from(rgb),
      source: Array.from(reference.getImageData(0, 0, 1, 1).data),
    }
  })
  expect(firstStill.picture[3]).toBe(255)
  for (let channel = 0; channel < 3; channel++)
    expect(Math.abs(firstStill.picture[channel] - firstStill.source[channel])).toBeLessThanOrEqual(
      2,
    )
  const captionImage = await captionPreview.locator('img').first().getAttribute('src')
  expect(await fetch(new URL(captionImage!, origin)).then((response) => response.status)).toBe(401)
  for (let i = 0; i < 3; i++) await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('4')
  await expect(visibleCue).toHaveText('Café intro')
  await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('5')
  await expect(visibleCue).toHaveCount(0)
  await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('6')
  await expect(visibleCue).toHaveCount(0)
  await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('7')
  await expect(captionPicture).toHaveAttribute('data-cut', '1')
  await expect(visibleCue).toHaveText('Second cue')
  await captionSlider.press('End')
  await expect(captionSlider).toHaveValue('11')
  await expect(visibleCue).toHaveCount(0)
  await captionSlider.press('ArrowLeft')
  await expect(captionSlider).toHaveValue('10')
  await expect(visibleCue).toHaveText('Second cue')
  await captionSlider.press('Home')
  await captionPreview.evaluate((region) => {
    const seen: string[] = []
    const observer = new MutationObserver(() => {
      const cue = region.querySelector('[aria-label="Preview caption"]')?.textContent
      if (cue && seen.at(-1) !== cue) {
        seen.push(cue)
        region.setAttribute('data-caption-playback', seen.join('|'))
      }
    })
    observer.observe(region, { childList: true, characterData: true, subtree: true })
    setTimeout(() => observer.disconnect(), 5000)
  })
  const playCaptions = captionPreview.getByRole('button', { name: 'Play timeline' })
  await playCaptions.click()
  await expect(captionPreview).toHaveAttribute('data-caption-playback', 'Café intro|Second cue')
  await expect(playCaptions).toBeVisible()
  await expect(visibleCue).toHaveCount(0)
  await captionPreview.getByRole('button', { name: 'Close timeline preview' }).click()
  await expect(captionPreview).toHaveCount(0)
  const captionApi =
    origin.origin +
    '/api/creator-studio/media-edits?format=video-project-v2&id=' +
    convertedURL.searchParams.get('project')
  const originalCopy = await (await context.request.get(captionApi)).json()
  const captionEditor = legacy.getByRole('form', { name: 'Edit caption text' })
  const captionField = captionEditor.getByLabel('Caption text', { exact: true })
  const saveCaption = captionEditor.getByRole('button', { name: 'Save caption' })
  await expect(captionField).toHaveValue('Café intro')
  await captionEditor.getByLabel('Select caption').selectOption({ index: 1 })
  await expect(captionField).toHaveValue('Second cue')
  await captionEditor.getByLabel('Select caption').selectOption({ index: 0 })

  const staleCaptionPage = await context.newPage()
  await staleCaptionPage.goto(convertedURL.href)
  const staleEditor = staleCaptionPage.getByRole('form', { name: 'Edit caption text' })
  await expect(staleEditor.getByLabel('Caption text', { exact: true })).toHaveValue('Café intro')
  const waitForCaptionWrite = (page: typeof legacy) =>
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.request().postDataJSON()?.action === 'caption.text',
    )

  await captionField.fill('<i>unsupported markup</i>')
  await saveCaption.click()
  await expect(captionEditor.getByRole('alert')).toContainText('plain caption text')
  expect((await (await context.request.get(captionApi)).json()).revision).toBe(1)
  await captionField.fill('Revised café intro')
  const captionSaved = waitForCaptionWrite(legacy)
  await saveCaption.click()
  const captionSaveResponse = await captionSaved
  expect(captionSaveResponse.status(), await captionSaveResponse.text()).toBe(200)
  const savedCaptionDocument = await captionSaveResponse.json()
  expect(savedCaptionDocument.revision).toBe(2)
  expect(savedCaptionDocument.media).toEqual(originalCopy.media)
  expect(savedCaptionDocument.sequences).toEqual(originalCopy.sequences)
  expect(savedCaptionDocument.captionTracks).toEqual([
    {
      ...originalCopy.captionTracks[0],
      cues: [
        { ...originalCopy.captionTracks[0].cues[0], text: 'Revised café intro' },
        originalCopy.captionTracks[0].cues[1],
      ],
    },
  ])
  await expect(legacy.getByText('Saved revision 2.', { exact: true })).toBeVisible()

  const staleCaptionWrite = waitForCaptionWrite(staleCaptionPage)
  await staleEditor.getByLabel('Caption text', { exact: true }).fill('A stale overwrite')
  await staleEditor.getByRole('button', { name: 'Save caption' }).click()
  expect((await staleCaptionWrite).status()).toBe(409)
  await expect(
    staleCaptionPage.getByText('This project was changed elsewhere.', { exact: false }),
  ).toBeVisible()
  await expect(staleEditor.getByLabel('Caption text', { exact: true })).toHaveValue(
    'A stale overwrite',
  )
  await staleCaptionPage.close()

  const auth = (await captionSaveResponse.request().headerValue('x-member-csrf'))!
  for (const operation of [
    { cueId: originalCopy.captionTracks[0].cues[0].id, text: '<i>unsupported markup</i>' },
    { cueId: originalCopy.captionTracks[0].cues[0].id, text: 'Attempt to retime', startFrame: 0 },
    { cueId: 'not-an-existing-cue', text: 'No new cue' },
  ]) {
    const rejected = await context.request.post(captionApi, {
      data: { action: 'caption.text', revision: 2, operation },
      headers: { Origin: origin.origin, 'x-member-csrf': auth },
    })
    expect(rejected.status(), await rejected.text()).toBe(400)
  }
  await legacy.reload()
  await expect(captionField).toHaveValue('Revised café intro')
  await legacy.getByRole('button', { name: 'Undo last save' }).click()
  await expect(legacy.getByText('Saved revision 3.', { exact: true })).toBeVisible()
  await expect(captionField).toHaveValue('Café intro')
  await legacy.getByRole('button', { name: 'Redo last save' }).click()
  await expect(legacy.getByText('Saved revision 4.', { exact: true })).toBeVisible()
  await expect(captionField).toHaveValue('Revised café intro')
  await legacy.getByRole('button', { name: 'Open timeline preview' }).click()
  await expect(captionSlider).toBeEnabled()
  await captionSlider.press('ArrowRight')
  await expect(visibleCue).toHaveText('Revised café intro')
  await captionPreview.getByRole('button', { name: 'Close timeline preview' }).click()

  const timedCue = savedCaptionDocument.captionTracks[0].cues[0]
  const timingEditor = legacy.getByRole('form', { name: 'Edit caption timing' })
  const startInput = timingEditor.getByLabel('Caption start frame', { exact: true })
  const endInput = timingEditor.getByLabel('Caption end frame (exclusive)', { exact: true })
  const saveTiming = timingEditor.getByRole('button', { name: 'Save timing' })
  await expect(startInput).toHaveValue('1')
  await expect(endInput).toHaveValue('5')
  await startInput.fill('2')
  await endInput.fill('8')
  await saveTiming.click()
  await expect(timingEditor.getByRole('alert')).toContainText('without overlapping')
  expect((await (await context.request.get(captionApi)).json()).revision).toBe(4)
  for (const operation of [
    { cueId: timedCue.id, startFrame: 2, endFrame: 8 },
    { cueId: timedCue.id, startFrame: 2, endFrame: 13 },
    { cueId: timedCue.id, startFrame: 2.5, endFrame: 6 },
    { cueId: timedCue.id, startFrame: 2, endFrame: 6, text: 'Not a text edit' },
  ]) {
    const rejected = await context.request.post(captionApi, {
      data: { action: 'caption.timing', revision: 4, operation },
      headers: { Origin: origin.origin, 'x-member-csrf': auth },
    })
    expect(rejected.status(), await rejected.text()).toBe(400)
  }

  await endInput.fill('6')
  const timingSaved = legacy.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'caption.timing',
  )
  await saveTiming.click()
  const timingResponse = await timingSaved
  expect(timingResponse.status(), await timingResponse.text()).toBe(200)
  const timedDocument = await timingResponse.json()
  expect(timedDocument.revision).toBe(5)
  expect(timedDocument.media).toEqual(savedCaptionDocument.media)
  expect(timedDocument.sequences).toEqual(savedCaptionDocument.sequences)
  expect(timedDocument.captionTracks).toEqual([
    {
      ...savedCaptionDocument.captionTracks[0],
      cues: [
        { ...timedCue, startFrame: 2, endFrame: 6 },
        savedCaptionDocument.captionTracks[0].cues[1],
      ],
    },
  ])
  await expect(legacy.getByText('Saved revision 5.', { exact: true })).toBeVisible()
  const sameTiming = { cueId: timedCue.id, startFrame: 2, endFrame: 6 }
  const staleTiming = await context.request.post(captionApi, {
    data: { action: 'caption.timing', revision: 4, operation: { ...sameTiming, startFrame: 3 } },
    headers: { Origin: origin.origin, 'x-member-csrf': auth },
  })
  expect(staleTiming.status()).toBe(409)
  const noTimingChange = await context.request.post(captionApi, {
    data: { action: 'caption.timing', revision: 5, operation: sameTiming },
    headers: { Origin: origin.origin, 'x-member-csrf': auth },
  })
  expect(noTimingChange.status(), await noTimingChange.text()).toBe(200)
  expect((await noTimingChange.json()).revision).toBe(5)
  await legacy.reload()
  await expect(startInput).toHaveValue('2')
  await expect(endInput).toHaveValue('6')
  await legacy.getByRole('button', { name: 'Undo last save' }).click()
  await expect(legacy.getByText('Saved revision 6.', { exact: true })).toBeVisible()
  await expect(startInput).toHaveValue('1')
  await expect(endInput).toHaveValue('5')
  await legacy.getByRole('button', { name: 'Redo last save' }).click()
  await expect(legacy.getByText('Saved revision 7.', { exact: true })).toBeVisible()
  await expect(startInput).toHaveValue('2')
  await expect(endInput).toHaveValue('6')
  await expect(captionField).toHaveValue('Revised café intro')

  await legacy.getByRole('button', { name: 'Open timeline preview' }).click()
  await expect(captionSlider).toBeEnabled()
  await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('1')
  await expect(visibleCue).toHaveCount(0)
  await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('2')
  await expect(visibleCue).toHaveText('Revised café intro')
  for (let i = 0; i < 3; i++) await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('5')
  await expect(visibleCue).toHaveText('Revised café intro')
  await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('6')
  await expect(visibleCue).toHaveCount(0)
  await captionSlider.press('ArrowRight')
  await expect(visibleCue).toHaveText('Second cue')
  await captionPreview.getByRole('button', { name: 'Close timeline preview' }).click()

  const addEditor = legacy.getByRole('form', { name: 'Add caption', exact: true })
  const addCaptionText = addEditor.getByLabel('New caption text', { exact: true })
  const addCaptionStart = addEditor.getByLabel('New caption start frame', { exact: true })
  const addCaptionEnd = addEditor.getByLabel('New caption end frame (exclusive)', { exact: true })
  const addCaptionButton = addEditor.getByRole('button', { name: 'Add caption', exact: true })
  const beforeAdd = await (await context.request.get(captionApi)).json()
  await expect(addCaptionStart).toHaveValue('0')
  await expect(addCaptionEnd).toHaveValue('2')
  await addCaptionText.fill('Bridge cue')
  await addCaptionStart.fill('5')
  await addCaptionEnd.fill('7')
  await addCaptionButton.click()
  await expect(addEditor.getByRole('alert')).toContainText('free caption range')
  expect((await (await context.request.get(captionApi)).json()).revision).toBe(7)

  const newCue = { startFrame: 6, endFrame: 7, text: 'Bridge cue' }
  for (const operation of [
    { ...newCue, startFrame: 5 },
    { ...newCue, startFrame: 11, endFrame: 13 },
    { ...newCue, cueId: beforeAdd.captionTracks[0].cues[0].id },
    { ...newCue, text: '<i>unsupported markup</i>' },
  ]) {
    const invalidAdd = await context.request.post(captionApi, {
      data: { action: 'caption.add', revision: 7, operation },
      headers: { Origin: origin.origin, 'x-member-csrf': auth },
    })
    expect(invalidAdd.status(), await invalidAdd.text()).toBe(400)
  }
  const staleAdd = await context.request.post(captionApi, {
    data: { action: 'caption.add', revision: 6, operation: newCue },
    headers: { Origin: origin.origin, 'x-member-csrf': auth },
  })
  expect(staleAdd.status()).toBe(409)

  await addCaptionStart.fill('6')
  const captionAdded = legacy.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'caption.add',
  )
  await addCaptionButton.click()
  const addResponse = await captionAdded
  expect(addResponse.status(), await addResponse.text()).toBe(200)
  const withNewCaption = await addResponse.json()
  const added = withNewCaption.captionTracks[0].cues[1]
  expect(withNewCaption.revision).toBe(8)
  expect(withNewCaption.media).toEqual(beforeAdd.media)
  expect(withNewCaption.sequences).toEqual(beforeAdd.sequences)
  expect(added).toMatchObject(newCue)
  expect(added.id).toMatch(/^[0-9a-f-]{36}$/)
  expect(withNewCaption.captionTracks[0].cues).toEqual([
    beforeAdd.captionTracks[0].cues[0],
    added,
    beforeAdd.captionTracks[0].cues[1],
  ])
  const duplicateAdd = await context.request.post(captionApi, {
    data: { action: 'caption.add', revision: 8, operation: newCue },
    headers: { Origin: origin.origin, 'x-member-csrf': auth },
  })
  expect(duplicateAdd.status()).toBe(400)
  await legacy.reload()
  const cueOptions = captionEditor.getByLabel('Select caption').locator('option')
  await expect(cueOptions).toHaveCount(3)
  await legacy.getByRole('button', { name: 'Undo last save' }).click()
  await expect(legacy.getByText('Saved revision 9.', { exact: true })).toBeVisible()
  await expect(cueOptions).toHaveCount(2)
  await legacy.getByRole('button', { name: 'Redo last save' }).click()
  await expect(legacy.getByText('Saved revision 10.', { exact: true })).toBeVisible()
  await expect(cueOptions).toHaveCount(3)
  await captionEditor.getByLabel('Select caption').selectOption({ index: 1 })
  await expect(captionField).toHaveValue('Bridge cue')
  await legacy.getByRole('button', { name: 'Open timeline preview' }).click()
  await expect(captionSlider).toBeEnabled()
  for (let i = 0; i < 5; i++) await captionSlider.press('ArrowRight')
  await expect(visibleCue).toHaveText('Revised café intro')
  await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('6')
  await expect(visibleCue).toHaveText('Bridge cue')
  await captionSlider.press('ArrowRight')
  await expect(visibleCue).toHaveText('Second cue')
  await captionPreview.getByRole('button', { name: 'Close timeline preview' }).click()

  async function exportCaptionRevision(revision: number) {
    const captionExport = legacy.getByRole('region', { name: 'Private still exports' })
    const captionQueued = legacy.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.request().postDataJSON()?.action === 'export',
    )
    await captionExport.getByRole('button', { name: 'Export saved still MP4' }).click()
    const captionResponse = await captionQueued
    expect(captionResponse.status(), await captionResponse.text()).toBe(202)
    const captionRow = await payload.findByID({
      collection: 'media-edit-exports',
      ...access,
      id: (await captionResponse.json()).id,
    })
    await runQueueOnce(payload, {
      queue: mediaEditQueue,
      schedules: false,
      limit: 1,
      where: { id: { equals: captionRow.jobId } },
    })
    await captionExport.getByRole('button', { name: 'Refresh exports' }).click()
    const captionLink = captionExport.getByRole('link', {
      name: 'Download revision ' + revision + ' MP4',
    })
    await expect(captionLink).toBeVisible({ timeout: 20_000 })
    const captionDownload = legacy.waitForEvent('download')
    await captionLink.click()
    const captionFile = (await (await captionDownload).path())!
    const { stdout: captionSrt } = await promisify(execFile)(resolveFfmpegBinary(), [
      '-v',
      'error',
      '-i',
      captionFile,
      '-map',
      '0:s:0',
      '-c:s',
      'srt',
      '-f',
      'srt',
      'pipe:1',
    ])
    expect(
      await fetch(new URL((await captionLink.getAttribute('href'))!, origin)).then((r) => r.status),
    ).toBe(401)
    return { captionFile, srt: captionSrt.trim() }
  }

  expect((await exportCaptionRevision(10)).srt).toBe(
    '1\n00:00:00,067 --> 00:00:00,200\nRevised café intro\n\n2\n00:00:00,200 --> 00:00:00,233\nBridge cue\n\n3\n00:00:00,233 --> 00:00:00,367\nSecond cue',
  )

  const removeCaption = (revision: number, operation: unknown, url = captionApi) =>
    context.request.post(url, {
      data: { action: 'caption.remove', revision, operation },
      headers: { Origin: origin.origin, 'x-member-csrf': auth },
    })
  expect((await removeCaption(9, { cueId: added.id })).status()).toBe(409)
  expect((await removeCaption(10, { cueId: 'unknown-caption' })).status()).toBe(400)
  expect((await removeCaption(10, { cueId: added.id, text: 'Unexpected' })).status()).toBe(400)
  expect((await (await context.request.get(captionApi)).json()).revision).toBe(10)

  const removeButton = captionEditor.getByRole('button', { name: 'Remove selected caption' })
  await captionField.fill('Unsaved wording')
  await expect(removeButton).toBeDisabled()
  await captionEditor.getByRole('button', { name: 'Discard caption edit' }).click()
  await expect(captionField).toHaveValue('Bridge cue')
  const removal = legacy.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'caption.remove',
  )
  await removeButton.press('Enter')
  const removalResponse = await removal
  expect(removalResponse.status(), await removalResponse.text()).toBe(200)
  const removed = await removalResponse.json()
  expect(removed.revision).toBe(11)
  expect(removed.captionTracks).toEqual(beforeAdd.captionTracks)
  expect(removed.origin).toEqual(withNewCaption.origin)
  expect(removed.sequences).toEqual(withNewCaption.sequences)
  expect(removed.media).toEqual(withNewCaption.media)
  expect((await removeCaption(11, { cueId: added.id })).status()).toBe(400)

  await legacy.reload()
  await expect(cueOptions).toHaveCount(2)
  expect((await (await context.request.get(captionApi)).json()).captionTracks).toEqual(
    removed.captionTracks,
  )
  await legacy.getByRole('button', { name: 'Open timeline preview' }).click()
  await expect(captionSlider).toBeEnabled()
  for (let i = 0; i < 5; i++) await captionSlider.press('ArrowRight')
  await expect(visibleCue).toHaveText('Revised café intro')
  await captionSlider.press('ArrowRight')
  await expect(captionSlider).toHaveValue('6')
  await expect(visibleCue).toHaveCount(0)
  await captionSlider.press('ArrowRight')
  await expect(visibleCue).toHaveText('Second cue')
  await captionPreview.getByRole('button', { name: 'Close timeline preview' }).click()

  await legacy.getByRole('button', { name: 'Undo last save' }).click()
  await expect(legacy.getByText('Saved revision 12.', { exact: true })).toBeVisible()
  await expect(cueOptions).toHaveCount(3)
  expect((await (await context.request.get(captionApi)).json()).captionTracks).toEqual(
    withNewCaption.captionTracks,
  )
  await legacy.getByRole('button', { name: 'Redo last save' }).click()
  await expect(legacy.getByText('Saved revision 13.', { exact: true })).toBeVisible()
  await expect(cueOptions).toHaveCount(2)
  expect((await (await context.request.get(captionApi)).json()).captionTracks).toEqual(
    removed.captionTracks,
  )

  const { captionFile, srt: afterRemovalSrt } = await exportCaptionRevision(13)
  expect(afterRemovalSrt).toBe(
    '1\n00:00:00,067 --> 00:00:00,200\nRevised café intro\n\n2\n00:00:00,233 --> 00:00:00,367\nSecond cue',
  )
  const { stdout: captionEvidence } = await promisify(execFile)(resolveFfprobeBinary(), [
    '-v',
    'error',
    '-count_frames',
    '-show_chapters',
    '-show_entries',
    'stream=codec_type,codec_name,nb_read_frames:stream_tags=language:chapter=start_time:chapter_tags=title',
    '-of',
    'json',
    captionFile,
  ])
  const { streams: captionStreams, chapters: captionChapters } = JSON.parse(captionEvidence)
  expect(
    captionStreams.filter((stream: { codec_type: string }) => stream.codec_type !== 'data'),
  ).toEqual([
    expect.objectContaining({ codec_type: 'video', codec_name: 'h264', nb_read_frames: '12' }),
    expect.objectContaining({
      codec_type: 'subtitle',
      codec_name: 'mov_text',
      tags: { language: 'eng' },
    }),
  ])
  expect(captionChapters).toEqual([
    { start_time: '0.000000', tags: { title: 'Intro' } },
    { start_time: '0.200000', tags: { title: 'Next still' } },
  ])
  const originalRecipeAfter = await context.request.get(
    origin.origin + '/api/creator-studio/media-edits?id=' + recipe.id,
  )
  expect(originalRecipeAfter.status()).toBe(200)
  const originalRecipeView = await originalRecipeAfter.json()
  expect(originalRecipeView.revision).toBe(recipe.revision)
  expect(originalRecipeView.recipe.captions).toEqual(recipe.recipe.captions)
  const originalAgain = await context.newPage()
  await originalAgain.goto(editorURL + '?project=' + recipe.id)
  await expect(originalAgain.getByLabel('Project title')).toHaveValue('Original still recipe')
  await expect(
    originalAgain.getByRole('heading', { name: 'Media editor', exact: true }),
  ).toBeVisible()

  const unsupportedCaptionRecipe = await createEditProject(
    payload,
    { siteId: site.id, memberId: member.id },
    {
      ...editStart(),
      title: 'Caption span no longer fits picture',
      clips: assets.map((id) => newClip(id, 0.2)),
      captions: [{ start: 0.033, end: 0.167, text: 'Keep the original cue' }],
    },
  )
  await originalAgain.goto(editorURL + '?project=' + unsupportedCaptionRecipe.id)
  await originalAgain.getByRole('button', { name: 'Create timeline copy', exact: true }).click()
  const openOneCueCopy = originalAgain.getByRole('link', { name: 'Open timeline copy' })
  const oneCueProjectId = new URL(
    (await openOneCueCopy.getAttribute('href'))!,
    origin,
  ).searchParams.get('project')
  expect(oneCueProjectId).toBeTruthy()
  expect(oneCueProjectId).not.toBe(unsupportedCaptionRecipe.id)
  await openOneCueCopy.click()
  const oneCueAPI =
    origin.origin + '/api/creator-studio/media-edits?format=video-project-v2&id=' + oneCueProjectId
  const oneCueRead = await context.request.get(oneCueAPI)
  expect(oneCueRead.status(), await oneCueRead.text()).toBe(200)
  const oneCueProject = await oneCueRead.json()
  const oneCue = { cueId: oneCueProject.captionTracks[0].cues[0].id }
  await expect(
    originalAgain.getByRole('button', { name: 'Remove selected caption' }),
  ).toBeDisabled()
  expect((await removeCaption(1, oneCue, oneCueAPI)).status()).toBe(400)
  expect((await (await context.request.get(oneCueAPI)).json()).revision).toBe(1)
  const lastStill = originalAgain
    .getByRole('listitem')
    .filter({ hasText: 'Second still · Frame 6' })
  await lastStill.getByLabel('Start frame').fill('7')
  await lastStill.getByRole('button', { name: 'Move clip' }).click()
  await expect(originalAgain.getByText('Second still · Frame 7 · 6 frames')).toBeVisible()
  await originalAgain.getByRole('button', { name: 'Save timeline' }).click()
  await expect(originalAgain.getByText('Saved revision 2.', { exact: true })).toBeVisible()
  await expect(originalAgain.getByRole('button', { name: 'Open timeline preview' })).toHaveCount(0)
  await expect(
    originalAgain.getByText('The timeline preview doesn’t support this caption layout.'),
  ).toBeVisible()
  expect((await removeCaption(2, oneCue, oneCueAPI)).status()).toBe(409)
  expect((await (await context.request.get(oneCueAPI)).json()).revision).toBe(2)
  const unsupportedCaptions = originalAgain.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  await originalAgain.getByRole('button', { name: 'Export saved still MP4' }).click()
  const deniedCaptions = await unsupportedCaptions
  expect(deniedCaptions.status(), await deniedCaptions.text()).toBe(409)
  await expect(
    originalAgain.getByText('Only the original plain-text caption span', { exact: false }),
  ).toBeVisible()
  await expect(originalAgain.getByRole('link', { name: /Download revision/ })).toHaveCount(0)

  const stillSound = await context.newPage()
  await stillSound.addInitScript(() => {
    // Observe the real Web Audio graph in Chromium; don't replace the output
    // or inject audio. The analyser taps the exact node connected to speakers.
    const connect = AudioBufferSourceNode.prototype.connect
    let lastTimer: ReturnType<typeof setInterval> | undefined
    AudioBufferSourceNode.prototype.connect = function (...args: unknown[]) {
      const result = Reflect.apply(connect, this, args)
      if (args[0] !== this.context.destination) return result
      const analyser = this.context.createAnalyser()
      analyser.fftSize = 512
      Reflect.apply(connect, this, [analyser])
      const samples = new Float32Array(analyser.fftSize)
      const measurements = document.documentElement
      clearInterval(lastTimer)
      const timer = setInterval(() => {
        if (this.context.state === 'closed') {
          clearInterval(timer)
          return
        }
        const region = document.querySelector('section[aria-label="Timeline preview"]')
        const frame = Number(region?.querySelector('input')?.value)
        const cut = region?.querySelector('canvas')?.dataset.cut
        analyser.getFloatTimeDomainData(samples)
        let sin = 0
        let cos = 0
        for (let i = 0; i < samples.length; i++) {
          const phase = (2 * Math.PI * 2400 * i) / this.context.sampleRate
          sin += samples[i] * Math.sin(phase)
          cos += samples[i] * Math.cos(phase)
        }
        const strength = (2 * Math.hypot(sin, cos)) / samples.length
        measurements.dataset.soundtrackStrength = String(strength)
        const hits = (measurements.dataset.soundtrackHits ?? '').split(',')
        const hit =
          frame >= 1 && frame <= 3 && strength < 0.005
            ? 'before'
            : frame >= 6 && frame <= 8 && cut === undefined && strength > 0.1
              ? 'over-gap'
              : frame >= 10 && frame <= 12 && cut === '0' && strength > 0.1
                ? 'over-still'
                : frame >= 15 && frame <= 28 && strength < 0.005
                  ? 'after'
                  : ''
        if (hit && !hits.includes(hit))
          measurements.dataset.soundtrackHits = [...hits, hit].join(',')
      }, 5)
      lastTimer = timer
      return result
    } as typeof connect
  })
  await stillSound.goto(editorURL + '?format=video-project-v2')
  await stillSound.getByLabel('Project title').fill('Still picture with independent WAV')
  await stillSound.getByRole('button', { name: 'Create timeline' }).click()
  await stillSound.getByLabel('Your images').selectOption({ label: 'Blue still' })
  await stillSound.getByRole('button', { name: 'Add image to timeline' }).click()
  await stillSound.getByRole('button', { name: 'Save timeline' }).click()
  await expect(stillSound.getByText('Saved revision 2.', { exact: true })).toBeVisible()
  const stillAudioPicture = stillSound
    .getByRole('listitem')
    .filter({ hasText: 'Blue still · Frame 0' })
  await stillAudioPicture.getByLabel('Start frame').fill('9')
  await stillAudioPicture.getByRole('button', { name: 'Move clip' }).click()
  await stillSound.getByRole('button', { name: 'Save timeline' }).click()
  await expect(stillSound.getByText('Saved revision 3.', { exact: true })).toBeVisible()
  const stillSoundForm = stillSound.getByRole('form', { name: 'Add soundtrack' })
  await stillSoundForm
    .getByLabel('Soundtrack WAV')
    .selectOption({ label: 'Independent test soundtrack' })
  await stillSoundForm.getByLabel('Soundtrack start frame').fill('5')
  await stillSoundForm.getByRole('button', { name: 'Check and add soundtrack' }).click()
  await expect(stillSound.getByText('Saved revision 4.', { exact: true })).toBeVisible()
  await stillSound.reload()
  const openSoundPreview = stillSound.getByRole('button', { name: 'Open timeline preview' })
  await openSoundPreview.click()
  const stillPreview = stillSound.getByRole('region', { name: 'Timeline preview' })
  const playStillSound = stillPreview.getByRole('button', { name: 'Play timeline' })
  const pauseStillSound = stillPreview.getByRole('button', { name: 'Pause timeline' })
  const stillSoundSlider = stillPreview.getByRole('slider', { name: 'Timeline frame' })
  const probe = stillSound.locator('html')
  await expect(playStillSound).toBeEnabled()
  await playStillSound.click()
  await expect(probe).toHaveAttribute('data-soundtrack-hits', ',before,over-gap,over-still,after')
  await expect(playStillSound).toBeVisible()
  await expect(stillSoundSlider).toHaveValue('38')
  await stillSoundSlider.press('Home')
  for (let i = 0; i < 6; i++) await stillSoundSlider.press('ArrowRight')
  await playStillSound.click()
  await stillSound.waitForFunction(
    () => Number(document.documentElement.dataset.soundtrackStrength) > 0.1,
    undefined,
    { polling: 5 },
  )
  await pauseStillSound.click()
  await expect(playStillSound).toBeVisible()
  await stillSound.waitForFunction(
    () => Number(document.documentElement.dataset.soundtrackStrength) < 0.005,
    undefined,
    { polling: 5 },
  )
  await stillSoundSlider.press('End')
  await expect(stillSoundSlider).toHaveValue('38')
  await playStillSound.click()
  await expect(playStillSound).toBeVisible()
  expect(Number(await probe.getAttribute('data-soundtrack-strength'))).toBeLessThan(0.005)
  await stillPreview.getByRole('button', { name: 'Close timeline preview' }).click()
  const protectedWav = new URL('/api/creator-studio/media-edits?asset=' + soundtrackId, origin)
  expect(await fetch(protectedWav).then((response) => response.status)).toBe(401)
  // Simulate an authenticated response that no longer matches the saved asset.
  // A real authenticated play was already proved above.
  await stillSound.route(protectedWav.href, async (route) => {
    const response = await route.fetch()
    const altered = await response.body()
    altered[altered.length - 1] ^= 1
    await route.fulfill({ response, body: altered })
  })
  await openSoundPreview.click()
  await expect(stillPreview.getByRole('alert')).toContainText('no longer matches')
  await expect(playStillSound).toBeDisabled()
  await stillPreview.getByRole('button', { name: 'Close timeline preview' }).click()
  await stillSound.unroute(protectedWav.href)
  const stillSoundQueue = stillSound.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  const stillSoundExports = stillSound.getByRole('region', { name: 'Private video export' })
  await stillSoundExports.getByRole('button', { name: 'Export saved video MP4' }).click()
  const stillSoundResponse = await stillSoundQueue
  expect(stillSoundResponse.status(), await stillSoundResponse.text()).toBe(202)
  const stillSoundRow = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: (await stillSoundResponse.json()).id,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    schedules: false,
    limit: 1,
    where: { id: { equals: stillSoundRow.jobId } },
  })
  await stillSoundExports.getByRole('button', { name: 'Refresh exports' }).click()
  const stillSoundDownload = stillSound.waitForEvent('download')
  await stillSoundExports.getByRole('link', { name: 'Download revision 4 MP4' }).click()
  const stillSoundFile = (await (await stillSoundDownload).path())!
  const { stdout: stillSoundPcm } = await promisify(execFile)(
    resolveFfmpegBinary(),
    ['-v', 'error', '-i', stillSoundFile, '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
    { encoding: 'buffer' },
  )
  expect(band(1000, 6000, 2400, stillSoundPcm)).toBeLessThan(50)
  expect(band(10_000, 18_000, 2400, stillSoundPcm)).toBeGreaterThan(5000)
  expect(band(23_000, 30_000, 2400, stillSoundPcm)).toBeLessThan(50)

  const cameraMixPage = await context.newPage()
  await cameraMixPage.addInitScript(() => {
    const connect = GainNode.prototype.connect
    const graphs = new WeakMap<BaseAudioContext, AnalyserNode>()
    GainNode.prototype.connect = function (...args: unknown[]) {
      const result = Reflect.apply(connect, this, args)
      if (args[0] !== this.context.destination) return result
      let graph = graphs.get(this.context)
      if (!graph) {
        graph = this.context.createAnalyser()
        graph.fftSize = 512
        graphs.set(this.context, graph)
        const analyser = graph
        const samples = new Float32Array(analyser.fftSize)
        const html = document.documentElement
        const observe = setInterval(() => {
          if (this.context.state === 'closed') {
            clearInterval(observe)
            return
          }
          const region = document.querySelector('section[aria-label="Timeline preview"]')
          const frame = Number(region?.querySelector('input')?.value)
          const canvas = region?.querySelector('canvas')
          const cut = canvas?.dataset.cut
          const video = region?.querySelector('video')
          const pictureAligned =
            video && !video.paused && Math.abs(video.currentTime * 30 - frame) <= 3
          analyser.getFloatTimeDomainData(samples)
          const tones = [1000, 2400].map((hz) => {
            let s = 0
            let c = 0
            for (let j = 0; j < samples.length; j++) {
              const phase = (2 * Math.PI * hz * j) / this.context.sampleRate
              s += samples[j] * Math.sin(phase)
              c += samples[j] * Math.cos(phase)
            }
            return (2 * Math.hypot(s, c)) / samples.length
          })
          html.dataset.cameraMixTones = tones.join(',')
          const [camera, wav] = tones
          const point =
            frame >= 3 && frame <= 4 && cut === undefined && camera < 0.008 && wav > 0.035
              ? 'bed'
              : frame >= 7 &&
                  frame <= 9 &&
                  cut === '0' &&
                  pictureAligned &&
                  camera > 0.025 &&
                  wav > 0.035
                ? 'mix'
                : frame >= 12 && frame <= 15 && cut === '0' && camera > 0.025 && wav < 0.008
                  ? 'camera'
                  : ''
          const previous = (html.dataset.cameraMixWitness ?? '').split(',')
          if (point && !previous.includes(point))
            html.dataset.cameraMixWitness = [...previous, point].join(',')
        }, 5)
      }
      Reflect.apply(connect, this, [graph])
      return result
    } as typeof connect
  })
  await cameraMixPage.goto(editorURL + '?format=video-project-v2')
  await cameraMixPage.getByLabel('Project title').fill('Single moving camera cut with soundtrack')
  await cameraMixPage.getByRole('button', { name: 'Create timeline' }).click()
  await cameraMixPage
    .getByLabel('Your MP4 videos')
    .selectOption({ label: 'Private camera with sound' })
  await cameraMixPage.getByRole('button', { name: 'Check and add video' }).click()
  await expect(cameraMixPage.getByText('Saved revision 2.', { exact: true })).toBeVisible()
  const cameraTrim = cameraMixPage.getByRole('form', { name: 'Trim video' })
  for (const [edge, count, revision] of [
    ['head', '5', '3'],
    ['tail', '7', '4'],
  ]) {
    await cameraTrim.getByLabel('Trim from').selectOption(edge)
    await cameraTrim.getByLabel('Frames to remove').fill(count)
    await cameraTrim.getByRole('button', { name: 'Check, trim and save video' }).click()
    await expect(
      cameraMixPage.getByText('Saved revision ' + revision + '.', { exact: true }),
    ).toBeVisible()
  }
  await expect(
    cameraMixPage.getByText('Private camera with sound · Frame 5 · 12 frames'),
  ).toBeVisible()
  const cameraWav = cameraMixPage.getByRole('form', { name: 'Add soundtrack' })
  await cameraWav
    .getByLabel('Soundtrack WAV')
    .selectOption({ label: 'Independent test soundtrack' })
  await cameraWav.getByLabel('Soundtrack start frame').fill('2')
  await cameraWav.getByRole('button', { name: 'Check and add soundtrack' }).click()
  await expect(cameraMixPage.getByText('Saved revision 5.', { exact: true })).toBeVisible()
  await cameraMixPage.reload()
  const openCameraMix = cameraMixPage.getByRole('button', { name: 'Open timeline preview' })
  await openCameraMix.click()
  const cameraRegion = cameraMixPage.getByRole('region', { name: 'Timeline preview' })
  const playCamera = cameraRegion.getByRole('button', { name: 'Play timeline' })
  const pauseCamera = cameraRegion.getByRole('button', { name: 'Pause timeline' })
  const cameraSlider = cameraRegion.getByRole('slider', { name: 'Timeline frame' })
  const cameraProbe = cameraMixPage.locator('html')
  await expect(playCamera).toBeEnabled()
  expect(
    await cameraRegion.locator('video').evaluate((video: HTMLVideoElement) => video.muted),
  ).toBe(true)
  await playCamera.click()
  await expect(cameraProbe).toHaveAttribute('data-camera-mix-witness', ',bed,mix,camera')
  await expect(playCamera).toBeVisible()
  await expect(cameraSlider).toHaveValue('16')
  await expect(cameraRegion.getByRole('alert')).toHaveCount(0)
  await cameraSlider.press('Home')
  await playCamera.click()
  await cameraMixPage.waitForFunction(
    () => Number(document.documentElement.dataset.cameraMixTones?.split(',')[1]) > 0.035,
  )
  await pauseCamera.click()
  await expect(playCamera).toBeVisible()
  await cameraMixPage.waitForFunction(() =>
    document.documentElement.dataset.cameraMixTones?.split(',').every((v) => Number(v) < 0.008),
  )
  await cameraRegion.getByRole('button', { name: 'Close timeline preview' }).click()
  const cameraAPI = new URL('/api/creator-studio/media-edits', origin)
  const cameraID = new URL(cameraMixPage.url()).searchParams.get('project')!
  const cameraDoc = await (
    await context.request.get(cameraAPI.href + '?format=video-project-v2&id=' + cameraID)
  ).json()
  cameraAPI.searchParams.set(
    'asset',
    cameraDoc.media.find((asset: { kind: string }) => asset.kind === 'video').assetId,
  )
  expect(await fetch(cameraAPI).then((response) => response.status)).toBe(401)
  await cameraMixPage.route(cameraAPI.href, (route) => route.fulfill({ status: 403 }))
  await openCameraMix.click()
  await expect(cameraRegion.getByRole('alert')).toContainText(
    'could not verify both picture and camera sound',
  )
  await expect(playCamera).toBeDisabled()
  await cameraRegion.getByRole('button', { name: 'Close timeline preview' }).click()
  await cameraMixPage.unroute(cameraAPI.href)

  const cameraMixQueue = cameraMixPage.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  const cameraMixExports = cameraMixPage.getByRole('region', { name: 'Private video export' })
  await cameraMixExports.getByRole('button', { name: 'Export saved video MP4' }).click()
  const cameraMixResponse = await cameraMixQueue
  expect(cameraMixResponse.status(), await cameraMixResponse.text()).toBe(202)
  const cameraJob = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: (await cameraMixResponse.json()).id,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    schedules: false,
    limit: 1,
    where: { id: { equals: cameraJob.jobId } },
  })
  await cameraMixExports.getByRole('button', { name: 'Refresh exports' }).click()
  const cameraMixDownload = cameraMixPage.waitForEvent('download')
  await cameraMixExports.getByRole('link', { name: 'Download revision 5 MP4' }).click()
  const cameraMixFile = (await (await cameraMixDownload).path())!
  const { stdout: cameraMixPcm } = await promisify(execFile)(
    resolveFfmpegBinary(),
    ['-v', 'error', '-i', cameraMixFile, '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
    { encoding: 'buffer' },
  )
  expect(band(5100, 7000, 2400, cameraMixPcm)).toBeGreaterThan(2200)
  expect(band(5100, 7000, 1000, cameraMixPcm)).toBeLessThan(100)
  expect(band(11600, 14500, 2400, cameraMixPcm)).toBeGreaterThan(2200)
  expect(band(11600, 14500, 1000, cameraMixPcm)).toBeGreaterThan(1300)
  expect(band(20000, 24500, 2400, cameraMixPcm)).toBeLessThan(100)
  expect(band(20000, 24500, 1000, cameraMixPcm)).toBeGreaterThan(1300)

  const anonymous = await browser.newPage()
  await anonymous.route(/^https?:/, (route) =>
    new URL(route.request().url()).origin === origin.origin ? route.continue() : route.abort(),
  )
  await anonymous.goto(saved.href)
  await expect(anonymous.getByText('Sign in with an account', { exact: false })).toBeVisible()
  await expect(anonymous.getByLabel('Sequence name')).toHaveCount(0)
  expect(
    (await anonymous.request.get(projectAPI + '&exportDownload=' + queuedExport.id)).status(),
  ).toBe(401)
  expect((await anonymous.request.get(new URL(previewSource, origin).href)).status()).toBe(401)
  const movingHref = await movingLink.getAttribute('href')
  expect(movingHref).toBeTruthy()
  expect((await anonymous.request.get(new URL(movingHref!, origin).href)).status()).toBe(401)
  console.log(
    'PASS opt-in v2 create, still placement/move/split, overlap rejection, explicit journaled save, mixed save, undo/redo, reopen, stale conflict, private still MP4 export/download, verified CFR MP4 placement, split, trim, slip, single-clip playback, audio preservation, two-clip browser playback and worker export with picture and sound gaps, private mixed still/MP4 playback and worker export, opt-in recipe copy with keyboard-seek captions, revision-checked caption text, timing, creation and removal, undo/redo and selectable export with chapters, independent soundtrack placement and mixing, Chromium still soundtrack playback across an audio-only gap, pause and private checksum failure, one- and two-cut camera/soundtrack preview and worker parity, continuous title/footage soundtrack, native selectable captions on moving footage, and signed-out denial',
  )
} finally {
  await browser?.close()
  await payload.destroy()
}
// Payload/FFmpeg may leave idle worker timers; by here every assertion and cleanup completed.
process.exit(0)
