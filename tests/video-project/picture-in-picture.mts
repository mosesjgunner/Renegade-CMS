import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { chromium, request, expect } from '@playwright/test'
import { getPayload } from 'payload'
import config from '../../src/payload.config'
import { resolveFfmpegBinary } from '../../src/modules/media/ffmpeg'
import { uploadPrivateStudioFile } from '../../src/modules/creator-studio/studio-upload'
import { runQueueOnce } from '../../src/modules/operations/job-runner'
import { mediaEditQueue } from '../../src/modules/creator-studio/media-edit-recipe'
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
let http: Awaited<ReturnType<typeof request.newContext>> | undefined
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
const directory = await mkdtemp(join(tmpdir(), 'pip-acceptance-'))
try {
  const handle = 'video-pip-acceptance-' + randomUUID().slice(0, 8)
  const site = await payload.create({
    collection: 'sites',
    ...access,
    data: {
      name: 'Picture-in-picture Acceptance',
      slug: handle,
      lifecycle: 'active',
      visibility: 'public',
      communityRegistrationPolicy: 'invite',
      commentReactionCodes: ['thumbs_up'],
      creatorPolicy: {
        enabled: true,
        selfServiceSpaces: true,
        quotas: { bytes: 10_000_000, uploadCount: 4, exportJobs: 2, processingMinutes: 1 },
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
  const exec = promisify(execFile)
  const rate = { num: 30, den: 1 }
  const media = []
  for (const [label, w, h, firstColor, lastColor] of [
    ['base', 160, 96, 'red', 'blue'],
    ['inset', 80, 48, 'lime', 'yellow'],
  ] as const) {
    const location = join(directory, `${label}.mp4`)
    await exec(resolveFfmpegBinary(), [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=${firstColor}:s=${w}x${h}:r=30:d=0.8`,
      '-vf',
      `drawbox=x=0:y=0:w=iw:h=ih:c=${lastColor}:t=fill:enable='gte(n,12)',scale=in_color_matrix=bt601:out_color_matrix=bt709,setsar=1,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709`,
      '-an',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-bf',
      '2',
      '-g',
      '8',
      '-pix_fmt',
      'yuv420p',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-color_range',
      'tv',
      '-movflags',
      '+faststart',
      location,
    ])
    const uploaded = await uploadPrivateStudioFile(
      payload,
      { siteId: site.id, memberId: member.id },
      new Request(origin.origin + '/upload?title=' + label + '&alt=' + label, {
        method: 'POST',
        headers: { 'content-type': 'video/mp4' },
        body: new Uint8Array(await readFile(location)),
      }),
    )
    media.push({
      mediaId: label,
      assetId: uploaded.id,
      kind: 'video',
      width: w,
      height: h,
      durationFrames: 24,
      sourceRate: rate,
      sourceTimebase: { kind: 'cfr', nominalRate: rate },
    })
  }
  const issued = await issueMagicLink(payload as never, email)
  const session = await consumeMagicLink(payload as never, issued.token!)
  const csrf = randomUUID()
  http = await request.newContext({
    baseURL: origin.origin,
    extraHTTPHeaders: {
      Origin: origin.origin,
      'x-member-csrf': csrf,
      Cookie: `renegade-member=${session!.sessionToken}; renegade-member-csrf=${csrf}`,
    },
  })
  const endpoint = '/api/creator-studio/media-edits?format=video-project-v2'
  const canvas = { width: 160, height: 96, rate }
  const document = {
    schema: 'renegade.videoProject',
    schemaVersion: 2,
    title: 'Two moving pictures',
    activeSequenceId: 'main',
    media,
    renderPresets: [{ id: 'native', name: 'Native', container: 'mp4', ...canvas }],
    sequences: [
      {
        id: 'main',
        name: 'Main',
        durationFrames: 24,
        ...canvas,
        tracks: [
          {
            id: 'picture',
            kind: 'video',
            clips: [
              {
                id: 'camera-base',
                timelineStartFrame: 0,
                durationFrames: 24,
                mediaRef: { mediaId: 'base', sourceInFrame: 0, sourceOutFrame: 24 },
              },
            ],
          },
          {
            id: 'picture-in-picture',
            kind: 'video',
            clips: [
              {
                id: 'camera-inset',
                timelineStartFrame: 5,
                durationFrames: 12,
                mediaRef: { mediaId: 'inset', sourceInFrame: 3, sourceOutFrame: 15 },
                transform: {
                  anchorXHundredthsPx: 0,
                  anchorYHundredthsPx: 0,
                  positionXHundredthsPx: 9600,
                  positionYHundredthsPx: 1600,
                  scaleXTenThousandths: 5000,
                  scaleYTenThousandths: 5000,
                  opacityTenThousandths: 10000,
                  rotationHundredthsDeg: 0,
                },
              },
            ],
          },
        ],
      },
    ],
  }
  const created = await http.post(endpoint, { data: { action: 'create', document } })
  expect(created.status(), await created.text()).toBe(201)
  const saved = await created.json()
  expect(
    saved.media.every((item: { checksum?: string }) =>
      /^sha256:[a-f0-9]{64}$/.test(item.checksum ?? ''),
    ),
  ).toBe(true)
  const project = endpoint + '&id=' + saved.id
  const reopen = await http.get(project)
  expect(reopen.status()).toBe(200)
  expect((await reopen.json()).sequences).toEqual(saved.sequences)
  const refuse = await http.post(project, {
    data: { action: 'export', revision: 2, profile: 'native-still-v2' },
  })
  expect(refuse.status(), await refuse.text()).toBe(409)
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  })
  const context = await browser.newContext()
  await context.addCookies([
    { name: 'renegade-member', value: session!.sessionToken, url: origin.origin, httpOnly: true },
    { name: 'renegade-member-csrf', value: csrf, url: origin.origin },
  ])
  await context.route(/^https?:/, (route) =>
    new URL(route.request().url()).origin === origin.origin ? route.continue() : route.abort(),
  )
  const page = await context.newPage()
  await page.goto(origin.origin + '/studio/media-edit?format=video-project-v2&project=' + saved.id)
  const panel = page.getByRole('region', { name: 'Private video export' })
  await expect(
    panel.getByText('Export the saved base and inset together as a private MP4.'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open timeline preview' })).toHaveCount(0)
  const preflight = (revision: number, extra: object = {}) =>
    http!.post(project, {
      data: { action: 'picture-in-picture.preflight', revision, ...extra },
    })
  expect((await preflight(2)).status()).toBe(409)
  expect((await preflight(1, { assetId: media[1].assetId })).status()).toBe(409)
  const noCsrf = await http.post(project, {
    data: { action: 'picture-in-picture.preflight', revision: 1 },
    headers: { 'x-member-csrf': 'wrong' },
  })
  expect(noCsrf.status()).toBe(403)
  const otherEmail = 'other-' + email
  const other = await payload.create({
    collection: 'members',
    ...access,
    data: { email: otherEmail, displayName: 'Other creator', status: 'active' },
  })
  await payload.create({
    collection: 'member-site-roles',
    ...access,
    data: {
      site: site.id,
      member: other.id,
      role: 'contributor',
      creatorCapabilities: ['media.edit-own'],
    },
  })
  const otherIssued = await issueMagicLink(payload as never, otherEmail)
  const otherSession = await consumeMagicLink(payload as never, otherIssued.token!)
  const otherHttp = await request.newContext({
    baseURL: origin.origin,
    extraHTTPHeaders: {
      Origin: origin.origin,
      'x-member-csrf': csrf,
      Cookie: `renegade-member=${otherSession!.sessionToken}; renegade-member-csrf=${csrf}`,
    },
  })
  try {
    const denied = await otherHttp.post(project, {
      data: { action: 'picture-in-picture.preflight', revision: 1 },
    })
    expect(denied.status(), await denied.text()).toBe(404)
    expect(await denied.text()).not.toContain(saved.media[1].assetId)
  } finally {
    await otherHttp.dispose()
  }
  const opening = page.getByRole('button', { name: 'Open two-layer preview' })
  const preflightResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().includes('/api/creator-studio/media-edits?') &&
      response.request().postDataJSON()?.action === 'picture-in-picture.preflight',
  )
  await opening.click()
  const indexed = await preflightResponse
  expect(indexed.status(), await indexed.text()).toBe(200)
  expect(indexed.headers()['cache-control']).toContain('no-store')
  const index = await indexed.json()
  expect(index.revision).toBe(1)
  expect(index.base.checksum).toBe(saved.media[0].checksum)
  expect(index.inset.checksum).toBe(saved.media[1].checksum)
  for (const source of [index.base, index.inset]) {
    expect(source.packets).toHaveLength(24)
    expect(source.packets[0]).toMatchObject({ frame: 0, key: true })
    expect(
      source.packets.some(
        (packet: { frame: number }, i: number) =>
          i > 0 && packet.frame < source.packets[i - 1].frame,
      ),
    ).toBe(true)
  }
  const preview = page.getByRole('region', { name: 'Picture-in-picture preview' })
  const play = preview.getByRole('button', { name: 'Play two-layer preview' })
  const slider = preview.getByRole('slider', { name: 'Two-layer timeline frame' })
  const pictureCanvas = preview.getByRole('img', { name: 'Two-layer timeline picture' })
  await expect(play).toBeEnabled({ timeout: 20_000 })
  await expect(pictureCanvas).toHaveAttribute('data-frame', '0')
  const previewPixels: number[][][] = []
  for (let f = 0; f < 24; f++) {
    if (f) await slider.press('ArrowRight')
    await expect(pictureCanvas).toHaveAttribute('data-frame', String(f))
    await expect(pictureCanvas).toHaveAttribute(
      'data-layers',
      f >= 5 && f < 17 ? 'base inset' : 'base',
    )
    previewPixels.push(
      await pictureCanvas.evaluate((element: HTMLCanvasElement) => {
        const ctx = element.getContext('2d')!
        return [
          [20, 40],
          [114, 28],
        ].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)])
      }),
    )
  }
  await slider.press('Home')
  await pictureCanvas.evaluate((element) => {
    const seen: string[] = []
    const observer = new MutationObserver(() => {
      const frame = (element as HTMLCanvasElement).dataset.frame
      const layers = (element as HTMLCanvasElement).dataset.layers
      const stage =
        Number(frame) >= 1 && Number(frame) < 5 && layers === 'base'
          ? 'before'
          : Number(frame) >= 5 && Number(frame) < 17 && layers === 'base inset'
            ? 'during'
            : Number(frame) >= 17 && layers === 'base'
              ? 'after'
              : ''
      if (stage && !seen.includes(stage)) {
        seen.push(stage)
        element.setAttribute('data-play-witness', seen.join(' '))
      }
    })
    observer.observe(element, { attributes: true, attributeFilter: ['data-frame'] })
  })
  await play.click()
  await expect(pictureCanvas).toHaveAttribute('data-play-witness', 'before during after')
  await expect(play).toBeVisible()
  await expect(slider).toHaveValue('23')
  await slider.press('Home')
  await play.click()
  await preview.getByRole('button', { name: 'Pause two-layer preview' }).click()
  const pausedFrame = await slider.inputValue()
  await page.waitForTimeout(160)
  await expect(slider).toHaveValue(pausedFrame)
  await preview.getByRole('button', { name: 'Close two-layer preview' }).click()

  const insetUrl = origin.origin + '/api/creator-studio/media-edits?asset=' + media[1].assetId
  await page.route(insetUrl, (route) => route.fulfill({ status: 403 }))
  await opening.click()
  await expect(preview.getByRole('alert')).toContainText('could not verify both videos')
  await expect(play).toBeDisabled()
  expect(await pictureCanvas.getAttribute('data-layers')).toBeNull()
  await preview.getByRole('button', { name: 'Close two-layer preview' }).click()
  await page.unroute(insetUrl)

  const pinnedInset = await http.get(insetUrl)
  expect(pinnedInset.status()).toBe(200)
  const substituted = await pinnedInset.body()
  substituted[substituted.length - 1] ^= 1
  await page.route(insetUrl, (route) =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: substituted }),
  )
  await opening.click()
  await expect(preview.getByRole('alert')).toContainText('could not verify both videos')
  await expect(play).toBeDisabled()
  expect(await pictureCanvas.getAttribute('data-layers')).toBeNull()
  await preview.getByRole('button', { name: 'Close two-layer preview' }).click()
  await page.unroute(insetUrl)

  const waiting = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  await panel.getByRole('button', { name: 'Export saved video MP4' }).click()
  const queued = await waiting
  expect(queued.status(), await queued.text()).toBe(202)
  const row = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: (await queued.json()).id,
  })
  await runQueueOnce(payload, {
    queue: mediaEditQueue,
    schedules: false,
    limit: 1,
    where: { id: { equals: row.jobId } },
  })
  const completed = await payload.findByID({
    collection: 'media-edit-exports',
    ...access,
    id: row.id,
  })
  expect(completed.state, completed.error ?? 'worker result').toBe('ready')
  await panel.getByRole('button', { name: 'Refresh exports' }).click()
  const link = panel.getByRole('link', { name: 'Download revision 1 MP4' })
  await expect(link).toBeVisible()
  const downloading = page.waitForEvent('download')
  await link.click()
  const result = (await (await downloading).path())!
  const { stdout: decoded } = await exec(
    resolveFfmpegBinary(),
    [
      '-v',
      'error',
      '-i',
      result,
      '-map',
      '0:v:0',
      '-vf',
      'scale=in_color_matrix=bt709',
      '-pix_fmt',
      'rgb24',
      '-threads',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 },
  )
  expect(decoded.length).toBe(24 * 160 * 96 * 3)
  const pixel = (frame: number, x: number, y: number) => {
    const i = ((frame * 96 + y) * 160 + x) * 3
    return [...decoded.subarray(i, i + 3)]
  }
  for (let frame = 0; frame < 24; frame++) {
    const [r, g, b] = pixel(frame, 20, 40)
    expect(frame < 12 ? r : b).toBeGreaterThan(210)
    expect(frame < 12 ? b : r).toBeLessThan(35)
    expect(g).toBeLessThan(35)
    const [ir, ig, ib] = pixel(frame, 114, 28)
    if (frame < 5 || frame >= 17) expect([ir, ig, ib]).toEqual([r, g, b])
    else {
      expect(ig).toBeGreaterThan(210)
      expect(ib).toBeLessThan(35)
      if (frame < 14) expect(ir).toBeLessThan(35)
      else expect(ir).toBeGreaterThan(210)
    }
  }
  for (let frame = 0; frame < 24; frame++) {
    for (const [i, [x, y]] of [
      [20, 40],
      [114, 28],
    ].entries()) {
      for (const [channel, value] of pixel(frame, x, y).entries())
        expect(Math.abs(value - previewPixels[frame][i][channel])).toBeLessThanOrEqual(14)
    }
  }
  expect(
    await fetch(origin.origin + project + '&exportDownload=' + row.id).then((r) => r.status),
  ).toBe(401)
  const invalid = structuredClone(document)
  invalid.sequences[0].tracks[1].clips[0].transform!.positionXHundredthsPx = 9700
  const bad = await http.post(endpoint, { data: { action: 'create', document: invalid } })
  expect(bad.status(), await bad.text()).toBe(201)
  const badId = (await bad.json()).id
  const blocked = await http.post(endpoint + '&id=' + badId, {
    data: { action: 'export', revision: 1, profile: 'native-still-v2' },
  })
  expect(blocked.status(), await blocked.text()).toBe(409)
  if (process.env.VIDEO_PIP_SOUNDTRACK === '1') {
    // Known mono PCM source. Only source frames 2–7 contain a tone.
    const count = 12 * 1600
    const wav = Buffer.alloc(44 + count * 2)
    wav.write('RIFF', 0)
    wav.writeUInt32LE(wav.length - 8, 4)
    wav.write('WAVEfmt ', 8)
    wav.writeUInt32LE(16, 16)
    wav.writeUInt16LE(1, 20)
    wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(48000, 24)
    wav.writeUInt32LE(96000, 28)
    wav.writeUInt16LE(2, 32)
    wav.writeUInt16LE(16, 34)
    wav.write('data', 36)
    wav.writeUInt32LE(count * 2, 40)
    for (let sample = 2 * 1600; sample < 8 * 1600; sample++) {
      wav.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * sample) / 96)), 44 + sample * 2)
    }
    const uploaded = await uploadPrivateStudioFile(
      payload,
      { siteId: site.id, memberId: member.id },
      new Request(origin.origin + '/upload?title=dialogue&alt=dialogue', {
        method: 'POST',
        headers: { 'content-type': 'audio/wav' },
        body: new Uint8Array(wav),
      }),
    )
    const soundProject = project
    const tooLate = await http.post(soundProject, {
      data: {
        action: 'soundtrack.add',
        revision: 1,
        operation: { assetId: uploaded.id, startFrame: 13 },
      },
    })
    expect(tooLate.status(), await tooLate.text()).toBe(409)
    await page.reload()
    const form = page.getByRole('form', { name: 'Add soundtrack' })
    await form.getByLabel('Soundtrack WAV').selectOption(uploaded.id)
    await form.getByLabel('Soundtrack start frame').fill('5')
    await form.getByRole('button', { name: 'Check and add soundtrack' }).click()
    await expect(page.getByText('Saved revision 2.', { exact: true })).toBeVisible()
    const tracks = async () => {
      const response = await http!.get(soundProject)
      expect(response.status()).toBe(200)
      return (await response.json()).sequences[0].tracks
    }
    const attached = await tracks()
    expect(attached.slice(0, 2)).toEqual(saved.sequences[0].tracks)
    expect(attached[2]).toMatchObject({
      kind: 'audio',
      clips: [{ timelineStartFrame: 5, durationFrames: 12 }],
    })
    const staleSound = await http.post(soundProject, {
      data: {
        action: 'soundtrack.add',
        revision: 1,
        operation: { assetId: uploaded.id, startFrame: 0 },
      },
    })
    expect(staleSound.status()).toBe(409)
    await page.reload()
    await expect(
      page.getByText('In-editor mix playback is not available', { exact: false }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Undo last save' }).click()
    await expect(page.getByRole('form', { name: 'Add soundtrack' })).toBeVisible()
    expect(await tracks()).toEqual(saved.sequences[0].tracks)
    await page.getByRole('button', { name: 'Redo last save' }).click()
    await expect(
      page.getByText('In-editor mix playback is not available', { exact: false }),
    ).toBeVisible()
    const nextExport = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.request().postDataJSON()?.action === 'export',
    )
    await page
      .getByRole('region', { name: 'Private video export' })
      .getByRole('button', { name: 'Export saved video MP4' })
      .click()
    const enqueued = await nextExport
    expect(enqueued.status(), await enqueued.text()).toBe(202)
    const soundRow = await payload.findByID({
      collection: 'media-edit-exports',
      ...access,
      id: (await enqueued.json()).id,
    })
    await runQueueOnce(payload, {
      queue: mediaEditQueue,
      schedules: false,
      limit: 1,
      where: { id: { equals: soundRow.jobId } },
    })
    const soundExport = await payload.findByID({
      collection: 'media-edit-exports',
      ...access,
      id: soundRow.id,
    })
    expect(soundExport.state, soundExport.error ?? 'sound worker result').toBe('ready')
    const download = await http.get(soundProject + '&exportDownload=' + soundRow.id)
    expect(download.status()).toBe(200)
    const output = join(directory, 'sound-picture.mp4')
    await writeFile(output, await download.body())
    const { stdout: soundPixels } = await exec(
      resolveFfmpegBinary(),
      [
        '-v',
        'error',
        '-i',
        output,
        '-map',
        '0:v:0',
        '-vf',
        'scale=in_color_matrix=bt709',
        '-pix_fmt',
        'rgb24',
        '-threads',
        '1',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 },
    )
    expect(soundPixels.equals(decoded)).toBe(true)
    const { stdout: pcm } = await exec(
      resolveFfmpegBinary(),
      [
        '-v',
        'error',
        '-i',
        output,
        '-map',
        '0:a:0',
        '-af',
        'atrim=end_sample=38400',
        '-f',
        's16le',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 200000 },
    )
    expect(pcm.length).toBe(38400 * 2)
    const rms = (start: number, end: number) => {
      let energy = 0
      for (let n = start * 1600; n < end * 1600; n++) energy += pcm.readInt16LE(n * 2) ** 2
      return Math.sqrt(energy / ((end - start) * 1600))
    }
    expect(rms(2, 4)).toBeLessThan(100)
    expect(rms(8, 11)).toBeGreaterThan(4000)
    expect(rms(15, 19)).toBeLessThan(100)
    console.log(
      'PASS Studio PIP soundtrack add, reopen, undo/redo, original-backed MP4 and correctly timed cue',
    )
  }
  console.log(
    'PASS native canonical picture-in-picture save/reopen, authenticated decode-order preflight, editor seek/play/pause/denial, worker download and preview parity, both independent color cuts and bounded overlap, protected download and malformed transform refusal',
  )
} finally {
  await browser?.close()
  await http?.dispose()
  await payload.destroy()
  await rm(directory, { recursive: true, force: true })
}
// This standalone smoke has completed all assertions and closed live resources.
process.exit(0)
