import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import sharp from 'sharp'
import fixture from '../fixtures/app-pro-v1/reader-a.json'
import { AppSpecSchema, canonicalAppJSON } from '@/modules/app-builder/contracts'
import { renderAndroidBuildProject } from '@/modules/app-builder/android-offline-build'
import { draftSubmissionPacket } from '@/modules/app-builder/submission-desk'
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
describe('APP-06A offline submission preparation', () => {
  it('binds actual generated source but never pretends to inspect a built package or approve a store submission', async () => {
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
    const specDigest = sha(canonicalAppJSON(spec))
    const project = await renderAndroidBuildProject({
      spec,
      specDigest,
      icon: image,
      splash: image,
    })
    const packet = draftSubmissionPacket(spec, specDigest, 'android', project)
    expect(packet).toMatchObject({
      schema: 1,
      platform: 'android',
      packageId: spec.androidId,
      specDigest,
      source: {
        digest: project.digest,
        permissions: expect.arrayContaining(['android.permission.INTERNET']),
      },
      artifact: null,
      submission: { state: 'not-submitted' },
      readiness: 'blocked',
    })
    expect(packet.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'built-permissions', status: 'not-verified' }),
        expect.objectContaining({ id: 'independent-signer', status: 'not-verified' }),
      ]),
    )
    expect(draftSubmissionPacket(spec, specDigest, 'android', project)).toEqual(packet)
    expect(() =>
      draftSubmissionPacket(
        { ...spec, versionCode: spec.versionCode + 1 },
        specDigest,
        'android',
        project,
      ),
    ).toThrow()
    expect(() =>
      draftSubmissionPacket(spec, specDigest, 'android', {
        ...project,
        specDigest: '0'.repeat(64),
      }),
    ).toThrow()
  })
})
