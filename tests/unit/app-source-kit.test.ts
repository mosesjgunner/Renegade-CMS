import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import fixture from '../fixtures/app-pro-v1/reader-a.json'
import { AppSpecSchema, canonicalAppJSON } from '@/modules/app-builder/contracts'
import {
  deterministicSourceZip,
  renderAndroidSourceKit,
} from '@/modules/app-builder/app-source-kit'
const sha = (v: Buffer | string) => createHash('sha256').update(v).digest('hex')
function localEntries(bytes: Buffer) {
  const entries = new Map<string, Buffer>()
  let p = 0
  while (bytes.readUInt32LE(p) === 0x04034b50) {
    const size = bytes.readUInt32LE(p + 18),
      n = bytes.readUInt16LE(p + 26),
      extra = bytes.readUInt16LE(p + 28)
    const name = bytes.subarray(p + 30, p + 30 + n).toString(),
      start = p + 30 + n + extra
    entries.set(name, bytes.subarray(start, start + size))
    p = start + size
  }
  expect(bytes.readUInt32LE(p)).toBe(0x02014b50)
  return entries
}
describe('owner Android source kit contract (not an APK)', () => {
  it('writes bounded deterministic source-only ZIP, refuses unsafe paths, and includes exact generated project receipt', async () => {
    const root = {
      'b.txt': Buffer.from('second'),
      'a.txt': Buffer.from('first'),
    }
    const zipped = deterministicSourceZip(root)
    expect(
      zipped.equals(
        deterministicSourceZip({
          'a.txt': root['a.txt'],
          'b.txt': root['b.txt'],
        }),
      ),
    ).toBe(true)
    expect([...localEntries(zipped).keys()]).toEqual(['a.txt', 'b.txt'])
    expect(() => deterministicSourceZip({ '../private': Buffer.from('x') })).toThrow()
    expect(() => deterministicSourceZip({ '/private': Buffer.from('x') })).toThrow()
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
    const input = {
      spec,
      specDigest: sha(canonicalAppJSON(spec)),
      icon: image,
      splash: image,
    }
    const a = await renderAndroidSourceKit(input),
      b = await renderAndroidSourceKit(input)
    expect(a.bytes.equals(b.bytes)).toBe(true)
    expect(a.digest).toBe(sha(a.bytes))
    const files = localEntries(a.bytes)
    expect(files.get('app/src/main/AndroidManifest.xml')?.toString()).toContain('uses-permission')
    expect(files.get('app/src/main/java/org/renegade/nativeapp/MainActivity.java')).toBeTruthy()
    expect(files.get('README-source-kit.txt')?.toString()).toContain('NOT an APK')
    expect(JSON.parse(files.get('renegade-inputs.json')!.toString()).specDigest).toBe(
      input.specDigest,
    )
    expect(
      [...files.keys()].some((k) => /\.apk$|\.aab$|\.keystore$|gradle-wrapper\.jar$/.test(k)),
    ).toBe(false)
    await expect(renderAndroidSourceKit({ ...input, icon: Buffer.from('wrong') })).rejects.toThrow()
  })
})
