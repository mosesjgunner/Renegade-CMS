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
    panel.getByText('In-editor playback of both layers is not available yet.', { exact: false }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open timeline preview' })).toHaveCount(0)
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
  console.log(
    'PASS native canonical picture-in-picture save/reopen, worker download, both independent color cuts and bounded overlap, protected download and malformed transform refusal',
  )
} finally {
  await browser?.close()
  await http?.dispose()
  await payload.destroy()
  await rm(directory, { recursive: true, force: true })
}
// This standalone smoke has completed all assertions and closed live resources.
process.exit(0)
