import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { AppSpecSchema, canonicalAppJSON } from '@/modules/app-builder/contracts'
import { renderAndroidReaderProject } from '@/modules/app-builder/android-reader-template'
import fixture from '../fixtures/app-pro-v1/reader-a.json'
const sha = (v: Buffer | string) => createHash('sha256').update(v).digest('hex')
describe('APP-04 Android reader source generator', () => {
  it('binds actual native v1 routes, public cache, same-origin TLS and no WebView', async () => {
    const image = await sharp({
      create: { width: 512, height: 512, channels: 3, background: '#336699' },
    })
      .png()
      .toBuffer()
    const spec = AppSpecSchema.parse({
      ...fixture,
      icon: { ...fixture.icon, sha256: sha(image) },
      splash: { ...fixture.splash, sha256: sha(image) },
    })
    const input = { spec, specDigest: sha(canonicalAppJSON(spec)), icon: image, splash: image }
    const a = await renderAndroidReaderProject(input),
      b = await renderAndroidReaderProject(input)
    expect(a.digest).toBe(b.digest)
    const java = a.files['app/src/main/java/org/renegade/nativeapp/MainActivity.java'].toString()
    expect(java).toContain('/api/native/v1/reader/')
    expect(java).toContain('setInstanceFollowRedirects(false)')
    expect(java).toContain('If-None-Match')
    expect(java).toContain('case 404')
    expect(java).not.toContain('WebView')
    expect(java).not.toContain('Authorization')
    const session =
      a.files['app/src/main/java/org/renegade/nativeapp/ReaderSession.java'].toString()
    const pkce = a.files['app/src/main/java/org/renegade/nativeapp/ReaderPkce.java'].toString()
    expect(pkce).toContain('MessageDigest.isEqual')
    expect(pkce).toContain('String v=verifier,s=state;clear();')
    expect(session).toContain('pkce.claim(link,System.currentTimeMillis())')
    expect(session).toContain('setInstanceFollowRedirects(false)')
    expect(session).toContain('setUseCaches(false)')
    expect(session).toContain('Authorization","Bearer ')
    expect(session).not.toContain('SharedPreferences')
    expect(session).not.toMatch(/import android\.webkit|new WebView/)
    expect(java).toContain('privateIo=Executors.newSingleThreadExecutor()')
    expect(java).toContain('Request account deletion in browser')
    expect(java).toContain('FLAG_SECURE')
    expect(java).toContain('Retry same request')
    expect(java).toContain('community-thread-create')
    expect(java).toContain('community-terms')
    expect(java).toContain('session.dispose()')
    expect(java).toContain('protected-podcasts')
    expect(java).toContain('Review physical cart')
    expect(java).toContain('store-review')
    expect(java).toContain('store-handoff')
    expect(java).toContain('store-confirm')
    expect(java).toContain('handoff=')
    expect(java).toContain('No order has been placed')
    expect(session).toContain('push-preferences|store-review')
    expect(session).toContain('inbox-mark-read|store-handoff')
    expect(java).toContain('Notification preferences')
    expect(java).toContain('Push delivery is not configured yet')
    expect(java).toContain('Marketing alerts are disabled.')
    expect(java).not.toContain('requestPermissions(')
    expect(session).toContain('push-preferences|inbox-mark-read')
    expect(session).toContain('endpoint+"inbox-stream"')
    expect(session).toContain('failures>=3')
    expect(java).toContain('session.new InboxWatch()')
    expect(java).toContain('inboxIo.shutdownNow()')
    expect(java).toContain('Unread on this page')
    expect(java).toContain('ReaderProtectedDataSource')
    expect(java).toContain('onStop(){stopProtected()')
    expect(session).toContain('X-Renegade-Audio-Revision')
    const range = a.files['app/src/main/java/org/renegade/nativeapp/ReaderRange.java'].toString()
    const source =
      a.files['app/src/main/java/org/renegade/nativeapp/ReaderProtectedDataSource.java'].toString()
    expect(range).toContain('status!=206')
    expect(range).toContain('expectedRevision.equals(revision)')
    expect(source).toContain('Arrays.fill(bytes,(byte)0)')
    expect(source).not.toContain('File')
    const { renderAndroidBuildProject } = await import(
      '@/modules/app-builder/android-offline-build'
    )
    expect((await renderAndroidBuildProject(input)).digest).toBe(a.digest)

    const manifest = a.files['app/src/main/AndroidManifest.xml'].toString()
    expect(manifest).toContain('android.permission.INTERNET')
    expect(manifest).not.toContain('android.permission.RECORD_AUDIO')
  })
})
