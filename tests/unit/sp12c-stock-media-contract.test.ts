import { describe, expect, it } from 'vitest'
import {
  normalizeStockCandidate,
  stockAcquisition,
  stockAcquisitionContext,
  stockAcquisitionWriteIssue,
  stockTransferIssue,
  validStockAcquisition,
  STOCK_ACQUISITION_KEY,
} from '@/modules/media/stock-media-contract'

const pexelsPhoto = {
  id: 123,
  url: 'https://www.pexels.com/photo/test-123/',
  photographer: 'Synthetic photographer',
  alt: 'Blue landscape',
  src: {
    large: 'https://images.pexels.com/photos/123/example.jpeg',
    medium: 'https://images.pexels.com/photos/123/example.jpeg?w=200',
  },
}
const pixabayImage = {
  id: 456,
  pageURL: 'https://pixabay.com/photos/test-456/',
  user: 'Synthetic contributor',
  tags: 'landscape',
  largeImageURL: 'https://cdn.pixabay.com/photo/example.jpg',
  previewURL: 'https://cdn.pixabay.com/photo/preview.jpg',
}
const pexelsVideo = {
  id: 789,
  url: 'https://www.pexels.com/video/test-789/',
  user: { name: 'Synthetic filmmaker' },
  image: 'https://images.pexels.com/videos/789/preview.jpg',
  video_files: [
    { file_type: 'video/mp4', link: 'https://evil.example/files/video.mp4' },
    { file_type: 'video/mp4', link: 'https://videos.pexels.com/video-files/789/video.mp4' },
  ],
}
const pixabayVideo = {
  id: 321,
  pageURL: 'https://pixabay.com/videos/test-321/',
  user: 'Synthetic director',
  videos: {
    small: {
      url: 'https://cdn.pixabay.com/video/test.mp4',
      thumbnail: 'https://cdn.pixabay.com/video/preview.jpg',
      size: 1024,
    },
  },
}

describe('SP-12C documented stock result fixtures', () => {
  it.each([
    ['pexels', 'image', pexelsPhoto],
    ['pixabay', 'image', pixabayImage],
    ['pexels', 'video', pexelsVideo],
    ['pixabay', 'video', pixabayVideo],
  ] as const)('normalizes %s %s without granting unrestricted rights', (provider, kind, raw) => {
    const result = normalizeStockCandidate(provider, kind, raw)
    expect(result).toMatchObject({ provider, kind, providerId: String(raw.id) })
    const receipt = stockAcquisition(
      result!,
      { siteId: 'site-a', connectionId: 'byok-a' },
      '2026-12-24T00:00:00.000Z',
    )
    expect(receipt).toMatchObject({
      provider,
      kind,
      retention: 'selected-local-use',
      redistribution: 'not-authorized',
    })
    expect(receipt).not.toHaveProperty('directUrl')
  })

  it.each([
    'http://images.pexels.com/123.jpg',
    'https://images.pexels.com.evil.example/123.jpg',
    'https://user:password@images.pexels.com/123.jpg',
    'https://127.0.0.1/123.jpg',
    'https://images.pexels.com:8443/123.jpg',
  ])('refuses an unexpected download destination %s', (url) =>
    expect(
      normalizeStockCandidate('pexels', 'image', {
        ...pexelsPhoto,
        src: { ...pexelsPhoto.src, large: url },
      }),
    ).toBeNull(),
  )
  it('rejects missing creator, unsafe source, huge video and malformed identity', () => {
    expect(
      normalizeStockCandidate('pexels', 'image', { ...pexelsPhoto, photographer: '' }),
    ).toBeNull()
    expect(
      normalizeStockCandidate('pixabay', 'image', {
        ...pixabayImage,
        pageURL: 'https://evil.example/photos/456',
      }),
    ).toBeNull()
    expect(normalizeStockCandidate('pixabay', 'image', { ...pixabayImage, id: -1 })).toBeNull()
    expect(
      normalizeStockCandidate('pixabay', 'video', {
        ...pixabayVideo,
        videos: { small: { ...pixabayVideo.videos.small, size: 26 * 1024 * 1024 } },
      }),
    ).toBeNull()
    expect(
      normalizeStockCandidate('pixabay', 'video', {
        ...pixabayVideo,
        videos: { small: { ...pixabayVideo.videos.small, size: -1 } },
      }),
    ).toBeNull()
  })
})

describe('SP-12C immutable acquisition rights', () => {
  const candidate = normalizeStockCandidate('pexels', 'image', pexelsPhoto)!
  const receipt = stockAcquisition(
    candidate,
    { siteId: 'site-a', connectionId: 'byok-a' },
    '2026-12-24T00:00:00.000Z',
  )
  const data = {
    site: 'site-a',
    kind: 'image',
    publicPolicy: 'private',
    rightsStatus: 'pending',
    originalExportAllowed: false,
    customMetadata: { [STOCK_ACQUISITION_KEY]: receipt },
  }
  const context = stockAcquisitionContext(receipt)

  it('does not accept caller-written provenance or cross-site context', () => {
    expect(stockAcquisitionWriteIssue({ operation: 'create', data })).toMatch(/authorized import/)
    expect(
      stockAcquisitionWriteIssue({
        operation: 'create',
        data,
        context: JSON.parse(JSON.stringify(context)),
      }),
    ).toMatch(/authorized import/)
    expect(
      stockAcquisitionWriteIssue({
        operation: 'create',
        data: { ...data, site: 'site-b' },
        context,
      }),
    ).toMatch(/authorized import/)
    expect(
      stockAcquisitionWriteIssue({
        operation: 'create',
        data: { ...data, publicPolicy: 'published-use' },
        context,
      }),
    ).toMatch(/authorized import/)
    expect(
      stockAcquisitionWriteIssue({
        operation: 'create',
        data: { ...data, originalExportAllowed: true },
        context,
      }),
    ).toMatch(/authorized import/)
    expect(stockAcquisitionWriteIssue({ operation: 'create', data, context })).toBeUndefined()
  })
  it('preserves the receipt on ordinary edits and refuses editing, clearing or replacing it', () => {
    expect(
      stockAcquisitionWriteIssue({
        operation: 'update',
        originalDoc: data,
        data: { title: 'New title' },
      }),
    ).toBeUndefined()
    expect(
      stockAcquisitionWriteIssue({
        operation: 'update',
        originalDoc: data,
        data: { customMetadata: { [STOCK_ACQUISITION_KEY]: receipt, userNote: 'ok' } },
      }),
    ).toBeUndefined()
    expect(
      stockAcquisitionWriteIssue({
        operation: 'update',
        originalDoc: data,
        data: { customMetadata: {} },
      }),
    ).toMatch(/cannot be changed/)
    expect(
      stockAcquisitionWriteIssue({
        operation: 'update',
        originalDoc: data,
        data: {
          customMetadata: { [STOCK_ACQUISITION_KEY]: { ...receipt, redistribution: 'allowed' } },
        },
      }),
    ).toMatch(/cannot be changed/)
    expect(
      stockAcquisitionWriteIssue({
        operation: 'update',
        originalDoc: data,
        data: { originalExportAllowed: true },
      }),
    ).toMatch(/not authorized/)
    expect(
      stockAcquisitionWriteIssue({
        operation: 'update',
        originalDoc: data,
        data: { kind: 'video' },
      }),
    ).toMatch(/kind cannot/)
    expect(
      stockAcquisitionWriteIssue({
        operation: 'update',
        originalDoc: data,
        data: { site: 'site-b' },
      }),
    ).toMatch(/another site/)
  })
  it('refuses stale, malformed and injected receipts before transferable export', () => {
    expect(stockTransferIssue(data)).toMatch(/not authorized/)
    expect(
      stockTransferIssue({
        customMetadata: { [STOCK_ACQUISITION_KEY]: { ...receipt, policyVersion: 'old' } },
      }),
    ).toMatch(/needs review/)
    expect(validStockAcquisition({ ...receipt, apiKey: 'secret' })).toBe(false)
    expect(validStockAcquisition({ ...receipt, acquiredAt: '2026-02-31T00:00:00.000Z' })).toBe(
      false,
    )
    expect(stockTransferIssue({ customMetadata: { ordinaryNote: true } })).toBeUndefined()
    expect(stockTransferIssue({})).toBeUndefined()
  })
})
