import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  createPortableManifest,
  createPortableArchive,
  restorePortableArchive,
  createTemplateConversionReport,
  discoverImport,
  executeImport,
  previewMapping,
  validatePortableManifest,
  verifyPortableMediaBytes,
  IMPORT_ADAPTERS,
  type ImportPlan,
} from '../../src/modules/portability/contracts'

describe('M15 portability contracts', () => {
  const discovery = discoverImport('event-timeline-map', [
    {
      sourceId: 'event-1',
      kind: 'event',
      payload: {
        title: 'Founding',
        legacyUrl: '/old/founding',
        canonicalPath: '/events/founding',
        startsAt: '2020-01-01',
      },
    },
  ])
  const mapping = previewMapping({
    adapter: 'event-timeline-map',
    records: discovery.records,
    mappings: [
      { source: 'title', target: 'title', transform: 'copy', required: true },
      { source: 'startsAt', target: 'startsAt', transform: 'date' },
    ],
    identityReviewRequired: false,
    consentReviewRequired: false,
    financialReviewRequired: false,
  })
  const plan: ImportPlan = {
    runId: 'run-1',
    adapter: 'event-timeline-map',
    discovery,
    mapping,
    dryRun: false,
    allowMarketingEnrollment: false,
    allowFinancialFinalization: false,
    rollbackBoundary: 'created-by-run-only',
  }
  it('has deterministic identities, resumable checkpoints, redirects, and unsupported-field reports', () => {
    const first = executeImport(plan)
    const resumed = executeImport(plan, first.checkpoint)
    expect(first.deterministicIds['event-1']).toBe(resumed.deterministicIds['event-1'])
    expect(resumed.resumed).toBe(true)
    expect(first.redirects[0]?.toPath).toBe('/events/founding')
    expect(first.unsupportedFields).toContain('legacyUrl')
  })
  it('keeps marketing, consent, and financial imports review-only', () => {
    expect(
      executeImport({ ...plan, mapping: { ...mapping, consentReviewRequired: true } }).errors[0]
        ?.code,
    ).toBe('import.review_required')
    expect(
      executeImport({ ...plan, allowMarketingEnrollment: true as never }).errors[0]?.code,
    ).toBe('import.marketing_enrollment_forbidden')
  })
  it('creates checksummed non-secret manifests and review-required template reports', () => {
    const manifest = createPortableManifest({
      createdAt: '2026-08-25T00:00:00Z',
      records: [{ collection: 'events', id: 'event-1', data: { title: 'Founding' } }],
      media: [
        {
          id: 'm1',
          originalChecksum: 'sha256:original',
          derivativeChecksums: ['sha256:derived'],
          encryptedBlobChecksum: null,
        },
      ],
    })
    expect(() => validatePortableManifest(manifest)).not.toThrow()
    expect(() =>
      createPortableManifest({
        createdAt: 'x',
        records: [{ collection: 'members', id: 'm', data: { oauth_token: 'nope' } }],
        media: [],
      }),
    ).toThrow('refuses secret')
    expect(
      createTemplateConversionReport({
        files: ['index.html'],
        assets: ['logo.svg'],
        recognizableRegions: ['Hero'],
        unconvertibleCode: ['legacy.js'],
      }).requiresVisualReview,
    ).toBe(true)
  })

  it('rejects camelCase and credentials-style secret keys, not just snake_case', () => {
    for (const data of [
      { apiKey: 'nope' },
      { clientSecret: 'nope' },
      { sessionToken: 'nope' },
      { accessToken: 'nope' },
      { refresh_token: 'nope' },
      { credentials: { user: 'x' } },
      { nested: [{ apiSecret: 'nope' }] },
      { privateKey: 'nope' },
    ]) {
      expect(() =>
        createPortableManifest({
          createdAt: 'x',
          records: [{ collection: 'members', id: 'm', data }],
          media: [],
        }),
      ).toThrow('refuses secret')
    }
  })
  it('still exports normal content fields that merely resemble secret names', () => {
    const manifest = createPortableManifest({
      createdAt: 'x',
      records: [
        {
          collection: 'site-settings',
          id: 's',
          data: {
            title: 'Tokens and keys, a field guide',
            brandTokens: { brand: '#fff' },
            maxInputTokens: 4096,
            tokenHash: 'sha256:digest-only-not-usable-material',
            keyboardShortcut: 'ctrl+k',
          },
        },
      ],
      media: [],
    })
    expect(() => validatePortableManifest(manifest)).not.toThrow()
  })
  it('verifies portable media bytes against the recorded checksum', () => {
    const bytes = Buffer.from('portable media bytes')
    const hex = createHash('sha256').update(bytes).digest('hex')
    const entry = {
      id: 'm1',
      originalChecksum: `sha256:${hex}`,
      derivativeChecksums: [],
      encryptedBlobChecksum: null,
    }
    expect(verifyPortableMediaBytes(entry, bytes)).toBe(`sha256:${hex}`)
    // Bare-hex record checksum is accepted as the fallback source.
    expect(verifyPortableMediaBytes({ ...entry, originalChecksum: '' }, bytes, hex)).toBe(
      `sha256:${hex}`,
    )
    expect(() => verifyPortableMediaBytes(entry, Buffer.from('tampered bytes'))).toThrow(
      'checksum mismatch for media-assets/m1',
    )
    expect(() => verifyPortableMediaBytes({ ...entry, originalChecksum: '' }, bytes)).toThrow(
      'no checksum to verify',
    )
  })
  it('labels parser-less registry adapters contract-only, executable ones implemented', () => {
    const status = new Map(IMPORT_ADAPTERS.map((adapter) => [adapter.key, adapter.status]))
    for (const key of [
      'json-csv',
      'wordpress-export',
      'podcast-rss',
      'facebook-groups',
      'bbpress-export',
      'discourse-export',
    ] as const)
      expect(status.get(key)).toBe('implemented-contract')
    for (const key of [
      'markdown',
      'rss',
      'ghost-export',
      'event-timeline-map',
      'legacy-cms-map',
      'phpbb-export',
    ] as const)
      expect(status.get(key)).toBe('contract-only')
  })

  it('encrypts a portable archive and rejects a tampered restore', () => {
    const manifest = createPortableManifest({
      createdAt: '2026-08-25T00:00:00Z',
      records: [{ collection: 'content', id: 'article-1', data: { title: 'Portable' } }],
      media: [],
    })
    const key = new Uint8Array(32).fill(7)
    const archive = createPortableArchive(manifest, key)
    expect(restorePortableArchive(archive, key).records[0]?.id).toBe('article-1')
    expect(() => restorePortableArchive(archive, new Uint8Array(32).fill(8))).toThrow()
    expect(() => restorePortableArchive({ ...archive, checksum: 'sha256:tampered' }, key)).toThrow(
      'integrity',
    )
  })
})
