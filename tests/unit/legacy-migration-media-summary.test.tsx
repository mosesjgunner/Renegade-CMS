import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import LegacyMigrationReview from '../../src/modules/admin/LegacyMigrationReview'
import { dryRunPreflight } from '../../src/modules/portability/legacy-migration/pipeline'

const wxr = [
  '<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/"><channel>',
  '<title>Fixture Shop</title><link>https://shop.example.test/</link>',
  '<wp:wxr_version>1.2</wp:wxr_version>',
  '<item><title>Sample attachment</title><wp:post_id>1</wp:post_id>',
  '<wp:post_type>attachment</wp:post_type>',
  '<wp:attachment_url>https://shop.example.test/example.png</wp:attachment_url></item>',
  '</channel></rss>',
].join('')

async function preview() {
  return dryRunPreflight({ wxr }, { findSite: async () => null } as never, {
    targetSiteMode: 'new-isolated-site',
    remoteMediaDownloadAllowed: false,
  })
}

describe('WordPress migration media summary', () => {
  it('counts attachment references without implying that files were imported or checked', async () => {
    const report = await preview()
    expect(report.sourceSummary.media).toBe(1)
    expect(report.createdEntityIds.mediaIds).toEqual([])
    const html = renderToStaticMarkup(<LegacyMigrationReview initialReport={report} />)
    expect(html).toContain('MEDIA REFERENCES')
    expect(html).toMatch(/data-testid="metric-media"[^>]*>1<\/div>/)
    expect(html).toContain('No files imported or verified in the dry run.')
    expect(html).not.toContain('Deduplicated with SHA-256')
  })

  it('labels the persisted count as newly created assets, not all recognized files', async () => {
    const report = await preview()
    const html = renderToStaticMarkup(
      <LegacyMigrationReview
        initialReport={{
          ...report,
          stage: 'imported',
          reconciliation: {
            ...report.reconciliation,
            created: { ...report.reconciliation.created, media: 0 },
          },
        }}
      />,
    )
    expect(html).toContain('New assets created / source references')
    expect(html).toMatch(/data-testid="metric-media"[^>]*>0 \/ 1<\/div>/)
    expect(html).not.toContain('No files imported or verified in the dry run.')
  })
})
