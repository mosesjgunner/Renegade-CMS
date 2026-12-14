import { mkdtemp, readFile, rm } from 'node:fs/promises'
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

const windowed = process.env.PIP_WINDOW === '1'
const totalFrames = windowed ? 240 : 9
const insetStart = windowed ? 53 : 2
const insetLength = windowed ? 156 : 5
const insetEnd = insetStart + insetLength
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
  const handle = 'video-pip-authoring-' + randomUUID().slice(0, 8)
  const site = await payload.create({
    collection: 'sites',
    ...access,
    data: {
      name: 'Picture-in-picture Authoring',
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
  const media = []
  for (const [label, w, h, firstColor, lastColor] of [
    ['Main camera', 1280, 720, 'red', 'blue'],
    ['Inset camera', 160, 96, 'lime', 'yellow'],
  ] as const) {
    const location = join(directory, `${label}.mp4`)
    await exec(resolveFfmpegBinary(), [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=${firstColor}:s=${w}x${h}:r=30:d=${totalFrames / 30}`,
      '-vf',
      `drawbox=x=0:y=0:w=iw:h=ih:c=${lastColor}:t=fill:enable='gte(n,4)',scale=in_color_matrix=bt601:out_color_matrix=bt709,setsar=1,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709`,
      '-an',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-bf',
      '2',
      '-g',
      windowed ? '6' : '8',
      ...(windowed
        ? [
            '-keyint_min',
            '6',
            '-sc_threshold',
            '0',
            '-x264-params',
            'open-gop=0:ref=1:b-pyramid=none',
          ]
        : []),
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
      new Request(origin.origin + '/upload?' + new URLSearchParams({ title: label, alt: label }), {
        method: 'POST',
        headers: { 'content-type': 'video/mp4' },
        body: new Uint8Array(await readFile(location)),
      }),
    )
    media.push(uploaded.id)
  }
  const other = await payload.create({
    collection: 'members',
    ...access,
    data: { email: 'other-' + email, displayName: 'Another creator', status: 'active' },
  })
  await payload.create({
    collection: 'member-site-roles',
    ...access,
    data: {
      site: site.id,
      member: other.id,
      role: 'contributor',
      creatorCapabilities: ['media.edit-own', 'media.upload'],
    },
  })
  const foreign = await uploadPrivateStudioFile(
    payload,
    { siteId: site.id, memberId: other.id },
    new Request(origin.origin + '/upload?title=Foreign+video&alt=Foreign+video', {
      method: 'POST',
      headers: { 'content-type': 'video/mp4' },
      body: new Uint8Array(await readFile(join(directory, 'Inset camera.mp4'))),
    }),
  )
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
  const sourceURL = (assetId: string) => '/api/creator-studio/media-edits?asset=' + assetId
  const readSource = async (assetId: string) => {
    const result = await http!.get(sourceURL(assetId))
    expect(result.status()).toBe(200)
    return result.body()
  }
  const before = await Promise.all(media.map(readSource))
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
  await page.goto(origin.origin + '/studio/media-edit?format=video-project-v2')
  await page.getByRole('button', { name: 'Reject non-essential' }).click()
  await page.getByLabel('Project title').fill('Native inset authoring')
  await page.getByRole('button', { name: 'Create timeline' }).press('Enter')
  await expect(page.getByText('Saved revision 1.', { exact: true })).toBeVisible()
  const project = endpoint + '&id=' + new URL(page.url()).searchParams.get('project')
  await page.getByLabel('Your MP4 videos').selectOption({ label: 'Main camera' })
  await page.getByRole('button', { name: 'Check and add video' }).press('Enter')
  await expect(page.getByText('Saved revision 2.', { exact: true })).toBeVisible()
  const view = async () => (await http!.get(project)).json()
  const baseDoc = await view()
  const input = {
    assetId: media[1],
    startFrame: insetStart,
    durationFrames: insetLength,
    corner: 'bottom-right',
  }
  async function addFor(revision: number, operation: unknown) {
    return http!.post(project, { data: { action: 'picture-in-picture.add', revision, operation } })
  }
  expect((await addFor(1, input)).status()).toBe(409)
  expect((await addFor(2, { ...input, assetId: media[0] })).status()).toBe(409)
  expect((await addFor(2, { ...input, width: 512 })).status()).toBe(400)
  expect((await addFor(2, { ...input, startFrame: totalFrames - 1 })).status()).toBe(409)
  expect((await addFor(2, { ...input, assetId: randomUUID() })).status()).toBe(404)
  expect((await addFor(2, { ...input, assetId: foreign.id })).status()).toBe(404)
  expect((await view()).revision).toBe(2)

  const form = page.getByRole('form', { name: 'Add picture-in-picture' })
  await form.getByLabel('Inset video').selectOption({ label: 'Inset camera' })
  await form.getByLabel('Inset corner').selectOption({ label: 'Bottom right' })
  await form.getByLabel('Inset start frame').fill(String(insetStart))
  await form.getByLabel('Inset length in frames').fill(String(insetLength))
  const saving = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().includes(endpoint) &&
      response.request().postDataJSON()?.action === 'picture-in-picture.add',
  )
  await form.getByRole('button', { name: 'Check and save inset' }).press('Enter')
  const response = await saving
  expect(response.status(), await response.text()).toBe(200)
  await expect(page.getByText('Saved revision 3.', { exact: true })).toBeVisible()
  const authored = await view()
  expect(authored.sequences[0].tracks[0]).toEqual(baseDoc.sequences[0].tracks[0])
  expect(authored.media[0].checksum).toBe(baseDoc.media[0].checksum)
  expect(authored.media[0]).toMatchObject({ width: 1280, height: 720, durationFrames: totalFrames })
  expect(authored.media[1]).toMatchObject({
    assetId: media[1],
    width: 160,
    height: 96,
    durationFrames: totalFrames,
  })
  expect(authored.sequences[0].tracks[1].clips[0]).toMatchObject({
    timelineStartFrame: insetStart,
    durationFrames: insetLength,
    transform: {
      positionXHundredthsPx: 110400,
      positionYHundredthsPx: 60800,
      scaleXTenThousandths: 10000,
    },
  })
  await page.reload()
  await expect(
    page.getByText(`Inset appears from frame ${insetStart} through ${insetEnd - 1}.`),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Undo last save' }).press('Enter')
  await expect(page.getByText('Saved revision 4.', { exact: true })).toBeVisible()
  expect((await view()).sequences).toEqual(baseDoc.sequences)
  await expect(form).toBeVisible()
  await page.getByRole('button', { name: 'Redo last save' }).press('Enter')
  await expect(page.getByText('Saved revision 5.', { exact: true })).toBeVisible()
  expect((await view()).sequences).toEqual(authored.sequences)
  await page.getByRole('button', { name: 'Open two-layer preview' }).press('Enter')
  const preview = page.getByRole('region', { name: 'Picture-in-picture preview' })
  await expect(preview.getByRole('button', { name: 'Play two-layer preview' })).toBeEnabled({
    timeout: 20_000,
  })
  const slider = preview.getByRole('slider')
  const canvas = preview.getByRole('img', { name: 'Two-layer timeline picture' })
  const seen: number[][] = []
  for (let frame = 0; frame < totalFrames; frame++) {
    if (frame) await slider.press('ArrowRight')
    await expect(canvas).toHaveAttribute('data-frame', String(frame))
    await expect(canvas).toHaveAttribute(
      'data-layers',
      frame >= insetStart && frame < insetEnd ? 'base inset' : 'base',
    )
    seen.push(
      await canvas.evaluate((el: HTMLCanvasElement) => {
        const ctx = el.getContext('2d')!
        return [
          [50, 50],
          [1124, 628],
        ].flatMap(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)])
      }),
    )
  }
  if (windowed) {
    await expect(canvas).toHaveAttribute('data-frame', String(totalFrames - 1))
    await slider.press('Home')
    await expect(canvas).toHaveAttribute('data-frame', '0')
    await canvas.evaluate((target) => {
      const observations: string[] = []
      const observer = new MutationObserver(() => {
        const { frame, layers } = (target as HTMLCanvasElement).dataset
        if (frame && layers) observations.push(frame + ':' + layers)
      })
      observer.observe(target, { attributeFilter: ['data-frame', 'data-layers'] })
      Object.assign(target, { observations, observer })
    })
    await preview.getByRole('button', { name: 'Play two-layer preview' }).press('Enter')
    await expect
      .poll(() => canvas.getAttribute('data-frame'), { timeout: 5_000 })
      .toMatch(/^(?:[6-9][0-9]|1[0-9][0-9])$/)
    await preview.getByRole('button', { name: 'Pause two-layer preview' }).press('Enter')
    const pausedAt = await canvas.getAttribute('data-frame')
    await expect
      .poll(async () => {
        await new Promise((resolve) => setTimeout(resolve, 150))
        return canvas.getAttribute('data-frame')
      })
      .toBe(pausedAt)
    const observations = await canvas.evaluate((target) => {
      const observed = target as HTMLElement & {
        observations: string[]
        observer: MutationObserver
      }
      observed.observer.disconnect()
      return observed.observations
    })
    expect(observations.length).toBeGreaterThan(4)
    expect(observations.some((s) => s.endsWith(':base inset'))).toBe(true)
    for (const observed of observations) {
      const [frame, layers] = observed.split(':')
      expect(layers).toBe(
        Number(frame) >= insetStart && Number(frame) < insetEnd ? 'base inset' : 'base',
      )
    }
    await slider.press('End')
    await expect(canvas).toHaveAttribute('data-frame', String(totalFrames - 1))
    await slider.press('Home')
    await slider.press('End')
    await slider.press('Home')
    await expect(canvas).toHaveAttribute('data-frame', '0')
    await preview.getByRole('button', { name: 'Close two-layer preview' }).press('Enter')
    await expect(preview).toHaveCount(0)
    // Denial of a real private resource must not show even the base-only opening frame.
    await page.route('**/api/creator-studio/media-edits?asset=' + media[1], (route) =>
      route.fulfill({ status: 403 }),
    )
    await page.getByRole('button', { name: 'Open two-layer preview' }).press('Enter')
    await expect(preview.getByRole('alert')).toContainText('could not verify both videos')
    await expect(canvas).not.toHaveAttribute('data-frame', /.+/)
    await preview.getByRole('button', { name: 'Close two-layer preview' }).press('Enter')
    await page.unroute('**/api/creator-studio/media-edits?asset=' + media[1])
  }
  const panel = page.getByRole('region', { name: 'Private video export' })
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'export',
  )
  await panel.getByRole('button', { name: 'Export saved video MP4' }).press('Enter')
  const queued = await pending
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
  await panel.getByRole('button', { name: 'Refresh exports' }).press('Enter')
  const exportLink = panel.getByRole('link', { name: 'Download revision 5 MP4' })
  await expect(exportLink).toBeVisible({ timeout: 20_000 })
  const download = page.waitForEvent('download')
  await exportLink.click()
  const file = (await (await download).path())!
  const { stdout: decoded } = await exec(
    resolveFfmpegBinary(),
    [
      '-v',
      'error',
      '-i',
      file,
      '-filter_complex_threads',
      '1',
      '-filter_complex',
      '[0:v]split=2[main][overlay];[main]crop=2:2:50:50[a];[overlay]crop=2:2:1124:628[b];[a][b]hstack,scale=in_color_matrix=bt709[out]',
      '-map',
      '[out]',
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
  expect(decoded.length).toBe(totalFrames * 4 * 2 * 3)
  for (let frame = 0; frame < totalFrames; frame++) {
    const position = frame * 24
    const sample = [
      ...decoded.subarray(position, position + 3),
      ...decoded.subarray(position + 6, position + 9),
    ]
    sample.forEach((channel, index) =>
      expect(Math.abs(channel - seen[frame][index])).toBeLessThanOrEqual(14),
    )
    // Independently distinguish both pictures, not just parity between two mistakes.
    expect(frame < 4 ? sample[0] : sample[2]).toBeGreaterThan(210)
    if (frame >= insetStart && frame < insetEnd) {
      expect(sample[4]).toBeGreaterThan(210)
      expect(sample[5]).toBeLessThan(35)
    } else expect(sample.slice(3)).toEqual(sample.slice(0, 3))
  }
  await page.getByRole('button', { name: 'Remove saved inset' }).press('Enter')
  await expect(page.getByText('Saved revision 6.', { exact: true })).toBeVisible()
  expect((await view()).sequences).toEqual(baseDoc.sequences)
  expect((await view()).media.map((item: { assetId: string }) => item.assetId)).toEqual([media[0]])
  expect(await Promise.all(media.map(readSource))).toEqual(before)
  await expect(form).toBeVisible()
  console.log(
    'PASS native UI inset authoring, corner and timing, stale/unknown/malformed refusal, reopen, undo and redo, actual preview-export parity, remove and preserved source bytes' +
      (windowed ? ', IDR window seek/play/cancel and denied inset' : ''),
  )
} finally {
  await browser?.close()
  await http?.dispose()
  await payload.destroy()
  await rm(directory, { recursive: true, force: true })
}
process.exit(0)
