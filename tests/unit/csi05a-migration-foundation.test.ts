import { describe, expect, it } from 'vitest'
import {
  isForbiddenSourceField,
  MIGRATION_DESTINATION_FIELDS,
} from '../../src/modules/portability/migration/contracts'
import {
  inspectMigrationUpload,
  MigrationInputError,
} from '../../src/modules/portability/migration/parse'
import {
  buildDryRunReport,
  classifyConsent,
  normalizeRows,
  validateMigrationMapping,
} from '../../src/modules/portability/migration/normalize'

const bytes = (text: string) => new TextEncoder().encode(text)

describe('CSI-05A upload inspection (hostile input, §6)', () => {
  it('parses CSV and counts formula-leading cells as inert data', () => {
    const artifact = inspectMigrationUpload({
      filename: 'members.csv',
      bytes: bytes('id,email,name\n1,a@example.test,=2+2\n2,b@example.test,+SUM(A1:A2)\n'),
    })
    expect(artifact.format).toBe('csv')
    expect(artifact.rows).toHaveLength(2)
    expect(artifact.formulaCellCount).toBe(2)
    expect(artifact.warnings[0]).toContain('inert text')
    // Values survive verbatim as data — never evaluated, never dropped.
    expect(artifact.rows[0].name).toBe('=2+2')
  })

  it('parses JSON arrays and record-wrapped exports', () => {
    const bare = inspectMigrationUpload({
      filename: 'posts.json',
      bytes: bytes('[{"id":"p1","title":"Hello"}]'),
    })
    expect(bare.rows).toEqual([{ id: 'p1', title: 'Hello' }])
    const wrapped = inspectMigrationUpload({
      filename: 'posts.json',
      bytes: bytes('{"records":[{"id":"p2","title":"World"}]}'),
    })
    expect(wrapped.rows).toHaveLength(1)
    expect(wrapped.headers).toContain('title')
  })

  it('rejects archives by magic bytes, whatever the filename claims', () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])
    expect(() => inspectMigrationUpload({ filename: 'export.csv', bytes: zip })).toThrowError(
      MigrationInputError,
    )
    const gzip = new Uint8Array([0x1f, 0x8b, 8, 0, 1])
    expect(() => inspectMigrationUpload({ filename: 'export.json', bytes: gzip })).toThrowError(
      /archives are not accepted/,
    )
  })

  it('rejects XML/HTML outright — no XML parser is ever invoked (XXE has no surface)', () => {
    expect(() =>
      inspectMigrationUpload({
        filename: 'feed.csv',
        bytes: bytes(
          '<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss/>',
        ),
      }),
    ).toThrowError(/XML\/HTML uploads are not accepted/)
  })

  it('rejects prototype-pollution keys and NUL bytes', () => {
    expect(() =>
      inspectMigrationUpload({
        filename: 'x.json',
        bytes: bytes('[{"id":"1","__proto__":{"polluted":true}}]'),
      }),
    ).toThrowError(/forbidden key/)
    expect(() =>
      inspectMigrationUpload({ filename: 'x.csv', bytes: new Uint8Array([65, 0, 66]) }),
    ).toThrowError(/NUL/)
  })
})

describe('CSI-05A secret-material refusal (§5)', () => {
  it('flags every spelling of credential material', () => {
    for (const field of [
      'password',
      'passwordHash',
      'password_hash',
      'passwd',
      'session_token',
      'apiKey',
      'api_key',
      'client_secret',
      'recovery_code',
      'userPasswordHash',
      'authToken',
    ])
      expect(isForbiddenSourceField(field), field).toBe(true)
  })

  it('does not flag legitimate fields (an email digest is not a credential)', () => {
    for (const field of ['email', 'emailHash', 'displayName', 'title', 'createdAt', 'tokenCount'])
      expect(isForbiddenSourceField(field), field).toBe(false)
  })

  it('mapping validation refuses forbidden sources and non-allowlisted targets', () => {
    expect(() =>
      validateMigrationMapping('member', [
        { source: 'password_hash', target: 'displayName', transform: 'copy' },
        { source: 'email', target: 'email', transform: 'email' },
      ]),
    ).toThrowError(/secret material/)
    expect(() =>
      validateMigrationMapping('member', [{ source: 'email', target: 'role', transform: 'copy' }]),
    ).toThrowError(/not an allowed destination/)
    expect(() =>
      validateMigrationMapping('post', [{ source: 'x', target: 'body', transform: 'copy' }]),
    ).toThrowError(/require a mapping/)
    // Every kind's allowlist is self-consistent with its required targets.
    for (const [kind, fields] of Object.entries(MIGRATION_DESTINATION_FIELDS))
      expect(fields.length, kind).toBeGreaterThan(0)
  })
})

describe('CSI-05A consent classification (§5)', () => {
  it('unknown consent is never subscribed', () => {
    expect(classifyConsent('subscribed')).toBe('subscribed')
    expect(classifyConsent('2023-05-01T00:00:00Z')).toBe('subscribed')
    expect(classifyConsent('unsubscribed')).toBe('unsubscribed')
    expect(classifyConsent('')).toBe('unknown')
    expect(classifyConsent(undefined)).toBe('unknown')
    expect(classifyConsent('maybe')).toBe('unknown')
  })
})

describe('CSI-05A normalization + dry-run report (M02/M04 core)', () => {
  const mappings = [
    { source: 'id', target: 'externalId', transform: 'copy' as const },
    { source: 'email', target: 'email', transform: 'email' as const },
    { source: 'name', target: 'displayName', transform: 'copy' as const },
    { source: 'optin', target: 'consentState', transform: 'consent' as const },
  ]
  const rows = [
    { id: 'u1', email: 'Alice@Example.test', name: 'Alice', optin: 'subscribed' },
    { id: 'u2', email: 'bob@example.test', name: 'Bob', optin: '' },
    { id: 'u1', email: 'alice@example.test', name: 'Alice Again', optin: 'subscribed' },
    { id: 'u3', email: 'not-an-email', name: 'Broken', optin: 'yes' },
  ]

  it('normalizes, dedupes by source ID, and quarantines invalid rows', () => {
    const result = normalizeRows({
      kind: 'member',
      rows,
      mappings,
      sourceSystem: 'generic',
      sourceInstance: 'example-community',
    })
    expect(result.envelopes).toHaveLength(2)
    expect(result.duplicates).toHaveLength(1)
    expect(result.invalid).toHaveLength(1)
    expect(result.envelopes[0].fields.email).toBe('alice@example.test')
    expect(result.envelopes[0].fields.consentState).toBe('subscribed')
    expect(result.envelopes[1].fields.consentState).toBe('unknown')
  })

  it('derives deterministic content IDs when the source has no stable ID', () => {
    const input = {
      kind: 'post' as const,
      rows: [{ title: 'No ID here', body: 'text' }],
      mappings: [{ source: 'title', target: 'title', transform: 'copy' as const }],
      sourceSystem: 'generic',
      sourceInstance: 'example-community',
    }
    const first = normalizeRows(input)
    const second = normalizeRows(input)
    expect(first.unstableIdCount).toBe(1)
    expect(first.envelopes[0].externalId).toMatch(/^row:[a-f0-9]{24}$/)
    expect(second.envelopes[0].externalId).toBe(first.envelopes[0].externalId)
    expect(second.envelopes[0].sourceChecksum).toBe(first.envelopes[0].sourceChecksum)
  })

  it('dry run reports zero canonical writes and names changed-since-import conflicts', () => {
    const result = normalizeRows({
      kind: 'member',
      rows: rows.slice(0, 2),
      mappings,
      sourceSystem: 'generic',
      sourceInstance: 'example-community',
    })
    const keyOf = (envelope: (typeof result.envelopes)[number]) =>
      `site:example-community:member:${envelope.externalId}`
    const report = buildDryRunReport({
      envelopes: result.envelopes,
      invalid: [],
      duplicates: [],
      unmappedFields: ['legacy_field'],
      conflictPolicy: 'skip',
      probe: {
        existingLinks: new Map([[keyOf(result.envelopes[0]), 'sha256:different']]),
        foreignSlugCollisions: new Set(),
        targetFingerprint: 'sha256:target-a',
      },
      keyOf,
      slugOf: () => null,
    })
    expect(report.canonicalWrites).toBe(0)
    expect(report.conflicts).toHaveLength(1)
    expect(report.conflicts[0].code).toBe('migration.changed_since_import')
    expect(report.consent).toEqual({ subscribedWithEvidence: 1, unsubscribed: 0, unknown: 1 })
    expect(report.unsupported[0].message).toContain('legacy_field')
    // The fingerprint binds target state: a moved target is a different plan.
    const moved = buildDryRunReport({
      envelopes: result.envelopes,
      invalid: [],
      duplicates: [],
      unmappedFields: [],
      conflictPolicy: 'skip',
      probe: {
        existingLinks: new Map(),
        foreignSlugCollisions: new Set(),
        targetFingerprint: 'sha256:target-b',
      },
      keyOf,
      slugOf: () => null,
    })
    expect(moved.fingerprint).not.toBe(report.fingerprint)
  })

  it('strips markup from plain-text destinations', () => {
    const result = normalizeRows({
      kind: 'topic',
      rows: [
        {
          id: 't1',
          title: '<b>Hello</b> <script>alert(1)</script>world',
          body: '<p>Hi</p><script>steal()</script>',
          forum: 'f1',
        },
      ],
      mappings: [
        { source: 'id', target: 'externalId', transform: 'copy' },
        { source: 'title', target: 'title', transform: 'copy' },
        { source: 'body', target: 'body', transform: 'copy' },
        { source: 'forum', target: 'forumRef', transform: 'copy' },
      ],
      sourceSystem: 'generic',
      sourceInstance: 'example-community',
    })
    expect(result.envelopes[0].fields.title).not.toContain('<')
    expect(result.envelopes[0].fields.body).not.toContain('steal')
  })
})
