import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import config from '../../src/payload.config'
import {
  normalizeStockCandidate,
  stockAcquisition,
  stockAcquisitionContext,
  STOCK_ACQUISITION_KEY,
} from '../../src/modules/media/stock-media-contract'
import { exportPortableSite } from '../../src/modules/portability/site-export'

let payload: Payload
let siteId: string
let ordinarySiteId: string

async function makeSite(label: string) {
  const suffix = randomUUID().slice(0, 8)
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: `SP12C ${label} ${suffix}`,
      slug: `sp12c-${label}-${suffix}`,
      lifecycle: 'active',
    },
    overrideAccess: true,
  } as never)
  return String(site.id)
}

beforeAll(async () => {
  payload = await getPayload({ config })
  siteId = await makeSite('stock')
  ordinarySiteId = await makeSite('ordinary')
})
afterAll(async () => {
  await payload?.db.destroy?.()
})

describe('SP-12C acquisition receipts on the canonical DAM', () => {
  it('refuses caller-forged receipts, protects stored metadata and denies transferable export before a missing original is read', async () => {
    const candidate = normalizeStockCandidate('pexels', 'image', {
      id: 123,
      url: 'https://www.pexels.com/photo/synthetic-123/',
      photographer: 'Synthetic fixture creator',
      src: {
        large: 'https://images.pexels.com/photo-123.jpg',
        medium: 'https://images.pexels.com/preview-123.jpg',
      },
    })!
    const receipt = stockAcquisition(
      candidate,
      { siteId, connectionId: 'fixture-only-connection' },
      '2026-12-24T00:00:00.000Z',
    )
    const data = {
      site: siteId,
      title: 'Synthetic stock image',
      kind: 'image',
      storageProvider: 'local',
      storageLocation: 'private/nonexistent-stock-fixture.png',
      publicPolicy: 'private',
      rightsStatus: 'pending',
      originalExportAllowed: false,
      customMetadata: { [STOCK_ACQUISITION_KEY]: receipt },
    }
    await expect(
      payload.create({ collection: 'media-assets', data, overrideAccess: true } as never),
    ).rejects.toThrow(/authorized import service/)
    const asset = await payload.create({
      collection: 'media-assets',
      data,
      overrideAccess: true,
      context: stockAcquisitionContext(receipt),
    } as never)
    const assetId = String(asset.id)
    const update = (value: Record<string, unknown>) =>
      payload.update({
        collection: 'media-assets',
        id: assetId,
        data: value,
        overrideAccess: true,
      } as never)
    await expect(update({ customMetadata: {} })).rejects.toThrow(/cannot be changed/)
    await expect(
      update({
        customMetadata: { [STOCK_ACQUISITION_KEY]: { ...receipt, redistribution: 'allowed' } },
      }),
    ).rejects.toThrow(/cannot be changed/)
    await expect(update({ originalExportAllowed: true })).rejects.toThrow(/not authorized/)
    const updated = await update({
      title: 'Renamed safely',
      customMetadata: { [STOCK_ACQUISITION_KEY]: receipt, note: 'ordinary metadata' },
    })
    expect(updated).toMatchObject({ title: 'Renamed safely' })
    const persisted = await payload.findByID({
      collection: 'media-assets',
      id: assetId,
      depth: 0,
      overrideAccess: true,
    })
    expect(persisted).toMatchObject({
      originalExportAllowed: false,
      customMetadata: { [STOCK_ACQUISITION_KEY]: receipt, note: 'ordinary metadata' },
    })
    await expect(exportPortableSite(payload, siteId)).rejects.toThrow(
      /Stock-media original is not authorized for transferable export/,
    )
  })

  it('leaves a site with no stock acquisitions exportable', async () => {
    const manifest = await exportPortableSite(payload, ordinarySiteId)
    expect(manifest).toBeTruthy()
  })
})
