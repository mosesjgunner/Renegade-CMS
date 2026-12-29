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
