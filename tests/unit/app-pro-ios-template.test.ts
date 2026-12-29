import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import sharp from 'sharp'
import fixture from '../fixtures/app-pro-v1/reader-a.json'
import { AppSpecSchema, canonicalAppJSON } from '@/modules/app-builder/contracts'
import { renderAppleSourceKit } from '@/modules/app-builder/ios-template'
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
describe('APP-03 portable Apple project source, no IPA', () => {
  it('pins identity, source receipt, local scheme, launch and privacy configuration without signing material', async () => {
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
    const a = await renderAppleSourceKit(input),
      b = await renderAppleSourceKit(input)
    expect(a.bytes.equals(b.bytes)).toBe(true)
    expect(a.digest).toBe(sha(a.bytes))
    expect(a.files['Renegade.xcodeproj/project.pbxproj'].toString()).toContain(spec.iosId)
    expect(
      a.files['Renegade.xcodeproj/xcshareddata/xcschemes/Renegade.xcscheme'].toString(),
    ).toContain('BuildableReference')
    expect(a.files['Renegade/Info.plist'].toString()).toContain('CFBundleDisplayName')
    expect(a.files['Renegade/en-US.lproj/InfoPlist.strings'].toString()).toContain(spec.name)
    expect(a.files['Renegade.xcodeproj/project.pbxproj'].toString()).toContain('PBXVariantGroup')
    expect(a.files['Renegade/Renegade.entitlements'].toString()).toContain(
      'applinks:reader.example.test',
    )
    expect(a.files['Renegade/PrivacyInfo.xcprivacy'].toString()).toContain('NSPrivacyTracking')
    expect(a.files['Renegade/NativeApp.swift'].toString()).toContain('/api/native/v1/reader/')
    const swift = a.files['Renegade/NativeApp.swift'].toString()
    expect(swift).toContain(
      'let audience: String; let kind: String; let title: String; let summary: String',
    )
    expect(swift).toContain('func search(_ query: String)')
    expect(swift).toContain('URLQueryItem(name:"q",value:normalized)')
    expect(swift).toContain('guard generation == token')
    expect(swift).toContain('ArticleView(spec:spec, id:item.id)')
    expect(swift).toContain('completionHandler(nil)')
    expect(swift).toContain('func podcasts() async throws -> [PublicPodcast]')
    expect(swift).toContain('AVAssetResourceLoaderDelegate')
    expect(swift).toContain('renegade-audio://local/')
    expect(swift).toContain('http.statusCode == 206')
    expect(swift).toContain('Content-Range')
    expect(swift).toContain('revision == etag')
    expect(swift).toContain('configuration.urlCredentialStorage=nil')
    expect(swift).toContain('pending.count < 4')
    expect(swift).toContain('data.count < Int(length)')
    expect(swift).toContain('setCategory(.playback,mode:.spokenAudio)')
    expect(a.files['Renegade/Info.plist'].toString()).toContain(
      '<key>UIBackgroundModes</key><array><string>audio</string></array>',
    )
    expect(swift).not.toContain('AVPlayer(url:')
    expect(swift).toContain('ASWebAuthenticationSession')
    expect(swift).toContain('SecRandomCopyBytes')
    expect(swift).toContain('SHA256.hash')
    expect(swift).toContain('attempt=nil;exchanging=true')
    expect(swift).toContain('equalNativeState(state,claim.state)')
    expect(swift).toContain('refreshTask=task')
    expect(swift).toContain('validSession(session,device:candidate.device)')
    expect(swift).toContain('urlCredentialStorage=nil')
    expect(swift).not.toContain('WKWebView')
    expect(swift).not.toContain('UserDefaults')
    expect(swift).toContain('struct NativeProtectedArticle:Decodable,Sendable')
    expect(swift).toContain('!offlineAllowed')
    expect(swift).toContain('protected-podcast-audio')
    expect(swift).toContain('X-Renegade-Audio-Revision')
    expect(swift).toContain('length<=256*1024')
    expect(swift).toContain('ProtectedAudioRangeClient')
    expect(swift).toContain('playback.stop()')
    expect(swift).toContain('safeNativeReaderPath')
    expect(swift).toContain('navigationDestination(item:$linkedArticle)')
    expect(swift).toContain('profile:NativeProfileInfo?')

    expect(a.files['Renegade/Info.plist'].toString()).toContain(
      '<key>CFBundleURLSchemes</key><array><string>' + spec.iosId + '</string></array>',
    )
    expect(
      Object.keys(a.files).some((p) => /\.ipa$|\.p12$|\.mobileprovision$|\.xcarchive$/.test(p)),
    ).toBe(false)
    expect(a.files['README-source-kit.txt'].toString()).toContain('NOT an IPA')
    await expect(renderAppleSourceKit({ ...input, icon: Buffer.from('wrong') })).rejects.toThrow()
    for (const origin of ['https://reader.example.test:8443', 'https://127.0.0.1']) {
      const invalid = AppSpecSchema.parse({ ...spec, origin })
      await expect(
        renderAppleSourceKit({
          ...input,
          spec: invalid,
          specDigest: sha(canonicalAppJSON(invalid)),
        }),
      ).rejects.toThrow()
    }
    const declared = AppSpecSchema.parse({
      ...spec,
      usageDescriptions: [
        {
          locale: spec.locale,
          permissions: [{ permission: 'microphone', description: 'Record approved audio.' }],
        },
      ],
    })
    const source = await renderAppleSourceKit({
      ...input,
      spec: declared,
      specDigest: sha(canonicalAppJSON(declared)),
    })
    expect(source.files['Renegade/Info.plist'].toString()).toContain(
      '<key>NSMicrophoneUsageDescription</key><string>Record approved audio.</string>',
    )
    expect(source.files['Renegade/en-US.lproj/InfoPlist.strings'].toString()).toContain(
      'Record approved audio.',
    )
  })
})
