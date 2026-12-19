import { beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
  readSettings: vi.fn(),
  resolveSite: vi.fn(),
  getVisibility: vi.fn(),
  getPublicMedia: vi.fn(),
}))

vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('payload', () => ({ getPayload: async () => ({}) }))
vi.mock('next/font/google', () => ({
  Inter: () => ({}),
  Newsreader: () => ({}),
  JetBrains_Mono: () => ({}),
}))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'site.example.test' }) }))
vi.mock('@/modules/core/site-settings', () => ({ resolveSiteSettings: f.readSettings }))
vi.mock('@/modules/public/site-scope', () => ({ publicSiteForHost: f.resolveSite }))
vi.mock('@/modules/public/site-visibility', () => ({ getSiteVisibility: f.getVisibility }))
vi.mock('@/modules/media/workflow', () => ({ publicMedia: f.getPublicMedia }))

import * as layout from '../../src/app/(frontend)/layout'

const generate = () =>
  (layout as unknown as { generateMetadata: () => Promise<unknown> }).generateMetadata()

describe('public layout favicon metadata', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    f.readSettings.mockResolvedValue({ faviconId: 'icon-1', faviconUrl: '/media/icon-1' })
    f.resolveSite.mockResolvedValue('site-a')
    f.getVisibility.mockResolvedValue({ visibility: 'public' })
    f.getPublicMedia.mockResolvedValue({ id: 'icon-1', site: 'site-a', mimeType: 'image/png' })
  })

  it('emits the configured icon for its owning public site', async () => {
    expect(await generate()).toEqual({ icons: { icon: '/media/icon-1' } })
  })

  it('does not do an asset read without a configured icon', async () => {
    f.readSettings.mockResolvedValue({ faviconId: null, faviconUrl: null })
    expect(await generate()).toEqual({})
    expect(f.getPublicMedia).not.toHaveBeenCalled()
  })

  it('does not use the global icon for an unresolved host', async () => {
    f.resolveSite.mockResolvedValue('')
    expect(await generate()).toEqual({})
    expect(f.getPublicMedia).not.toHaveBeenCalled()
  })

  it('does not add public metadata to a private site', async () => {
    f.getVisibility.mockResolvedValue({ visibility: 'private' })
    expect(await generate()).toEqual({})
    expect(f.getPublicMedia).not.toHaveBeenCalled()
  })

  it.each([
    ['another site', { id: 'icon-1', site: 'site-b', mimeType: 'image/png' }],
    ['non-image media', { id: 'icon-1', site: 'site-a', mimeType: 'audio/mpeg' }],
    ['unavailable media', undefined],
  ])('omits the icon for %s', async (_reason, media) => {
    f.getPublicMedia.mockResolvedValue(media)
    expect(await generate()).toEqual({})
  })

  it('keeps metadata rendering available when the favicon lookup fails', async () => {
    f.getPublicMedia.mockRejectedValue(new Error('storage unavailable'))
    expect(await generate()).toEqual({})
  })
})
