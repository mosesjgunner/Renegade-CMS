import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { AudienceCsvPreview } from '@/modules/admin/AudienceCsvPreview'
import { classifyCsvAddresses, readAudienceCsv } from '@/modules/audience/csv-preview'
import { previewAudienceCsv } from '@/modules/audience/service'

const sample = [
  '\uFEFFContact,Name',
  '"Reader@Example.test","River, Jr."',
  'reader@example.test,"River',
  'Second line"',
  'not-an-email,Bad',
].join('\r\n')

describe('V1-21 contact CSV preview', () => {
  it('reads a mapped column and counts logical records, not physical lines', () => {
    const table = readAudienceCsv(sample)
    expect(table.headers).toEqual(['Contact', 'Name'])
    expect(classifyCsvAddresses(table, 'Contact')).toEqual([
      { record: 2, status: 'valid', email: 'reader@example.test' },
      { record: 3, status: 'duplicate', email: 'reader@example.test' },
      { record: 4, status: 'invalid' },
    ])
  })

  it('keeps all contacts quarantined without declared evidence', () => {
    expect(previewAudienceCsv(sample, 'site-a', { emailColumn: 'Contact' })).toMatchObject({
      accepted: 0,
      quarantined: 3,
    })
    expect(
      previewAudienceCsv(sample, 'site-a', {
        emailColumn: 'Contact',
        basis: 'explicit opt-in',
        source: 'synthetic export',
      }),
    ).toMatchObject({
      accepted: 1,
      quarantined: 2,
      rows: [{ action: 'review' }, { action: 'quarantine' }, { action: 'quarantine' }],
    })
  })

  it('is stable on repeat and keeps different sites and mappings distinct', () => {
    const options = { emailColumn: 'Contact' }
    const first = previewAudienceCsv(sample, 'site-a', options)
    expect(previewAudienceCsv(sample, 'site-a', options)).toEqual(first)
    expect(previewAudienceCsv(sample, 'site-b', options).idempotencyKey).not.toBe(
      first.idempotencyKey,
    )
    expect(previewAudienceCsv(sample, 'site-a', { emailColumn: 'Name' }).idempotencyKey).not.toBe(
      first.idempotencyKey,
    )
  })

  it('rejects unknown mappings, incomplete quoted fields and oversize UTF-8', () => {
    expect(() => classifyCsvAddresses(readAudienceCsv(sample), 'Email')).toThrow(/Choose an email/)
    expect(() => readAudienceCsv('email,name\nreader@example.test,"unfinished')).toThrow(
      /unterminated/,
    )
    expect(() => readAudienceCsv('é'.repeat(5 * 1024 * 512 + 1))).toThrow(/limit/)
  })

  it('renders a labeled local preview, not an upload or import form', () => {
    const html = renderToStaticMarkup(
      createElement(AudienceCsvPreview, { siteId: 'fixture-site', onSaved: () => undefined }),
    )
    expect(html).toContain('Choose a CSV file')
    expect(html).toContain('type="file"')
    expect(html).toContain('stays in this browser')
    expect(html).not.toContain('<form')
  })
})
