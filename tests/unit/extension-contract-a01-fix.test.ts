import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import type { ExtensionDescriptorV1 } from '../../src/modules/extensions/contract-v1'
import {
  deriveEffectiveStateV1,
  validateExtensionDescriptorV1,
  validateExtensionManifestV1,
  validateInvokeAgainstDescriptorV1,
  validateProtocolMessageV1,
} from '../../src/modules/extensions/contract-v1'
import {
  DESCRIPTOR_SCHEMA_V1,
  LIFECYCLE_DOCUMENT_V1,
} from '../../src/modules/extensions/contract-v1-schemas'
import type { ExtensionManifest } from '../../src/modules/extensions/contracts'
import { validateEnable, validateExtensionManifest } from '../../src/modules/extensions/registry'

/**
 * A01-fix — contract repair against Agent B's B01 findings.
 *
 * The `b01-*.json` fixtures are byte-identical copies of the minimal
 * failing payloads B exported in handoff/B/B01/fixtures-for-A (the
 * exchange rule: A fixes the generic path, B reruns the affected rows
 * against the fresh digest in handoff/A/A01-fix). Each test names the
 * mismatch or gap it closes.
 */
const fixtureDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'extension-contract-v1',
)
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(fixtureDir, name), 'utf8'))
const manifestFixture = (name: string): ExtensionManifest =>
  fixture(name) as unknown as ExtensionManifest
const workshops = fixture('descriptor-workshops.json') as unknown as ExtensionDescriptorV1

describe('A01-fix mismatch-01 — validators reject unknown fields like the schemas', () => {
  it('descriptor with an unknown top-level field is malformed', () => {
    const res = validateExtensionDescriptorV1(
      fixture('b01-mismatch-01-descriptor-unknown-field.json'),
    )
    expect(res.ok).toBe(false)
    expect(res.issues).toContainEqual(
      expect.objectContaining({ code: 'descriptor.malformed', path: '$.futureField' }),
    )
  })

  it.each([
    'b01-mismatch-01-hello-unknown-field.json',
    'b01-mismatch-01-describe-unknown-field.json',
    'b01-mismatch-01-invoke-unknown-field.json',
    'b01-mismatch-01-event-unknown-field.json',
  ])('%s is malformed', (name) => {
    const res = validateProtocolMessageV1(fixture(name))
    expect(res.ok).toBe(false)
    expect(res.issues).toContainEqual(
      expect.objectContaining({ code: 'descriptor.malformed', path: '$.futureField' }),
    )
  })

  it('the valid A01 descriptors still validate clean (no over-tightening)', () => {
    expect(validateExtensionDescriptorV1(fixture('descriptor-workshops.json')).ok).toBe(true)
    expect(validateExtensionDescriptorV1(fixture('descriptor-grammar.json')).ok).toBe(true)
  })
})

describe('A01-fix mismatch-02 — the manifest authority enforces the ID grammar', () => {
  it('rejects key "Bad Key" itself', () => {
    const issues = validateExtensionManifest(
      manifestFixture('b01-mismatch-02-manifest-bad-key.json'),
    )
    expect(issues.length).toBeGreaterThan(0)
    expect(issues.join('\n')).toContain('invalid extension key')
  })

  it('still accepts a well-formed manifest', () => {
    expect(validateExtensionManifest(workshops.manifest)).toEqual([])
  })
})

describe('A01-fix mismatch-03 — validateEnable requires dependencies enabled', () => {
  const call = fixture('b01-mismatch-03-enable-call.json') as unknown as {
    manifest: ExtensionManifest
    installed: { key: string; state: string }[]
    core: string
    schema: string
  }

  it('refuses a dependency that is installed but not enabled', () => {
    expect(
      validateEnable(call.manifest, call.installed as never, call.core, call.schema),
    ).toContain('dependency not enabled: example.beta')
  })

  it('accepts the same dependency once enabled', () => {
    const issues = validateEnable(
      call.manifest,
      [{ key: 'example.beta', state: 'enabled' }] as never,
      call.core,
      call.schema,
    )
    expect(issues.some((issue) => issue.includes('dependency'))).toBe(false)
  })

  it('still reports a missing dependency as missing', () => {
    expect(validateEnable(call.manifest, [], call.core, call.schema)).toContain(
      'missing dependency: example.beta',
    )
  })
})

describe('A01-fix mismatch-04/05 — error-code precision', () => {
  it('manifest.contractVersion = 2 yields descriptor.unsupported_contract_version', () => {
    const res = validateExtensionDescriptorV1(
      fixture('b01-mismatch-04-descriptor-manifest-contract-version-2.json'),
    )
    expect(res.ok).toBe(false)
    expect(res.issues.map((issue) => issue.code)).toContain(
      'descriptor.unsupported_contract_version',
    )
  })

  it('invoke missing plugin yields descriptor.malformed at $.plugin, not invalid_id', () => {
    const res = validateProtocolMessageV1(fixture('b01-mismatch-05-invoke-missing-plugin.json'))
    expect(res.ok).toBe(false)
    const pluginIssues = res.issues.filter((issue) => issue.path === '$.plugin')
    expect(pluginIssues).toHaveLength(1)
    expect(pluginIssues[0].code).toBe('descriptor.malformed')
  })

  it('invoke with a present but ungrammatical plugin still yields invalid_id', () => {
    const res = validateProtocolMessageV1({
      ...(fixture('protocol-invoke.json') as Record<string, unknown>),
      plugin: 'Bad Key',
    })
    expect(res.issues).toContainEqual(
      expect.objectContaining({ code: 'descriptor.invalid_id', path: '$.plugin' }),
    )
  })
})

describe('A01-fix gap-01 — a signed descriptor is expressible in v1', () => {
  it('the signed descriptor validates clean at the validator layer', () => {
    expect(validateExtensionDescriptorV1(fixture('b01-gap-01-signed-descriptor.json'))).toEqual({
      ok: true,
      issues: [],
    })
  })

  it('the schema names publisher.signature as optional, never required', () => {
    const publisher = DESCRIPTOR_SCHEMA_V1.properties.publisher
    expect(publisher.required).toEqual(['keyId', 'digest'])
    expect(Object.keys(publisher.properties)).toContain('signature')
  })

  it('a malformed signature value is still rejected', () => {
    const signed = fixture('b01-gap-01-signed-descriptor.json') as unknown as {
      publisher: Record<string, unknown>
    }
    const res = validateExtensionDescriptorV1({
      ...signed,
      publisher: { ...signed.publisher, signature: '' },
    })
    expect(res.ok).toBe(false)
    expect(res.issues.map((issue) => issue.path)).toContain('$.publisher.signature')
  })
})

describe('A01-fix gap-03 — canonical validator result shape', () => {
  it('validateExtensionManifestV1 wraps the legacy authority in { ok, issues }', () => {
    expect(validateExtensionManifestV1(workshops.manifest)).toEqual({ ok: true, issues: [] })
    const bad = validateExtensionManifestV1(
      manifestFixture('b01-mismatch-02-manifest-bad-key.json'),
    )
    expect(bad.ok).toBe(false)
    expect(bad.issues.every((issue) => issue.code === 'descriptor.invalid_manifest')).toBe(true)
    // Same authority, same strings: the adapter invents nothing.
    expect(bad.issues.map((issue) => issue.message)).toEqual(
      validateExtensionManifest(manifestFixture('b01-mismatch-02-manifest-bad-key.json')),
    )
  })

  it('the invoke gate reports ok consistent with its status', () => {
    const invoke = fixture('protocol-invoke.json')
    const accepted = validateInvokeAgainstDescriptorV1(invoke, workshops)
    expect(accepted.status).toBe('accepted')
    expect(accepted.ok).toBe(true)
    const wrongPlugin = validateInvokeAgainstDescriptorV1(
      { ...(invoke as unknown as Record<string, unknown>), plugin: 'example.other' },
      workshops,
    )
    expect(wrongPlugin.ok).toBe(false)
  })
})

describe('A01-fix gap-02 — discovered is a derivation-only transient state', () => {
  it('the lifecycle document carries the ruling', () => {
    expect(LIFECYCLE_DOCUMENT_V1.note).toContain('derivation-only transient state')
    expect(LIFECYCLE_DOCUMENT_V1.note).toContain('never persists')
  })

  it('the derivation can still surface discovered as a pass-through (B01 L13)', () => {
    expect(
      deriveEffectiveStateV1({
        storedState: 'discovered',
        manifestValid: true,
        compatible: true,
        permissionsSatisfied: true,
        health: null,
      }).state,
    ).toBe('discovered')
  })
})
