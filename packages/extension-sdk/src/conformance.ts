import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  HOST_SDK_VERSION_V1,
  validateDescriptorSetV1,
  validateExtensionDescriptorV1,
  validateProtocolMessageV1,
  type ExtensionDescriptorV1,
} from '../../../src/modules/extensions/contract-v1'
import { defineExtension, defineExtensionTool } from '../../../src/modules/extensions/sdk'
import { createExtensionArchive } from './archive'
import { dispatchEntryCommand, inspectEntryModule } from './entry-contract'
import { collectPackIssues, inspectExtensionArchive, scaffoldExtensionFiles } from './kit'

/**
 * EXTENSION-PRO A03 — the conformance runner.
 *
 * Two corpora:
 * - Built-in cases, generated from the scaffold: every A03 rejection
 *   rule (oversized, unsupported major, incompatible SDK range,
 *   unauthorized grant, cyclic set, altered manifest, path escape,
 *   executable entry, private key material) must actually reject, and
 *   the valid descriptor must actually validate. A case is `ok` when
 *   the kit behaves as the frozen contract requires.
 * - Entry-contract cases (A03-fix): the host worker bootstrap's
 *   entry-shape rules — a manifest-only entry export and an entry
 *   binding no tool for a declared command must fail; `inspectEntryModule`
 *   covers the shape synchronously here, and `runEntryDispatchCases`
 *   covers the dispatch half asynchronously.
 * - A fixture corpus directory (the A01 handoff fixtures): valid
 *   descriptors must validate, invalid ones must reject, protocol
 *   samples must validate as messages. Agent B runs this against the
 *   A01 exchange from B02 onward.
 */
export type ConformanceCase = { name: string; ok: boolean; detail: string }
export type ConformanceReport = { ok: boolean; cases: readonly ConformanceCase[] }

const codes = (issues: readonly { code: string }[]): string[] => issues.map((issue) => issue.code)

const scaffoldDescriptor = (): ExtensionDescriptorV1 => {
  const files = scaffoldExtensionFiles({ key: 'example.word-counter' })
  const descriptor = files.find((file) => file.path === 'descriptor.json')
  if (!descriptor) throw new Error('scaffold is missing descriptor.json')
  return JSON.parse(descriptor.contents) as ExtensionDescriptorV1
}

const scaffoldManifest = () => scaffoldDescriptor().manifest

export function runConformanceCases(): ConformanceReport {
  const cases: ConformanceCase[] = []
  const run = (name: string, check: () => { ok: boolean; detail: string }) => {
    try {
      const { ok, detail } = check()
      cases.push({ name, ok, detail })
    } catch (error) {
      cases.push({
        name,
        ok: false,
        detail: `threw: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }
  const expectReject = (
    name: string,
    result: { ok: boolean; issues: readonly { code: string }[] },
    code: string,
  ) =>
    run(name, () => ({
      ok: !result.ok && codes(result.issues).includes(code),
      detail: `expected rejection with ${code}, got ${result.ok ? 'valid' : codes(result.issues).join(', ')}`,
    }))

  run('valid scaffold descriptor validates clean', () => {
    const result = validateExtensionDescriptorV1(scaffoldDescriptor(), {
      hostSdkVersion: HOST_SDK_VERSION_V1,
    })
    return { ok: result.ok, detail: result.ok ? 'valid' : codes(result.issues).join(', ') }
  })

  expectReject(
    'oversized descriptor is rejected',
    validateExtensionDescriptorV1({
      ...scaffoldDescriptor(),
      manifest: {
        ...scaffoldManifest(),
        configSchema: {
          version: 1,
          jsonSchema: { type: 'object', description: 'x'.repeat(70_000) },
        },
      },
    }),
    'descriptor.oversized',
  )

  expectReject(
    'unsupported protocol major is rejected',
    validateExtensionDescriptorV1({ ...scaffoldDescriptor(), protocol: 2 }),
    'descriptor.unsupported_protocol_major',
  )

  expectReject(
    'incompatible SDK range is rejected',
    validateExtensionDescriptorV1({
      ...scaffoldDescriptor(),
      versions: { ...scaffoldDescriptor().versions, sdkRange: '^9.0.0' },
    }),
    'descriptor.unsupported_sdk_range',
  )

  expectReject(
    'unauthorized grant request is rejected',
    validateExtensionDescriptorV1({
      ...scaffoldDescriptor(),
      manifest: { ...scaffoldManifest(), permissions: ['bogus.grant'] },
    }),
    'descriptor.unauthorized_grant',
  )

  run('cyclic dependency pair is rejected', () => {
    const base = scaffoldDescriptor()
    const alpha: ExtensionDescriptorV1 = {
      ...base,
      plugin: 'example.alpha',
      manifest: {
        ...base.manifest,
        key: 'example.alpha',
        dependencies: ['example.beta'],
        migrations: { owner: 'example.alpha', versions: [] },
        dataOwner: 'example.alpha',
        exportOwner: 'example.alpha',
      },
    }
    const beta: ExtensionDescriptorV1 = {
      ...alpha,
      plugin: 'example.beta',
      manifest: {
        ...alpha.manifest,
        key: 'example.beta',
        dependencies: ['example.alpha'],
        migrations: { owner: 'example.beta', versions: [] },
        dataOwner: 'example.beta',
        exportOwner: 'example.beta',
      },
    }
    const result = validateDescriptorSetV1([alpha, beta])
    return {
      ok: !result.ok && codes(result.issues).includes('descriptor.cyclic_dependency'),
      detail: codes(result.issues).join(', ') || 'valid',
    }
  })

  run('altered manifest is detected by inspection', () => {
    const archive = createExtensionArchive(scaffoldManifest(), [
      { path: 'manifest.json', contents: '{}' },
    ])
    const tampered = { ...archive, manifest: { ...archive.manifest, version: '9.9.9' as const } }
    const report = inspectExtensionArchive(tampered)
    return { ok: !report.ok, detail: report.issues.join('; ') || 'inspection passed (wrong)' }
  })

  run('path-escape archive entry is rejected', () => {
    const archive = createExtensionArchive(scaffoldManifest(), [
      { path: '../evil.txt', contents: 'x' },
    ])
    const report = inspectExtensionArchive(archive)
    return { ok: !report.ok, detail: report.issues.join('; ') || 'inspection passed (wrong)' }
  })

  run('executable archive entry is rejected', () => {
    const issues = collectPackIssues([{ path: 'run.sh', contents: '#!/bin/sh\n' }])
    const archive = createExtensionArchive(scaffoldManifest(), [
      { path: 'run.sh', contents: '#!/bin/sh\n' },
    ])
    const report = inspectExtensionArchive(archive)
    return {
      ok: issues.length > 0 && !report.ok,
      detail: [...issues, ...report.issues].join('; '),
    }
  })

  run('private signing material is refused by the pack checks', () => {
    const issues = collectPackIssues([
      { path: 'signing.pem', contents: '-----BEGIN PRIVATE KEY-----\n' },
    ])
    return { ok: issues.length > 0, detail: issues.join('; ') || 'no issues (wrong)' }
  })

  /* A03-fix — the host bootstrap entry contract (B06 finding F-01).
   * Before this fix a package could pass every case above while its
   * entry exported nothing the worker bootstrap can start: B05's
   * packages exported a manifest-only `definition` plus handler
   * functions the bootstrap never reads. These cases pin the kit to
   * the bootstrap's extraction and binding rules. */

  run('manifest-only entry export fails the entry contract', () => {
    // The B05 shape: a `definition` export (manifest-only
    // defineExtension, zero tools) plus handler functions. The
    // bootstrap reads `extension` / default exports only, so this
    // module has no definition as far as the host is concerned.
    const entryModule = {
      definition: defineExtension({ manifest: scaffoldManifest() }),
      listCreate: async () => ({}),
      listRead: async () => ({}),
    }
    const report = inspectEntryModule(scaffoldDescriptor(), entryModule)
    const issue = report.issues.find((entry) => entry.code === 'entry.no_extension_definition')
    return {
      ok: !report.ok && issue?.message === 'plugin entry does not export an extension definition',
      detail: report.issues.map((entry) => entry.message).join('; ') || 'entry accepted (wrong)',
    }
  })

  run('entry binding no tool for a declared command fails the entry contract', () => {
    const entryModule = {
      extension: defineExtension({ manifest: scaffoldManifest(), tools: [] }),
    }
    const report = inspectEntryModule(scaffoldDescriptor(), entryModule)
    const issue = report.issues.find((entry) => entry.code === 'entry.command_unbound')
    return {
      ok: !report.ok && (issue?.message.includes('"word-counter.count"') ?? false),
      detail: report.issues.map((entry) => entry.message).join('; ') || 'entry accepted (wrong)',
    }
  })

  run('entry binding its declared command passes the entry contract', () => {
    const report = inspectEntryModule(scaffoldDescriptor(), { extension: scaffoldExtension() })
    return {
      ok:
        report.ok &&
        report.bindings.some(
          (binding) =>
            binding.command === 'word-counter.count' &&
            binding.tool === 'example.word-counter.count',
        ),
      detail: report.ok
        ? report.bindings.map((binding) => `${binding.command} → ${binding.tool}`).join(', ')
        : report.issues.map((entry) => entry.message).join('; '),
    }
  })

  run('zero-command descriptor accepts a tool-less definition', () => {
    const descriptor = { ...scaffoldDescriptor(), commands: [] }
    const entryModule = { extension: defineExtension({ manifest: scaffoldManifest() }) }
    const report = inspectEntryModule(descriptor, entryModule)
    return {
      ok: report.ok,
      detail: report.ok
        ? 'no commands declared, nothing to bind'
        : report.issues.map((entry) => entry.message).join('; '),
    }
  })

  return { ok: cases.every((entry) => entry.ok), cases }
}

/** The scaffold's own definition, built through the public SDK helpers. */
const scaffoldExtension = () =>
  defineExtension({
    manifest: scaffoldManifest(),
    tools: [
      defineExtensionTool({
        manifest: {
          name: 'example.word-counter.count',
          version: 1,
          input: { text: 'string' },
          output: { words: 'number' },
          permission: 'word-counter.count',
          dataSensitivity: 'public',
          rateLimit: '60/min',
          idempotency: 'none',
          approval: 'never',
          timeoutMs: 5000,
          audit: 'required',
          rollback: 'none',
        },
        execute: async (input) => ({
          words: String((input as { text?: unknown }).text ?? '')
            .split(/\s+/)
            .filter(Boolean).length,
        }),
      }),
    ],
  })

/**
 * A03-fix — the dispatch half of the entry contract, exercised
 * asynchronously: an invoke for a bound command reaches the tool and
 * its scalar result is promoted exactly as the bootstrap promotes it;
 * an invoke for an unbound command is answered protocol.unavailable.
 * Kept separate from `runConformanceCases` so that function stays
 * synchronous for existing consumers; the CLI runs both.
 */
export async function runEntryDispatchCases(): Promise<ConformanceReport> {
  const cases: ConformanceCase[] = []
  const descriptor = scaffoldDescriptor()

  const bound = await dispatchEntryCommand({
    descriptor,
    definition: scaffoldExtension(),
    message: {
      id: 'conformance-dispatch-1',
      site: 'conformance-site',
      actor: { id: 'conformance-actor', grants: ['word-counter.count'] },
      action: 'word-counter.count',
      body: { text: 'one two three' },
    },
  })
  cases.push({
    name: 'dispatch reaches the bound tool and promotes its scalar result',
    ok: bound.status === 'accepted' && bound.result.words === 3 && bound.response.words === 3,
    detail:
      bound.status === 'accepted'
        ? `accepted, result ${JSON.stringify(bound.result)}`
        : `answered ${bound.status} (wrong)`,
  })

  const unbound = await dispatchEntryCommand({
    descriptor,
    definition: defineExtension({ manifest: scaffoldManifest(), tools: [] }),
    message: {
      id: 'conformance-dispatch-2',
      site: 'conformance-site',
      actor: { id: 'conformance-actor', grants: ['word-counter.count'] },
      action: 'word-counter.count',
      body: {},
    },
  })
  cases.push({
    name: 'dispatch of an unbound command answers protocol.unavailable',
    ok: unbound.status === 'unavailable' && unbound.code === 'protocol.unavailable',
    detail:
      unbound.status === 'unavailable'
        ? 'protocol.unavailable'
        : `answered ${unbound.status} (wrong)`,
  })

  return { ok: cases.every((entry) => entry.ok), cases }
}

/**
 * Runs a directory of A01-shaped fixtures: `descriptor-*.json` must
 * validate, `invalid-*.json` must reject (single descriptors and
 * descriptor sets), `protocol-*.json` must validate as protocol
 * messages. Files with other names are ignored.
 */
export function runFixtureCorpus(fixtureDir: string): ConformanceReport {
  const cases: ConformanceCase[] = []
  for (const name of readdirSync(fixtureDir).sort()) {
    if (!name.endsWith('.json')) continue
    const parsed: unknown = JSON.parse(readFileSync(join(fixtureDir, name), 'utf8'))
    const label = `fixtures/${name}`
    if (name.startsWith('descriptor-')) {
      const result = validateExtensionDescriptorV1(parsed, {
        hostSdkVersion: HOST_SDK_VERSION_V1,
      })
      cases.push({
        name: label,
        ok: result.ok,
        detail: result.ok ? 'valid' : codes(result.issues).join(', '),
      })
    } else if (name.startsWith('invalid-')) {
      const isSet =
        parsed !== null &&
        typeof parsed === 'object' &&
        'descriptors' in parsed &&
        Array.isArray((parsed as { descriptors: unknown }).descriptors)
      const result = isSet
        ? validateDescriptorSetV1((parsed as { descriptors: unknown[] }).descriptors)
        : validateExtensionDescriptorV1(parsed)
      cases.push({
        name: label,
        ok: !result.ok,
        detail: result.ok ? 'validated (wrong)' : codes(result.issues).join(', '),
      })
    } else if (name.startsWith('protocol-')) {
      const result = validateProtocolMessageV1(parsed)
      cases.push({
        name: label,
        ok: result.ok,
        detail: result.ok ? 'valid' : codes(result.issues).join(', '),
      })
    }
  }
  return { ok: cases.every((entry) => entry.ok), cases }
}
