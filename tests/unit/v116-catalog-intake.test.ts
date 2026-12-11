import { describe, expect, it } from 'vitest'
import { classifyCatalogManifest } from '@/modules/creator-catalog/contracts'
import { readCatalogManifest } from '@/modules/creator-catalog/intake'
import { MAX_CATALOG_MANIFEST_BYTES } from '@/modules/creator-catalog/intake-limits'

function body(value: unknown) {
  return request(JSON.stringify(value))
}

function request(value: string) {
  return new Request('https://catalog.test', { method: 'POST', body: value })
}

const manifest = {
  formatVersion: 1,
  source: 'synthetic career',
  series: [
    {
      sourceId: 'series',
      title: 'Series',
      items: [
        { sourceId: 'one', kind: 'article', title: 'One' },
        { sourceId: 'two', kind: 'video', title: 'Two', rightsStatus: 'unknown' },
        { sourceId: 'three', kind: 'gallery', title: 'Three', consentStatus: 'missing' },
      ],
    },
  ],
}

describe('Creator catalog intake', () => {
  it('preserves known fields and flags missing consent and unverified rights', async () => {
    const parsed = await readCatalogManifest(body(manifest))
    expect(parsed).toEqual(manifest)
    expect(classifyCatalogManifest(parsed).counts).toEqual({ ready: 1, review: 1, blocked: 1 })
  })

  it('rejects malformed JSON, non-string IDs and unknown root fields', async () => {
    await expect(readCatalogManifest(request('{'))).rejects.toMatchObject({ status: 400 })
    await expect(
      readCatalogManifest(body({ ...manifest, series: [{ ...manifest.series[0], sourceId: 42 }] })),
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      readCatalogManifest(body({ ...manifest, siteId: 'ignored-no' })),
    ).rejects.toMatchObject({
      status: 400,
    })
  })

  it('rejects unknown access settings rather than falling back to public', async () => {
    const series = {
      ...manifest.series[0],
      items: [{ ...manifest.series[0]!.items[0], accessPolicy: 'private' }],
    }
    await expect(
      readCatalogManifest(body({ ...manifest, series: [series] })),
    ).rejects.toMatchObject({
      status: 400,
    })
  })

  it('caps body bytes, nesting and total work count', async () => {
    await expect(
      readCatalogManifest(request('x'.repeat(MAX_CATALOG_MANIFEST_BYTES + 1))),
    ).rejects.toMatchObject({
      status: 413,
    })
    let deep: unknown = 'leaf'
    for (let index = 0; index < 15; index++) deep = [deep]
    await expect(readCatalogManifest(body({ ...manifest, extra: deep }))).rejects.toThrow('nested')
    const series = Object.assign({}, manifest.series[0], {
      items: Array.from({ length: 260 }, () => manifest.series[0]!.items[0]),
    })
    await expect(
      readCatalogManifest(body({ ...manifest, series: [series, series] })),
    ).rejects.toThrow('1 to 500')
  })
})
