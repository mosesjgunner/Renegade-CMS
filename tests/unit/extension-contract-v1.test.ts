import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  EXTENSION_ERROR_CODES_V1,
  GRANT_CATALOGUE_V1,
  LIFECYCLE_STATES_V1,
  LIFECYCLE_TRANSITIONS_V1,
  PROTOCOL_BUDGETS_V1,
  UI_PRIMITIVES_V1,
  applyPropMigrationsV1,
  canonicalJsonV1,
  deriveEffectiveStateV1,
  isCatalogueGrantV1,
  resolveContributionV1,
  validateDescriptorSetV1,
  validateExtensionDescriptorV1,
  validateInvokeAgainstDescriptorV1,
  validateProtocolMessageV1,
  type ExtensionDescriptorV1,
} from '../../src/modules/extensions/contract-v1'
import { DESCRIPTOR_SCHEMA_V1 } from '../../src/modules/extensions/contract-v1-schemas'
import { CAPABILITY_KEYS } from '../../src/modules/extensions/contracts'
import { DISCOVERED_EXTENSIONS } from '../../src/modules/extensions/discovery'
import { defineExtension } from '../../src/modules/extensions/sdk'

const fixtureDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'extension-contract-v1',
)
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(fixtureDir, name), 'utf8'))
const codes = (issues: readonly { code: string }[]) => [...new Set(issues.map((i) => i.code))]

const workshops = fixture('descriptor-workshops.json') as ExtensionDescriptorV1
const grammar = fixture('descriptor-grammar.json') as ExtensionDescriptorV1

describe('A01 v1 contract — valid descriptors round-trip', () => {
  it.each(['descriptor-workshops.json', 'descriptor-grammar.json'])(
    '%s validates with no issues',
    (name) => {
      const result = validateExtensionDescriptorV1(fixture(name))
      expect(result.issues).toEqual([])
      expect(result.ok).toBe(true)
    },
  )

  it('round-trips through canonical JSON unchanged', () => {
    for (const descriptor of [workshops, grammar]) {
      const canonical = canonicalJsonV1(descriptor)
      const reparsed = JSON.parse(canonical) as unknown
      expect(validateExtensionDescriptorV1(reparsed).ok).toBe(true)
      expect(canonicalJsonV1(reparsed)).toBe(canonical)
    }
  })

  it('manifest halves are accepted by the existing SDK authority (defineExtension)', () => {
    for (const descriptor of [workshops, grammar]) {
      expect(() => defineExtension({ manifest: descriptor.manifest })).not.toThrow()
    }
  })

  it('the second example is non-commerce and uses an in-tree capability', () => {
    expect(grammar.plugin).toBe('example.grammar')
    expect(grammar.manifest.provides).toEqual(['grammar.local.check'])
    expect(CAPABILITY_KEYS).toContain('grammar.local.check')
  })
})

describe('A01 v1 contract — protocol samples', () => {
  it.each([
    'protocol-hello.json',
    'protocol-describe.json',
    'protocol-invoke.json',
    'protocol-invoke-response.json',
    'protocol-event.json',
  ])('%s validates against the frozen message shapes', (name) => {
    expect(validateProtocolMessageV1(fixture(name)).issues).toEqual([])
  })

  it('the workbook invoke sample is authorized by the workshops descriptor', () => {
    const result = validateInvokeAgainstDescriptorV1(fixture('protocol-invoke.json'), workshops)
    expect(result.issues).toEqual([])
    expect(result.status).toBe('accepted')
  })

  it('an invoke naming an undeclared action is rejected as invalid', () => {
    const tampered = {
      ...(fixture('protocol-invoke.json') as Record<string, unknown>),
      action: 'booking.admin',
    }
    const result = validateInvokeAgainstDescriptorV1(tampered, workshops)
    expect(result.status).toBe('invalid')
    expect(codes(result.issues)).toContain('descriptor.undeclared_command')
  })

  it('an invoke whose actor lacks the command grant is forbidden', () => {
    const invoke = fixture('protocol-invoke.json') as {
      actor: { id: string; grants: string[] }
    }
    const tampered = { ...invoke, actor: { id: 'user-9', grants: [] } }
    const result = validateInvokeAgainstDescriptorV1(tampered, workshops)
    expect(result.status).toBe('forbidden')
    expect(codes(result.issues)).toContain('protocol.forbidden')
  })

  it('protocol budgets are the workbook numbers', () => {
    expect(PROTOCOL_BUDGETS_V1.interactiveReadMs).toBe(1000)
    expect(PROTOCOL_BUDGETS_V1.durableCommandAckMs).toBe(2000)
  })
})

describe('A01 v1 contract — descriptor rejection', () => {
  it('rejects a malformed descriptor', () => {
    const result = validateExtensionDescriptorV1(fixture('invalid-malformed.json'))
    expect(result.ok).toBe(false)
    expect(codes(result.issues)).toContain('descriptor.malformed')
    expect(codes(result.issues)).toContain('descriptor.invalid_id')
  })

  it('rejects an oversized descriptor', () => {
    const result = validateExtensionDescriptorV1(fixture('invalid-oversized.json'))
    expect(result.ok).toBe(false)
    expect(codes(result.issues)).toContain('descriptor.oversized')
  })

  it('rejects an unsupported protocol major', () => {
    const result = validateExtensionDescriptorV1(fixture('invalid-unsupported-major.json'))
    expect(result.ok).toBe(false)
    expect(codes(result.issues)).toContain('descriptor.unsupported_protocol_major')
  })

  it('rejects an unsupported manifest contract version', () => {
    const tampered = JSON.parse(canonicalJsonV1(workshops)) as ExtensionDescriptorV1
    ;(tampered.versions as { contract: number }).contract = 2
    ;(tampered.manifest as { contractVersion?: number }).contractVersion = 2
    const result = validateExtensionDescriptorV1(tampered)
    expect(codes(result.issues)).toContain('descriptor.unsupported_contract_version')
  })

  it('rejects an SDK range that excludes the host SDK', () => {
    const tampered = JSON.parse(canonicalJsonV1(workshops)) as ExtensionDescriptorV1
    ;(tampered.versions as { sdkRange: string }).sdkRange = '^9.0.0'
    const result = validateExtensionDescriptorV1(tampered)
    expect(codes(result.issues)).toContain('descriptor.unsupported_sdk_range')
  })

  it('rejects unauthorized descriptors: unknown host grant, undeclared grant, undeclared command', () => {
    const result = validateExtensionDescriptorV1(fixture('invalid-unauthorized.json'))
    expect(result.ok).toBe(false)
    expect(codes(result.issues)).toContain('descriptor.unauthorized_grant')
    expect(codes(result.issues)).toContain('descriptor.undeclared_grant')
    expect(codes(result.issues)).toContain('descriptor.undeclared_command')
  })

  it('rejects a descriptor whose versions block disagrees with its manifest', () => {
    const tampered = JSON.parse(canonicalJsonV1(workshops)) as ExtensionDescriptorV1
    ;(tampered.versions as { release: string }).release = '9.9.9'
    const result = validateExtensionDescriptorV1(tampered)
    expect(codes(result.issues)).toContain('descriptor.conflicting')
  })
})

describe('A01 v1 contract — descriptor sets (dependency semantics)', () => {
  const setFixture = (name: string) => (fixture(name) as { descriptors: unknown[] }).descriptors

  it('rejects a cyclic dependency pair', () => {
    const result = validateDescriptorSetV1(setFixture('invalid-cyclic.json'))
    expect(result.ok).toBe(false)
    expect(codes(result.issues)).toContain('descriptor.cyclic_dependency')
  })

  it('rejects two different descriptors for the same plugin key', () => {
    const result = validateDescriptorSetV1(setFixture('invalid-conflicting.json'))
    expect(result.ok).toBe(false)
    expect(codes(result.issues)).toContain('descriptor.conflicting')
  })

  it('rejects the same descriptor submitted twice', () => {
    const result = validateDescriptorSetV1(setFixture('invalid-duplicate.json'))
    expect(result.ok).toBe(false)
    expect(codes(result.issues)).toContain('descriptor.duplicate_key')
  })

  it('rejects a set whose dependency is absent', () => {
    const result = validateDescriptorSetV1(setFixture('invalid-missing-dependency.json'))
    expect(result.ok).toBe(false)
    expect(codes(result.issues)).toContain('descriptor.missing_dependency')
  })

  it('accepts the two valid example descriptors as a set', () => {
    expect(validateDescriptorSetV1([workshops, grammar]).issues).toEqual([])
  })
})

describe('A01 v1 contract — grant catalogue grounding', () => {
  it('covers every permission the in-tree discovery set requests', () => {
    for (const candidate of DISCOVERED_EXTENSIONS) {
      for (const permission of candidate.manifest.permissions) {
        expect(isCatalogueGrantV1(permission), permission).toBe(true)
      }
    }
  })

  it('has unique keys and complete entries', () => {
    const keys = GRANT_CATALOGUE_V1.map((entry) => entry.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const entry of GRANT_CATALOGUE_V1) {
      expect(entry.description.length).toBeGreaterThan(0)
      expect(['operator', 'site', 'deployment']).toContain(entry.scope)
      expect(['member', 'staff', 'restricted']).toContain(entry.sensitivity)
    }
  })

  it('every error code carries a description and a protocol status', () => {
    for (const [code, entry] of Object.entries(EXTENSION_ERROR_CODES_V1)) {
      expect(code.length).toBeGreaterThan(0)
      expect(entry.description.length).toBeGreaterThan(0)
      expect([
        'accepted',
        'forbidden',
        'invalid',
        'conflict',
        'unavailable',
        'retry_later',
      ]).toContain(entry.status)
    }
  })
})

describe('A01 v1 contract — lifecycle model', () => {
  it('freezes exactly the states the lifecycle service declares', () => {
    expect([...LIFECYCLE_STATES_V1].sort()).toEqual(
      [
        'compatible',
        'degraded',
        'disabled',
        'discovered',
        'enabled',
        'failed',
        'incompatible',
        'installed',
        'update-available',
      ].sort(),
    )
  })

  it('every transition references declared states', () => {
    const states = new Set<string>([...LIFECYCLE_STATES_V1, 'none', 'removed'])
    for (const transition of LIFECYCLE_TRANSITIONS_V1) {
      expect(states.has(transition.from), transition.via).toBe(true)
      expect(states.has(transition.to), transition.via).toBe(true)
    }
  })

  it('effective state: the A00 stale-state scenario derives incompatible, not enabled', () => {
    // A00 §8.5: record persisted as enabled, core then moves out of range.
    const derived = deriveEffectiveStateV1({
      storedState: 'enabled',
      manifestValid: true,
      compatible: false,
      permissionsSatisfied: true,
      health: 'healthy',
    })
    expect(derived.state).toBe('incompatible')
  })

  it('effective state: enabled with unsatisfied permissions fails closed to disabled', () => {
    const derived = deriveEffectiveStateV1({
      storedState: 'enabled',
      manifestValid: true,
      compatible: true,
      permissionsSatisfied: false,
      health: 'healthy',
    })
    expect(derived.state).toBe('disabled')
  })

  it('effective state: enabled, compatible, permitted, healthy stays enabled', () => {
    const derived = deriveEffectiveStateV1({
      storedState: 'enabled',
      manifestValid: true,
      compatible: true,
      permissionsSatisfied: true,
      health: 'healthy',
    })
    expect(derived.state).toBe('enabled')
  })

  it('effective state: a failed health observation degrades an enabled extension', () => {
    const derived = deriveEffectiveStateV1({
      storedState: 'enabled',
      manifestValid: true,
      compatible: true,
      permissionsSatisfied: true,
      health: 'failed',
    })
    expect(derived.state).toBe('degraded')
  })
})

describe('A01 v1 contract — contributions, primitives, prop migrations', () => {
  it('freezes exactly the workbook UI primitives', () => {
    expect([...UI_PRIMITIVES_V1].sort()).toEqual(
      ['action', 'error', 'form', 'heading', 'link', 'price', 'progress', 'table'].sort(),
    )
  })

  it('resolves a declared contribution and falls back for a missing one', () => {
    const found = resolveContributionV1(workshops, 'example.workshops.booking-panel')
    expect(found.found).toBe(true)
    const missing = resolveContributionV1(workshops, 'example.workshops.not-declared')
    expect(missing.found).toBe(false)
    if (!missing.found) {
      expect(missing.fallback.primitive).toBe('error')
      expect(missing.fallback.props).toMatchObject({
        code: 'contribution.missing',
        contributionId: 'example.workshops.not-declared',
      })
    }
    const absent = resolveContributionV1(null, 'example.workshops.booking-panel')
    expect(absent.found).toBe(false)
  })

  it('migrates props along the declared chain and preserves unknown props', () => {
    const result = applyPropMigrationsV1(grammar, 'example.grammar.settings-panel', 1, {
      level: 'strict',
      futureUnknownProp: 'keep-me',
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.props).toEqual({ strictness: 'strict', futureUnknownProp: 'keep-me' })
      expect(result.toVersion).toBe(2)
    }
  })

  it('reports an unmigratable props version instead of guessing', () => {
    const result = applyPropMigrationsV1(grammar, 'example.grammar.settings-panel', 7, {})
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('contribution.props_unmigratable')
  })
})

describe('A01 v1 contract — schema sync', () => {
  it('the descriptor JSON schema requires every top-level field the validator requires', () => {
    const required = (DESCRIPTOR_SCHEMA_V1 as unknown as { required: readonly string[] }).required
    for (const field of [
      'kind',
      'protocol',
      'plugin',
      'versions',
      'family',
      'publisher',
      'manifest',
      'commands',
      'contributions',
      'propMigrations',
    ]) {
      expect(required).toContain(field)
    }
    expect(
      (DESCRIPTOR_SCHEMA_V1 as unknown as { properties: Record<string, unknown> }).properties,
    ).toHaveProperty('plugin')
  })
})
