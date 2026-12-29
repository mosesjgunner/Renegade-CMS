import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { AppSpecSchema, canonicalAppJSON } from '@/modules/app-builder/contracts'
import { renderAndroidProject, androidToolchain } from '@/modules/app-builder/android-template'
import reader from '../fixtures/app-pro-v1/reader-a.json'
import staff from '../fixtures/app-pro-v1/staff-b.json'

const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
async function fixture(base: typeof reader | typeof staff) {
  const icon = await sharp({
    create: { width: 512, height: 512, channels: 3, background: '#336699' },
  })
    .png()
    .toBuffer()
  const splash = await sharp({
    create: { width: 512, height: 768, channels: 3, background: '#778899' },
  })
    .png()
    .toBuffer()
  const spec = AppSpecSchema.parse({
    ...base,
    icon: { ...base.icon, sha256: sha(icon) },
    splash: { ...base.splash, sha256: sha(splash) },
  })
  return { spec, icon, splash, specDigest: sha(canonicalAppJSON(spec)) }
}
describe('APP-02 locked Android source renderer', () => {
  it('produces byte-identical inputs and distinct immutable app identities, no credentials or dynamic dependencies', async () => {
    const a = await fixture(reader),
      b = await fixture(staff)
    const first = await renderAndroidProject(a),
      second = await renderAndroidProject(a),
      other = await renderAndroidProject(b)
    expect(first.digest).toBe(second.digest)
    expect(first.files).toEqual(second.files)
    expect(first.digest).not.toBe(other.digest)
    const manifest = first.files['app/src/main/AndroidManifest.xml'].toString()
    expect(manifest).toContain('reader.example.test')
    expect(manifest).toContain('com.example.reader')
    expect(manifest).not.toContain('android.permission.')
    expect(first.files['app/build.gradle'].toString()).toContain(
      "applicationId 'com.example.reader'",
    )
    expect(other.files['app/build.gradle'].toString()).toContain(
      "applicationId 'com.example.staff'",
    )
    expect(first.files['gradle/wrapper/gradle-wrapper.properties'].toString()).toContain(
      androidToolchain.gradleDistributionSha256,
    )
    expect(first.files['app/src/main/assets/app-spec.json'].toString()).toContain('reader-a')
    expect(
      Object.keys(first.files).every(
        (path) => !path.startsWith('/') && !path.split('/').includes('..'),
      ),
    ).toBe(true)
    expect(first.files['app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'].length).toBeGreaterThan(
      100,
    )
    expect(
      first.files['app/src/main/java/org/renegade/nativeapp/MainActivity.java'].toString(),
    ).not.toContain('WebView')
  })
  it('rejects spoofed bytes, stale frozen spec digest, missing platform and untrusted package modes', async () => {
    const a = await fixture(reader)
    await expect(renderAndroidProject({ ...a, icon: a.splash })).rejects.toThrow()
    await expect(renderAndroidProject({ ...a, specDigest: '0'.repeat(64) })).rejects.toThrow()
    const { androidId: _, ...iosOnly } = a.spec
    await expect(
      renderAndroidProject({ ...a, spec: iosOnly, specDigest: sha(canonicalAppJSON(iosOnly)) }),
    ).rejects.toThrow()
    await expect(
      renderAndroidProject({ ...a, spec: { ...a.spec, androidId: '../escape' } }),
    ).rejects.toThrow()
  })
})

describe('APP-02 offline build preflight', () => {
  it('writes frozen inputs once in a clean root and refuses nonisolated build without side effects', async () => {
    const { materializeAndroidProject, assembleAndroidFixture } = await import(
      '@/modules/app-builder/android-offline-build'
    )
    const { mkdtemp, readFile, rm, stat } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const parent = await mkdtemp(join(tmpdir(), 'native-template-'))
    const root = join(parent, 'fixture')
    try {
      const input = await fixture(reader),
        result = await renderAndroidProject(input)
      await materializeAndroidProject(root, result)
      expect(await readFile(join(root, 'renegade-inputs.json'))).toEqual(
        result.files['renegade-inputs.json'],
      )
      await expect(materializeAndroidProject(root, result)).rejects.toThrow()
      const blocked = join(parent, 'blocked')
      await expect(assembleAndroidFixture(blocked, input, {} as never, false)).rejects.toThrow(
        /isolated/,
      )
      await expect(stat(blocked)).rejects.toThrow()
      const invalid = join(parent, 'invalid-output')
      await expect(
        assembleAndroidFixture(invalid, input, {} as never, true, 'ipa' as never),
      ).rejects.toThrow(/Unsupported Android fixture output/)
      await expect(stat(invalid)).rejects.toThrow()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })
})

describe('APP-05 Android staff source generator', () => {
  it('selects a distinct deterministic staff install with scoped dashboard and editorial actions, without reader data paths', async () => {
    const { renderAndroidBuildProject } = await import(
      '@/modules/app-builder/android-offline-build'
    )
    const input = await fixture(staff)
    const first = await renderAndroidBuildProject(input)
    expect((await renderAndroidBuildProject(input)).digest).toBe(first.digest)
    const root = 'app/src/main/java/org/renegade/nativeapp/'
    const session = first.files[root + 'StaffSession.java'].toString()
    const activity = first.files[root + 'MainActivity.java'].toString()
    const manifest = first.files['app/src/main/AndroidManifest.xml'].toString()
    expect(session).toContain('/api/native/v1/staff/')
    expect(session).toContain(
      'session|staff-dashboard|staff-drafts|staff-editorial|staff-proposals|staff-moderation|staff-upload|staff-jobs',
    )
    expect(session).not.toMatch(/protected-podcast|community-thread|inbox-stream|SharedPreferences/)
    expect(activity).toContain('session.read("staff-dashboard","")')
    expect(activity).toContain('button("Browse drafts"')
    expect(activity).toContain('session.read("staff-drafts",query)')
    expect(activity).toContain('session.read("staff-editorial"')
    expect(activity).toContain('session.read("staff-proposals"')
    expect(activity).toContain('Text preview only')
    expect(activity).toContain('Text diff only')
    expect(activity).toContain('/admin/collections/content/')
    expect(session).toContain(
      'action.matches("staff-editorial|staff-proposals|staff-moderation|staff-upload|staff-jobs")',
    )
    expect(activity).toContain('session.write(path,cmd)')
    expect(activity).toContain('Retry same request')
    expect(activity).toContain('UUID.randomUUID().toString()')
    expect(activity).toContain('plainDocument')
    expect(activity).toContain('Complete original paragraphs')
    expect(activity).toContain('confirmation.dismiss()')
    expect(activity).toContain('if(canPublish)')
    expect(activity).toContain('if(matchesPublish(dto)){button("Publish reviewed revision"')
    expect(activity).toContain('command(dto,"publish-prepare")')
    expect(activity).toContain('command(dto,"publish").put("intentId"')
    expect(activity).toContain('"/publish-confirm?intent="')
    expect(activity).toContain(
      'if(!Uri.parse(url).equals(Uri.parse(result.getString("browserUrl"))))',
    )
    expect(activity).toContain('pendingPublish=null;uncertainPublish=null')
    expect(activity).toContain('session.read("staff-moderation",')
    expect(activity).toContain('session.write("staff-moderation",cmd)')
    expect(activity).toContain('Private moderation reason, required')
    expect(activity).toContain('source shown as plain text')
    expect(activity).toContain('Retry exact request')
    expect(activity).toContain('Intent.ACTION_OPEN_DOCUMENT')
    expect(activity).toContain('digestFile(selection.uri')
    expect(activity).toContain('session.uploadChunk(selection.id')
    expect(session).toContain('setInstanceFollowRedirects(false)')
    expect(session).toContain('staff-upload-chunk?uploadId=')
    expect(session).toContain('X-Upload-Chunk-Sha256')
    expect(activity).toContain('Pause upload')
    expect(activity).toContain('session.read("staff-jobs",q)')
    expect(activity).toContain('session.write("staff-jobs",cmd)')
    expect(activity).toContain('does not run it immediately')
    expect(activity).not.toContain('runByID')
    expect(activity).not.toContain('SharedPreferences')
    expect(activity).toContain('FLAG_SECURE')
    expect(activity).toContain('permissionRevision')
    expect(activity).toContain('onStop(){foreground=false;generation.incrementAndGet();')
    expect(manifest).toContain('com.example.staff')
    expect(manifest).not.toContain('/articles/')
    expect(first.files['app/src/main/assets/fixture.json']).toBeUndefined()
  })
})
