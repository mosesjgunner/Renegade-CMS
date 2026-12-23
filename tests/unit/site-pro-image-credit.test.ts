import { describe, expect, it } from 'vitest'
import { importedImageCredit } from '../../src/modules/presentation/image-credit'

const media = {
  site: 'site-1',
  kind: 'image',
  source: 'Openverse',
  title: 'Mountain lake',
  creatorCredit: 'Fixture artist',
  rightsSourceUrl: 'https://example.test/source',
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  altText: 'A blue lake',
}

describe('Public imported image credit', () => {
  it('projects the reviewed creator, source, license and separate alt text', () => {
    expect(importedImageCredit(media, 'site-1')).toEqual({
      title: media.title,
      creator: media.creatorCredit,
      sourceUrl: media.rightsSourceUrl,
      license: media.license,
      licenseUrl: media.licenseUrl,
      altText: media.altText,
    })
  })
  it('handles existing Commons records and optional legacy fields', () => {
    expect(
      importedImageCredit({ ...media, source: 'Wikimedia Commons', altText: '' }, 'site-1'),
    ).toMatchObject({ creator: media.creatorCredit, altText: undefined })
    expect(
      importedImageCredit({ ...media, rightsSourceUrl: '' }, 'site-1')?.sourceUrl,
    ).toBeUndefined()
  })
  it('does not add credit to normal uploads, non-images or another site', () => {
    expect(importedImageCredit({ ...media, source: 'Upload' }, 'site-1')).toBeUndefined()
    expect(importedImageCredit({ ...media, kind: 'audio' }, 'site-1')).toBeUndefined()
    expect(importedImageCredit(media, 'site-2')).toBeUndefined()
  })
})
