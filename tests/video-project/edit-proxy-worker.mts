import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { getPayload } from 'payload'
import { chromium, expect, type Page } from '@playwright/test'
import config from '../../src/payload.config'
import { GET, POST } from '../../src/app/(frontend)/api/creator-studio/media-edits/route'
import { issueMagicLink, consumeMagicLink } from '../../src/modules/identity/member-identity'
import { loadConfig } from '../../src/modules/core/config'
import { resolveFfmpegBinary } from '../../src/modules/media/ffmpeg'
import { mediaStorage } from '../../src/modules/media/storage'
import { ownedEditSource } from '../../src/modules/creator-studio/media-edit-projects'
import { uploadPrivateStudioFile } from '../../src/modules/creator-studio/studio-upload'
import {
  captureEditProxyMaster,
  compileOwnedLongLocalEditWindow,
  qualifyOwnedLongLocalEditSource,
  renderOwnedLongLocalEditWindow,
  renderPrivateEditProxyWindow,
} from '../../src/modules/creator-studio/video-project/edit-proxy-worker'
import {
  cleanupExpiredEditProxies,
  queuePrivateEditProxy,
  readReadyPrivateEditProxy,
  recoverInterruptedEditProxies,
} from '../../src/modules/creator-studio/edit-proxy-jobs'
import { runQueueOnce } from '../../src/modules/operations/job-runner'
import { readEditProxyIndex } from '../../src/modules/creator-studio/video-project/edit-proxy-index'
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
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
let page: Page | undefined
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
  const origin = new URL(process.env.APP_URL!).origin
  await payload.updateGlobal({
    slug: 'site-settings',
    ...access,
    data: {
      siteName: 'Edit Copy Acceptance',
      canonicalOrigin: origin,
      canonicalOriginsBySite: { [site.id]: origin },
      launchState: 'live',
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
    return { siteId: site.id, memberId: member.id, email: member.email! }
  }
  const actor = await createActor()
  const outsider = await createActor()
  const includeLongSound = process.env.VIDEO_LONG_PROXY_AUDIO === '1'
  const assertLongSound = async (file: string) => {
    const { stdout } = await exec(
      resolveFfmpegBinary(),
      ['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 256 * 1024 },
    )
    const bins: number[] = []
    for (let start = 0; start + 192 <= Math.min(96_000, stdout.length / 2); start += 192) {
      let energy = 0
      for (let j = start; j < start + 192; j++) energy += stdout.readInt16LE(j * 2) ** 2
      if (energy > 192 * 3000 ** 2) bins.push(start)
    }
    const cues = bins.filter((value, i) => !i || value - bins[i - 1] > 192)
    assert.equal(cues.length, 2)
    for (const [i, cue] of cues.entries()) assert(Math.abs(cue - [12800, 60800][i]) <= 192)
  }
  const longActor = process.env.VIDEO_LONG_PROXY_FIXTURE ? await createActor() : undefined
  let longAsset: { id: string; checksum: string } | undefined
  if (process.env.VIDEO_LONG_PROXY_FIXTURE && longActor) {
    const tagged = join(dir, 'long-tagged.mp4')
    await exec(resolveFfmpegBinary(), [
      '-v',
      'error',
      '-i',
      process.env.VIDEO_LONG_PROXY_FIXTURE,
      ...(includeLongSound
        ? [
            '-f',
            'lavfi',
            '-i',
            "aevalsrc='if(between(n,3083200,3087999),0.6*sin(2*PI*440*t),if(between(n,3131200,3135999),0.6*sin(2*PI*880*t),0))':s=48000:d=66",
            '-map',
            '1:a:0',
            '-c:a',
            'aac',
            '-ar',
            '48000',
            '-movie_timescale',
            '48000',
          ]
        : []),
      '-map',
      '0:v:0',
      '-c:v',
      'libx264',
      '-threads',
      '3',
      '-preset',
      'veryfast',
      '-b:v',
      '2400k',
      '-g',
      '60',
      '-keyint_min',
      '60',
      '-sc_threshold',
      '0',
      '-bf',
      '2',
      '-x264-params',
      'open-gop=0',
      '-vf',
      'setsar=1,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
      '-bsf:v',
      'h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
      '-color_range',
      'tv',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-movflags',
      '+faststart+write_colr',
      tagged,
    ])
    const bytes = await readFile(tagged)
    const longer = await uploadPrivateStudioFile(
      payload,
      longActor,
      new Request('http://localhost/upload?title=Long+Acceptance&alt=Long+Acceptance', {
        method: 'POST',
        headers: { 'content-type': 'video/mp4' },
        body: new Uint8Array(bytes),
      }),
    )
    const window = { start: 1919, end: 1979 }
    const before = await snapshotDirs()
    await assert.rejects(qualifyOwnedLongLocalEditSource(payload, app, outsider, longer.id, signal))
    await assert.rejects(
      qualifyOwnedLongLocalEditSource(payload, app, longActor, longer.id, AbortSignal.abort()),
    )
    const receipt = await qualifyOwnedLongLocalEditSource(
      payload,
      app,
      longActor,
      longer.id,
      signal,
    )
    const stored = await ownedEditSource(payload, longActor, longer.id)
    const originalStorage = mediaStorage(app)
    const storedOriginal = await originalStorage.get(stored.key)
    assert(storedOriginal)
    // Ingestion can normalize the uploaded container. Editing must preserve
    // the governed original that Media Studio actually stored.
    const originalDigest = 'sha256:' + createHash('sha256').update(storedOriginal).digest('hex')
    assert.equal(stored.dependency.checksum, originalDigest)
    longAsset = { id: longer.id, checksum: originalDigest }
    const cached = await payload.db.pool.query(
      'SELECT body, seal, expires_at FROM creator_long_edit_source_receipts WHERE asset_id=$1',
      [longer.id],
    )
    assert.equal(cached.rowCount, 1)
    assert.equal(cached.rows[0].body, receipt.body)
    assert.equal(cached.rows[0].seal, receipt.seal)
    // A second qualification cannot be using the cold path: metadata still
    // identifies the asset, but the actual file is temporarily absent.
    await originalStorage.remove(stored.key)
    try {
      assert.deepEqual(
        await qualifyOwnedLongLocalEditSource(payload, app, longActor, longer.id, signal),
        receipt,
      )
      await assert.rejects(
        qualifyOwnedLongLocalEditSource(payload, app, outsider, longer.id, signal),
      )
    } finally {
      await originalStorage.put(stored.key, storedOriginal, 'video/mp4')
    }
    const warmWindow = await compileOwnedLongLocalEditWindow(
      payload,
      app,
      longActor,
      longer.id,
      receipt,
      { start: 61, end: 121 },
      signal,
    )
    assert.equal(warmWindow.trimEnd - warmWindow.trimStart, 60)
    assert.deepEqual(
      (
        await payload.db.pool.query(
          'SELECT body, seal, expires_at FROM creator_long_edit_source_receipts WHERE asset_id=$1',
          [longer.id],
        )
      ).rows,
      cached.rows,
    )
    await payload.db.pool.query(
      "UPDATE creator_long_edit_source_receipts SET seal=repeat('0',64) WHERE asset_id=$1",
      [longer.id],
    )
    assert.deepEqual(
      await qualifyOwnedLongLocalEditSource(payload, app, longActor, longer.id, signal),
      receipt,
    )
    await payload.db.pool.query(
      "UPDATE creator_long_edit_source_receipts SET expires_at=now()-interval '1 second' WHERE asset_id=$1",
      [longer.id],
    )
    await cleanupExpiredEditProxies(payload, app)
    assert.equal(
      (
        await payload.db.pool.query(
          'SELECT 1 FROM creator_long_edit_source_receipts WHERE asset_id=$1',
          [longer.id],
        )
      ).rowCount,
      0,
    )
    assert.deepEqual(
      await qualifyOwnedLongLocalEditSource(payload, app, longActor, longer.id, signal),
      receipt,
    )
    console.log(
      'long source cache: warm read with source absent; reused across two windows; owner denial, corrupt seal remint and expiry cleanup passed',
    )

    const compile = () =>
      compileOwnedLongLocalEditWindow(payload, app, longActor, longer.id, receipt, window, signal)
    await assert.rejects(
      compileOwnedLongLocalEditWindow(payload, app, outsider, longer.id, receipt, window, signal),
    )
    await assert.rejects(captureEditProxyMaster(payload, longActor, longer.id, window))
    const first = await compile()
    assert.equal(first.decodeFrames, 120)
    assert.equal(first.trimStart, 59)
    assert.equal(first.trimEnd, 119)
    const render = () =>
      renderOwnedLongLocalEditWindow(payload, app, longActor, longer.id, receipt, window, signal)
    await assert.rejects(
      renderOwnedLongLocalEditWindow(payload, app, outsider, longer.id, receipt, window, signal),
    )
    const rendered = await render()
    assert.equal(rendered.receipt.frames, 60)
    assert.equal(rendered.receipt.windows, 10)
    assert.equal(
      rendered.receipt.checksum,
      'sha256:' + createHash('sha256').update(rendered.bytes).digest('hex'),
    )
    assert(readEditProxyIndex(rendered.receipt.index, rendered.bytes, 60))
    const proxyPath = join(dir, 'verified-longer-edit-copy.mp4')
    await writeFile(proxyPath, rendered.bytes)
    const { stdout: pixels } = await exec(
      resolveFfmpegBinary(),
      [
        '-v',
        'error',
        '-threads',
        '2',
        '-i',
        proxyPath,
        '-an',
        '-sn',
        '-vf',
        'crop=48:10:0:0,format=gray',
        '-filter_threads',
        '1',
        '-threads',
        '1',
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 64 * 1024 },
    )
    assert.equal(pixels.length, 60 * 480)
    for (let frame = 0; frame < 60; frame++) {
      let marker = 0
      for (let b = 0; b < 12; b++)
        if (pixels[frame * 480 + 5 * 48 + b * 4 + 2] > 128) marker |= 1 << b
      assert.equal(marker, window.start + frame)
    }
    const sameSizeWrong = Buffer.from(storedOriginal)
    // The packet map is server-only. This test corrupts one of the window's
    // backing bytes on the isolated local storage path after it was attested.
    const position = JSON.parse(receipt.body).map.groups.at(-1)[0].offset
    sameSizeWrong[position + 5] ^= 1
    await originalStorage.put(stored.key, sameSizeWrong, 'video/mp4')
    await assert.rejects(compile())
    await assert.rejects(render())
    await originalStorage.put(stored.key, storedOriginal, 'video/mp4')
    assert.deepEqual(await compile(), first)
    assert.deepEqual(await snapshotDirs(), before)
    console.log(
      'long-owned-copy: 60/60 visual IDs from production 360p worker; non-owner and changed backing bytes refused; cleanup passed',
    )
  }
  const master = join(dir, 'master.mp4')
  const bars = Array.from({ length: 8 }, (_, bit) => {
    const box = `drawbox=x=${3000 + bit * 84}:y=1800:w=72:h=48:t=fill:c=`
    return [box + 'black', box + `white:enable='gt(bitand(n,${2 ** bit}),0)'`]
  }).flat()
  await exec(resolveFfmpegBinary(), [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=3840x2160:r=30:d=9',
    '-vf',
    [
      "drawbox=x=0:y=0:w=iw:h=ih:c=blue:t=fill:enable='gte(n,220)'",
      ...bars,
      'scale=in_color_matrix=bt601:out_color_matrix=bt709',
      'setsar=1',
      'setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    ].join(','),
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
  async function credentials(email: string) {
    const link = await issueMagicLink(payload as never, email)
    const session = await consumeMagicLink(payload as never, link.token!)
    assert(session)
    const csrf = randomUUID()
    return {
      Host: new URL(origin).host,
      Origin: origin,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      'x-member-csrf': csrf,
      Cookie: `renegade-member=${session.sessionToken}; renegade-member-csrf=${csrf}`,
    }
  }
  const auth = await credentials(actor.email)
  const otherAuth = await credentials(outsider.email)
  const endpoint = origin + '/api/creator-studio/media-edits?format=video-project-v2'
  const post = (url: string, data: unknown, headers: HeadersInit = auth) =>
    POST(new Request(url, { method: 'POST', headers, body: JSON.stringify(data) }))
  const rate = { num: 30, den: 1 }
  const blankDocument = {
    schema: 'renegade.videoProject',
    schemaVersion: 2,
    title: 'Private high-resolution edit',
    media: [],
    activeSequenceId: 'main',
    sequences: [
      {
        id: 'main',
        name: 'Main',
        rate,
        width: 1280,
        height: 720,
        tracks: [{ id: 'picture', kind: 'video', clips: [] }],
      },
    ],
    renderPresets: [
      { id: 'native', name: 'Native', container: 'mp4', width: 1280, height: 720, rate },
    ],
  }
  let blank
  if (process.env.VIDEO_EDIT_PROXY_BROWSER === '1') {
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    })
    const context = await browser.newContext()
    await context.addCookies(
      auth.Cookie.split('; ').map((cookie) => {
        const split = cookie.indexOf('=')
        return {
          name: cookie.slice(0, split),
          value: cookie.slice(split + 1),
          url: origin,
          httpOnly: cookie.startsWith('renegade-member='),
        }
      }),
    )
    await context.route(/^https?:/, (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    )
    page = await context.newPage()
    page.setDefaultTimeout(45_000)
    await page.goto(origin + '/studio/media-edit?format=video-project-v2', {
      timeout: 120_000,
      waitUntil: 'domcontentloaded',
    })
    await page.getByRole('button', { name: 'Reject non-essential' }).click()
    await page.getByLabel('Project title').fill(blankDocument.title)
    await page.getByLabel('Sequence name').fill('Main')
    const created = page.waitForResponse(
      (r) => r.url() === endpoint && r.request().method() === 'POST',
    )
    await page.getByRole('button', { name: 'Create timeline' }).click()
    const response = await created
    assert.equal(response.status(), 201, await response.text())
    blank = await response.json()
    await expect(page.getByText('Saved revision 1.', { exact: true })).toBeVisible({
      timeout: 30_000,
    })
  } else {
    const created = await post(endpoint, { action: 'create', document: blankDocument })
    assert.equal(created.status, 201, await created.clone().text())
    blank = await created.json()
  }
  const route = endpoint + '&id=' + blank.id
  const add = {
    action: 'source.append-edit-window',
    revision: blank.revision,
    operation: { assetId: asset.id, startFrame: 196, endFrame: 256 },
  }
  assert.equal((await post(route, add, otherAuth)).status, 404)
  assert.equal((await post(route, { ...add, revision: blank.revision + 1 })).status, 409)
  assert.equal(
    (await post(route, { ...add, operation: { ...add.operation, width: 640 } })).status,
    400,
  )
  assert.equal(
    (await post(route, { ...add, operation: { ...add.operation, endFrame: 257 } })).status,
    400,
  )
  assert.equal(
    (
      await post(route, {
        ...add,
        operation: { ...add.operation, startFrame: 260, endFrame: 280 },
      })
    ).status,
    409,
  )
  const prior = await GET(new Request(route, { headers: auth }))
  assert.equal(
    (await prior.json()).revision,
    blank.revision,
    'failed inputs must not write a checkpoint',
  )
  let saved
  if (page) {
    await page.getByLabel('Your MP4 videos').selectOption({ label: '4K Acceptance' })
    await page.getByLabel('Cut start frame').fill('196')
    await page.getByLabel('Cut end frame (not included)').fill('256')
    const request = page.waitForResponse(
      (r) => r.url() === route && r.request().method() === 'POST',
    )
    await page.getByRole('button', { name: 'Check and add cut' }).click()
    const response = await request
    assert.equal(response.status(), 200, await response.text())
    saved = await response.json()
    await expect(page.getByText('Saved revision 2.', { exact: true })).toBeVisible({
      timeout: 30_000,
    })
    await page.reload({ timeout: 120_000, waitUntil: 'domcontentloaded' })
    await expect(page.getByText('4K Acceptance · Frame 0 · 60 frames')).toBeVisible({
      timeout: 30_000,
    })
  } else {
    const response = await post(route, add)
    assert.equal(response.status, 200, await response.clone().text())
    saved = await response.json()
  }
  assert.equal(saved.revision, blank.revision + 1)
  assert.equal(saved.media[0].assetId, asset.id)
  assert.equal(saved.media[0].checksum, stored.dependency.checksum)
  assert.equal(saved.media[0].width, 3840)
  assert.equal(saved.media[0].height, 2160)
  assert.equal(saved.media[0].durationFrames, 270)
  assert.equal(saved.media[0].proxyAssetId, undefined)
  const selectedClip = saved.sequences[0].tracks[0].clips[0]
  assert.equal(selectedClip.durationFrames, 60)
  assert.deepEqual(selectedClip.mediaRef, {
    mediaId: saved.media[0].mediaId,
    sourceInFrame: 196,
    sourceOutFrame: 256,
  })
  const select = route + '&revision=' + saved.revision + '&clip=' + selectedClip.id
  const get = (mode: string, headers: HeadersInit = auth, method = 'GET') =>
    GET(new Request(select + '&editCopy=' + mode, { method, headers }))
  assert.equal((await get('status')).status, 200)
  assert.deepEqual(await (await get('status')).json(), {
    state: 'missing',
    timelineStartFrame: 0,
    sourceStartFrame: 196,
    frames: 60,
  })
  const prepare = { action: 'edit-copy.prepare', revision: saved.revision, clipId: selectedClip.id }
  assert.equal((await post(route, { ...prepare, assetId: asset.id })).status, 404)
  assert.equal((await post(route, prepare, { ...auth, 'x-member-csrf': randomUUID() })).status, 403)
  assert.equal(
    (await post(route, prepare, { ...auth, Origin: 'https://elsewhere.test' })).status,
    403,
  )
  assert.equal((await post(route, prepare, otherAuth)).status, 404)
  assert.equal((await get('video')).status, 404)
  assert.equal((await get('index')).status, 404)
  if (page) {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const open = page.getByRole('button', { name: 'Open editing copy' })
    try {
      await open.focus()
    } catch (error) {
      console.error(
        'Studio did not open the saved clip:',
        await page.locator('body').innerText({ timeout: 5000 }),
      )
      console.error('Page errors:', pageErrors)
      throw error
    }
    await page.keyboard.press('Enter')
    const prepareButton = page.getByRole('button', { name: 'Prepare editing copy' })
    await prepareButton.focus()
    const response = page.waitForResponse(
      (response) => response.url() === route && response.request().method() === 'POST',
    )
    await page.keyboard.press('Enter')
    const queued = await response
    assert.equal(queued.status(), 202, await queued.text())
    assert.deepEqual(await queued.json(), { state: 'queued' })
    await expect(page.getByText('Editing copy queued.', { exact: false })).toBeVisible()
    await expect(page.getByLabel('Lightweight saved clip')).toHaveCount(0)
  } else {
    const queued = await post(route, prepare)
    assert.equal(queued.status, 202, await queued.clone().text())
    assert.deepEqual(await queued.json(), { state: 'queued' })
  }
  assert.equal((await (await get('status')).json()).state, 'queued')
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
  if (page) {
    const media = page.waitForResponse((res) => res.url().includes('&editCopy=video'))
    await page.getByRole('button', { name: 'Check editing copy' }).click()
    await expect(page.getByText('Editing copy ready. Source frames 196 to 255.')).toBeVisible()
    const response = await media
    assert([200, 206].includes(response.status()))
    assert.equal(response.headers()['cache-control'], 'private, no-store')
    const player = page.getByLabel('Lightweight saved clip')
    const rendered = await player.evaluate(
      async (element: HTMLVideoElement) => {
        if (element.readyState < 2)
          await new Promise<void>((resolve, reject) => {
            element.addEventListener('loadeddata', () => resolve(), { once: true })
            element.addEventListener('error', () => reject(new Error('Copy decode failed')), {
              once: true,
            })
          })
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 1
        const context = canvas.getContext('2d')!
        await element.play()
        await new Promise<void>((resolve) => element.requestVideoFrameCallback(() => resolve()))
        element.pause()
        const samples: number[][] = []
        for (const time of [0.2, 1.2]) {
          const seeked = new Promise<void>((resolve) =>
            element.addEventListener('seeked', () => resolve(), { once: true }),
          )
          element.currentTime = time
          await seeked
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          )
          context.drawImage(element, 0, 0, 1, 1)
          samples.push(Array.from(context.getImageData(0, 0, 1, 1).data))
        }
        return {
          size: [element.videoWidth, element.videoHeight],
          duration: element.duration,
          before: samples[0],
          after: samples[1],
        }
      },
      undefined,
      { timeout: 12_000 },
    )
    assert.deepEqual(rendered.size, [640, 360])
    assert.equal(rendered.duration, 2)
    assert(rendered.before[0] > 190 && rendered.before[2] < 50)
    assert(rendered.after[2] > 190 && rendered.after[0] < 50)
    await page.getByRole('button', { name: 'Close editing copy' }).click()
    await expect(player).toHaveCount(0)
    await page.getByRole('button', { name: 'Open editing copy' }).click()
    await expect(player).toBeVisible()
    await expect(page.getByRole('button', { name: 'Prepare editing copy' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Scrub by frame' }).click()
    const slider = page.getByRole('slider', { name: 'Editing-copy frame' })
    const canvas = page.getByLabel('Exact editing-copy picture')
    await expect(page.getByText('Showing source frame 196')).toBeVisible()
    await slider.press('End')
    for (let offset = 59; offset >= 0; offset--) {
      if (offset !== 59) await slider.press('ArrowLeft')
      await expect(
        page.getByText(`Showing source frame ${196 + offset}`, { exact: true }),
      ).toBeVisible()
      const number = await canvas.evaluate((node: HTMLCanvasElement) => {
        const context = node.getContext('2d')!
        let number = 0
        for (let bit = 0; bit < 8; bit++) {
          const [r, g, b] = context.getImageData(506 + bit * 14, 304, 1, 1).data
          if (r + g + b > 420) number += 2 ** bit
        }
        return number
      })
      assert.equal(number, 196 + offset, 'verified the visual source frame, not just its label')
    }
    await page.getByRole('button', { name: 'Close frame view' }).click()
    await expect(player).toBeVisible()
    await page.route('**/*editCopy=index', (request) => request.fulfill({ status: 404 }))
    await page.getByRole('button', { name: 'Scrub by frame' }).click()
    await expect(page.getByText('Exact frames are unavailable.', { exact: false })).toBeVisible()
    await page.getByRole('button', { name: 'Close frame view' }).click()
    await expect(player).toBeVisible()
    await page.unroute('**/*editCopy=index')
    console.log(
      'PASS Chromium: 60 unique source-frame barcodes while seeking backward across IDR windows; missing index fell back to native',
    )
    console.log(
      'PASS Chromium: blank timeline, verified 4K cut authoring, reopen, keyboard preparation, and two-second playback',
    )
  }
  const indexed = await get('index')
  assert.equal(indexed.status, 200, await indexed.clone().text())
  assert.equal(indexed.headers.get('cache-control'), 'private, no-store')
  assert.equal(indexed.headers.get('cross-origin-resource-policy'), 'same-origin')
  const sidecar = await indexed.json()
  assert.deepEqual(
    {
      revision: sidecar.revision,
      sourceStartFrame: sidecar.sourceStartFrame,
      frames: sidecar.frames,
      checksum: sidecar.checksum,
      bytes: sidecar.bytes,
    },
    {
      revision: saved.revision,
      sourceStartFrame: 196,
      frames: 60,
      checksum: ready.checksum,
      bytes: ready.bytes.length,
    },
  )
  assert.deepEqual(sidecar.index, result.receipt.index)
  assert.deepEqual(readEditProxyIndex(sidecar.index, ready.bytes, 60), sidecar.index)
  const [firstPacket, secondPacket, ...otherPackets] = sidecar.index.packets
  assert.equal(
    readEditProxyIndex(
      {
        ...sidecar.index,
        packets: [firstPacket, { ...secondPacket, offset: firstPacket.offset }, ...otherPackets],
      },
      ready.bytes,
      60,
    ),
    undefined,
  )
  assert.equal(
    readEditProxyIndex(
      {
        ...sidecar.index,
        packets: [{ ...firstPacket, offset: ready.bytes.length }, secondPacket, ...otherPackets],
      },
      ready.bytes,
      60,
    ),
    undefined,
  )
  assert.equal(readEditProxyIndex(sidecar.index, ready.bytes, 61), undefined)
  assert.equal((await get('index', { Host: new URL(origin).host })).status, 401)
  assert.equal((await get('index', otherAuth)).status, 404)
  assert.equal((await get('index', { ...auth, 'sec-fetch-site': 'same-site' })).status, 404)
  if (page) {
    const live = await page.request.get(select + '&editCopy=index')
    assert.equal(live.status(), 200, await live.text())
    assert.deepEqual(await live.json(), sidecar)
  }
  const indexedRow = await payload.db.pool.query(
    'SELECT decode_index FROM creator_edit_proxy_jobs WHERE id=$1',
    [id],
  )
  // Neither legacy ready copies nor a mismatched seal may assert exact seeking.
  await payload.db.pool.query('UPDATE creator_edit_proxy_jobs SET decode_index=NULL WHERE id=$1', [
    id,
  ])
  assert.equal((await get('index')).status, 404)
  assert.equal((await get('video')).status, 200)
  await payload.db.pool.query(
    "UPDATE creator_edit_proxy_jobs SET decode_index=jsonb_set($2::jsonb, '{index,codec}', to_jsonb('avc1.abcd01'::text)) WHERE id=$1",
    [id, JSON.stringify(indexedRow.rows[0].decode_index)],
  )
  assert.equal((await get('index')).status, 404)
  await payload.db.pool.query(
    'UPDATE creator_edit_proxy_jobs SET decode_index=$2::jsonb WHERE id=$1',
    [id, JSON.stringify(indexedRow.rows[0].decode_index)],
  )
  assert.equal((await get('index')).status, 200)
  console.log(
    'PASS indexed response bound to actual ready copy, exact trim, auth, seal, and graceful legacy fallback',
  )
  const playable = await get('video')
  assert.equal(playable.status, 200, await playable.clone().text())
  assert.equal(playable.headers.get('content-type'), 'video/mp4')
  assert.equal(playable.headers.get('cache-control'), 'private, no-store')
  assert.equal(playable.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.deepEqual(new Uint8Array(await playable.arrayBuffer()), ready.bytes)
  const partial = await get('video', { ...auth, Range: 'bytes=1-7' })
  assert.equal(partial.status, 206)
  assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), ready.bytes.subarray(1, 8))
  assert.equal((await get('video', { ...auth, Range: 'bytes=999999999-' })).status, 416)
  const head = await get('video', auth, 'HEAD')
  assert.equal(head.headers.get('content-length'), String(ready.bytes.length))
  assert.equal((await head.arrayBuffer()).byteLength, 0)
  assert.equal((await get('video', { Host: new URL(origin).host })).status, 401)
  assert.equal((await get('video', otherAuth)).status, 404)
  assert.equal((await get('video', { ...auth, 'sec-fetch-site': 'same-site' })).status, 404)
  assert.equal(
    (await GET(new Request(select + '&editCopy=video&clip=duplicate', { headers: auth }))).status,
    404,
  )
  assert.equal((await (await get('status')).json()).state, 'ready')
  async function renderExports() {
    return runQueueOnce(payload, {
      queue: 'media-heavy',
      schedules: false,
      sequential: true,
      limit: 1,
      where: { taskSlug: { equals: 'creator-media-export' } },
    })
  }
  const requestExport = { action: 'export', revision: saved.revision, profile: 'native-still-v2' }
  // A successful export with no usable editing copy must have consumed the original.
  if (page) await page.getByRole('button', { name: 'Close editing copy' }).click()
  await storage.remove(copy)
  assert.equal(await storage.exists(copy), false)
  assert.equal((await get('video')).status, 409)
  assert.equal((await get('index')).status, 409)
  let exportId: string
  if (page) {
    const submitted = page.waitForResponse(
      (r) => r.url() === route && r.request().method() === 'POST',
    )
    await page.getByRole('button', { name: 'Export saved video MP4' }).click()
    const exportResponse = await submitted
    assert.equal(exportResponse.status(), 202, await exportResponse.text())
    exportId = (await exportResponse.json()).id
  } else {
    const exportResponse = await post(route, requestExport)
    assert.equal(exportResponse.status, 202, await exportResponse.clone().text())
    exportId = (await exportResponse.json()).id
  }
  assert(exportId)
  await renderExports()
  const completed = await payload.findByID({
    collection: 'media-edit-exports',
    id: exportId,
    ...access,
  })
  assert.equal(completed.state, 'ready', completed.error ?? 'worker did not publish')
  const downloadUrl = route + '&exportDownload=' + exportId
  const renderedFile = join(dir, 'exported-original.mp4')
  if (page) {
    await page.getByRole('button', { name: 'Refresh exports' }).click()
    const download = page.waitForEvent('download')
    await page.getByRole('link', { name: 'Download revision ' + saved.revision + ' MP4' }).click()
    await (await download).saveAs(renderedFile)
  } else {
    const downloaded = await GET(new Request(downloadUrl, { headers: auth }))
    assert.equal(downloaded.status, 200)
    await writeFile(renderedFile, new Uint8Array(await downloaded.arrayBuffer()))
  }
  const exported = await exec(
    resolveFfmpegBinary(),
    [
      '-v',
      'error',
      '-i',
      renderedFile,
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
  assert.deepEqual(
    completed.report && typeof completed.report === 'object' && 'width' in completed.report
      ? completed.report.width
      : undefined,
    1280,
  )
  assert.equal(exported.stdout.length, 60 * 12)
  for (let n = 0; n < 60; n++) {
    assert(exported.stdout[n * 12 + (n < 24 ? 0 : 2)] > 200, 'source frame ' + (196 + n))
    assert(exported.stdout[n * 12 + (n < 24 ? 2 : 0)] < 40)
  }
  assert.equal((await GET(new Request(downloadUrl, { headers: otherAuth }))).status, 404)
  assert.deepEqual(await storage.get(stored.key), storedOriginal)
  console.log(
    'PASS signed-in original-backed 720p download after deleting the copy, all 60 source-frame identities checked',
  )
  const newer = await post(route, {
    action: 'save',
    revision: saved.revision,
    document: { ...saved, title: 'Updated timeline' },
  })
  assert.equal(newer.status, 200, await newer.clone().text())
  assert.equal((await get('video')).status, 409)
  assert.equal((await get('index')).status, 409)
  assert.equal((await post(route, prepare)).status, 409)
  const nextSaved = await newer.json()
  const damagedJob = await post(route, { ...requestExport, revision: nextSaved.revision })
  assert.equal(damagedJob.status, 202, await damagedJob.clone().text())
  const damagedId = (await damagedJob.json()).id
  try {
    await storage.put(stored.key, altered, 'video/mp4')
    await renderExports()
    const refused = await payload.findByID({
      collection: 'media-edit-exports',
      id: damagedId,
      ...access,
    })
    assert.equal(refused.state, 'failed', 'a changed original must not publish a derivative')
    assert.equal(
      (await GET(new Request(route + '&exportDownload=' + damagedId, { headers: auth }))).status,
      404,
    )
  } finally {
    await storage.put(stored.key, storedOriginal, 'video/mp4')
  }
  console.log('PASS export worker rejected changed original bytes and made no download')
  console.log(
    'PASS authenticated Studio route: clip-pinned dedup, media/range/no-store, owner, CSRF, origin, and stale-revision checks',
  )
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
  if (longAsset && longActor) {
    const longAuth = await credentials(longActor.email)
    const created = await post(
      endpoint,
      {
        action: 'create',
        document: {
          ...blankDocument,
          title: 'Near-end longer footage',
        },
      },
      longAuth,
    )
    assert.equal(created.status, 201, await created.clone().text())
    const longBlank = await created.json()
    const target = endpoint + '&id=' + longBlank.id
    const action = {
      action: 'source.append-long-edit-window',
      revision: longBlank.revision,
      operation: { assetId: longAsset.id, startFrame: 1919, endFrame: 1979 },
    }
    assert.equal((await post(target, action, otherAuth)).status, 404)
    assert.equal((await post(target, action, { Host: new URL(origin).host })).status, 403)
    assert.equal(
      (await post(target, { ...action, revision: longBlank.revision + 1 }, longAuth)).status,
      409,
    )
    assert.equal(
      (
        await post(
          target,
          { ...action, operation: { ...action.operation, assetId: asset.id } },
          longAuth,
        )
      ).status,
      404,
    )
    let editor: Page | undefined
    if (browser) {
      const context = await browser.newContext()
      await context.addCookies(
        longAuth.Cookie.split('; ').map((cookie) => {
          const split = cookie.indexOf('=')
          return {
            name: cookie.slice(0, split),
            value: cookie.slice(split + 1),
            url: origin,
            httpOnly: cookie.startsWith('renegade-member='),
          }
        }),
      )
      await context.route(/^https?:/, (request) =>
        new URL(request.request().url()).origin === origin ? request.continue() : request.abort(),
      )
      editor = await context.newPage()
      editor.setDefaultTimeout(45_000)
      await editor.goto(
        origin + '/studio/media-edit?format=video-project-v2&project=' + longBlank.id,
        { timeout: 120_000, waitUntil: 'domcontentloaded' },
      )
      await editor.getByRole('button', { name: 'Reject non-essential' }).click()
      await editor.getByLabel('Your MP4 videos').selectOption({ label: 'Long Acceptance' })
      await editor.getByLabel('Longer footage', { exact: true }).check()
      await editor.getByLabel('Cut start frame').fill('1919')
      await editor.getByLabel('Cut end frame (not included)').fill('1979')
      const pending = editor.waitForResponse(
        (r) => r.url() === target && r.request().method() === 'POST',
      )
      await editor.getByRole('button', { name: 'Check and add cut' }).click()
      const response = await pending
      assert.equal(response.status(), 202, await response.text())
      await expect(editor.getByText('Preparing the editing copy.', { exact: false })).toBeVisible()
    } else {
      const pending = await post(target, action, longAuth)
      assert.equal(pending.status, 202, await pending.clone().text())
      assert.deepEqual(await pending.json(), { preparation: 'queued' })
    }
    const again = await post(target, action, longAuth)
    assert.equal(again.status, 202)
    const jobRows = await payload.db.pool.query(
      'SELECT id, job_id FROM creator_edit_proxy_jobs WHERE owner_id=$1',
      [longActor.memberId],
    )
    assert.equal(jobRows.rowCount, 1)
    const jobId = jobRows.rows[0].job_id
    await runQueueOnce(payload, {
      queue: 'media-heavy',
      schedules: false,
      where: { id: { equals: jobId } },
      limit: 1,
      sequential: true,
    })
    let cut
    if (editor) {
      const completed = editor.waitForResponse(
        (r) => r.url() === target && r.request().method() === 'POST',
      )
      await editor.getByRole('button', { name: 'Check and add cut' }).click()
      const response = await completed
      assert.equal(response.status(), 200, await response.text())
      cut = await response.json()
    } else {
      const added = await post(target, action, longAuth)
      assert.equal(added.status, 200, await added.clone().text())
      cut = await added.json()
    }
    assert.equal(cut.revision, longBlank.revision + 1)
    assert.equal(cut.media[0].checksum, longAsset.checksum)
    assert.equal(cut.media[0].durationFrames, 1980)
    assert.equal(cut.media[0].proxyAssetId, undefined)
    const clip = cut.sequences[0].tracks[0].clips[0]
    const indexUrl = target + '&editCopy=index&revision=' + cut.revision + '&clip=' + clip.id
    const indexResponse = await GET(new Request(indexUrl, { headers: longAuth }))
    assert.equal(indexResponse.status, 200, await indexResponse.clone().text())
    const indexProof = await indexResponse.json()
    assert.equal(indexProof.sourceStartFrame, 1919)
    assert.equal(indexProof.frames, 60)
    assert.equal(indexProof.sourceFrames, undefined)
    assert.equal(indexProof.body, undefined)
    assert.equal((await GET(new Request(indexUrl, { headers: otherAuth }))).status, 404)
    assert.equal(
      (await GET(new Request(indexUrl, { headers: { Host: new URL(origin).host } }))).status,
      401,
    )
    assert.equal((await post(target, action, longAuth)).status, 409)
    const checkedSource = await ownedEditSource(payload, longActor, longAsset.id)
    const persistedMaster = await mediaStorage(app).get(checkedSource.key)
    assert(persistedMaster)
    assert.equal(
      'sha256:' + createHash('sha256').update(persistedMaster).digest('hex'),
      longAsset.checksum,
    )
    if (editor) {
      await editor.reload({ timeout: 120_000, waitUntil: 'domcontentloaded' })
      await editor.getByRole('button', { name: 'Open editing copy' }).click()
      if (includeLongSound) {
        const player = editor.getByLabel('Lightweight saved clip')
        const decoded = await player.evaluate(async (video: HTMLVideoElement) => {
          const ctx = new AudioContext({ sampleRate: 48000 })
          try {
            const response = await fetch(video.currentSrc || video.src, {
              credentials: 'same-origin',
            })
            if (!response.ok) throw new Error('Private playback copy not available')
            const audio = await ctx.decodeAudioData(await response.arrayBuffer())
            const channel = audio.getChannelData(0)
            const cues: number[] = []
            let previous = -1000
            for (let start = 0; start + 192 <= channel.length; start += 192) {
              let energy = 0
              for (let j = start; j < start + 192; j++) energy += channel[j] ** 2
              if (energy > 192 * (3000 / 32768) ** 2) {
                if (start - previous > 192) cues.push(start)
                previous = start
              }
            }
            return { cues, channels: audio.numberOfChannels, muted: video.muted }
          } finally {
            await ctx.close()
          }
        })
        assert.equal(decoded.muted, false)
        assert.equal(decoded.channels, 1)
        assert.equal(decoded.cues.length, 2)
        for (const [i, cue] of decoded.cues.entries())
          assert(Math.abs(cue - [12800, 60800][i]) <= 192)
      }
      await editor.getByRole('button', { name: 'Scrub by frame' }).click()
      const slider = editor.getByRole('slider', { name: 'Editing-copy frame' })
      const canvas = editor.getByLabel('Exact editing-copy picture')
      await expect(editor.getByText('Showing source frame 1919', { exact: true })).toBeVisible()
      await slider.press('End')
      for (let offset = 59; offset >= 0; offset--) {
        if (offset !== 59) await slider.press('ArrowLeft')
        await expect(
          editor.getByText('Showing source frame ' + (1919 + offset), { exact: true }),
        ).toBeVisible()
        const visualFrame = await canvas.evaluate((node: HTMLCanvasElement) => {
          const pixels = node.getContext('2d')!
          let value = 0
          for (let bit = 0; bit < 12; bit++) {
            const [r, g, b] = pixels.getImageData(bit * 4 + 2, 5, 1, 1).data
            if (r + g + b > 384) value |= 1 << bit
          }
          return value
        })
        assert.equal(visualFrame, 1919 + offset)
      }
      await editor.getByRole('button', { name: 'Close editing copy' }).click()
      console.log(
        'PASS mounted Studio Chrome: exact 60/60 near-end frames from a privately queued longer cut',
      )
    }
    const privateCopy = 'private-edit-proxies/' + jobRows.rows[0].id + '.mp4'
    await mediaStorage(app).remove(privateCopy)
    assert.equal(await mediaStorage(app).exists(privateCopy), false)
    let longExportId: string
    if (editor) {
      const pending = editor.waitForResponse(
        (r) => r.url() === target && r.request().method() === 'POST',
      )
      await editor.getByRole('button', { name: 'Export saved video MP4' }).click()
      const res = await pending
      assert.equal(res.status(), 202, await res.text())
      longExportId = (await res.json()).id
    } else {
      const res = await post(
        target,
        { action: 'export', revision: cut.revision, profile: 'native-still-v2' },
        longAuth,
      )
      assert.equal(res.status, 202, await res.clone().text())
      longExportId = (await res.json()).id
    }
    await renderExports()
    const longExport = await payload.findByID({
      collection: 'media-edit-exports',
      id: longExportId,
      ...access,
    })
    assert.equal(
      longExport.state,
      'ready',
      longExport.error ?? 'long original export did not finish',
    )
    const longDownload = target + '&exportDownload=' + longExportId
    const longFile = join(dir, 'long-original-cut.mp4')
    if (editor) {
      await editor.getByRole('button', { name: 'Refresh exports' }).click()
      const event = editor.waitForEvent('download')
      await editor.getByRole('link', { name: 'Download revision ' + cut.revision + ' MP4' }).click()
      await (await event).saveAs(longFile)
      await editor.context().close()
    } else {
      const res = await GET(new Request(longDownload, { headers: longAuth }))
      assert.equal(res.status, 200)
      await writeFile(longFile, new Uint8Array(await res.arrayBuffer()))
    }
    const { stdout: renderedFrames } = await exec(
      resolveFfmpegBinary(),
      [
        '-v',
        'error',
        '-threads',
        '2',
        '-i',
        longFile,
        '-vf',
        'crop=96:20:0:0,format=gray',
        '-filter_threads',
        '1',
        '-threads',
        '1',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 256 * 1024 },
    )
    assert.equal(renderedFrames.byteLength, 60 * 1920)
    for (let frame = 0; frame < 60; frame++) {
      let marker = 0
      for (let bit = 0; bit < 12; bit++) {
        if (renderedFrames[frame * 1920 + 10 * 96 + bit * 8 + 4] > 128) marker |= 1 << bit
      }
      assert.equal(marker, 1919 + frame)
    }
    if (includeLongSound) await assertLongSound(longFile)
    assert.equal((await GET(new Request(longDownload, { headers: otherAuth }))).status, 404)
    assert.deepEqual(await mediaStorage(app).get(checkedSource.key), persistedMaster)
    console.log(
      'PASS longer original-backed 720p download with editing copy removed; 60/60 visible frame identities',
    )
    console.log(
      'PASS signed-in longer cut: one durable job, original pinned, stale and foreign access refused, private index ready',
    )
  }
} finally {
  await browser?.close()
  await payload.destroy()
  await rm(dir, { recursive: true, force: true })
}
process.exit(0)
