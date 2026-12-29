/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A07: native UI and content surfaces.
// Written failing-first: the built-in view renderers, the surface
// placement service, scoped custom records, the typed editor
// insertion/inspector model and the Puck contribution block.
import { describe, expect, it } from 'vitest'

import grammarDescriptorJson from '../fixtures/extension-contract-v1/descriptor-grammar.json'
import {
  applyPropMigrationsV1,
  validateExtensionDescriptorV1,
  type ExtensionDescriptorV1,
  type ViewNodeV1,
} from '../../src/modules/extensions/contract-v1'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
} from '../../src/modules/extensions/lifecycle'
import { exampleExtension } from '../../src/modules/extensions/example-extension'
import {
  bindStoredProps,
  escapeHtml,
  isAllowlistedHref,
  renderViewNodeHtml,
  sanitizeViewNodeV1,
} from '../../src/modules/extensions/view-render'
import {
  ExtensionSurfaceService,
  InMemoryCustomRecordStore,
  InMemorySurfacePlacementStore,
  SurfaceError,
  inspectorFieldsFor,
  insertBlockIntoLayout,
  nativeDescriptors,
  recordDefinition,
  registerNativeDescriptor,
  registerRecordDefinition,
  surfaceSlot,
} from '../../src/modules/extensions/surfaces'
import { validateLayout, type PageLayout } from '../../src/modules/public/page-builder'

const grammarDescriptor = grammarDescriptorJson as unknown as ExtensionDescriptorV1

const sanitize = (node: unknown, declaredActions?: ReadonlySet<string>) =>
  sanitizeViewNodeV1(node, { declaredActions })

describe('A07 view renderers — sanitize', () => {
  it('accepts a well-formed tree and keeps children', () => {
    const result = sanitize({
      primitive: 'heading',
      props: { text: 'Hello' },
      children: [{ primitive: 'progress', props: { value: 3, max: 4 } }],
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.node.primitive).toBe('heading')
      expect(result.node.children).toHaveLength(1)
    }
  })

  it('rejects unknown primitives, missing required props and non-object nodes', () => {
    expect(sanitize({ primitive: 'script', props: {} }).ok).toBe(false)
    expect(sanitize({ primitive: 'heading', props: {} }).ok).toBe(false)
    expect(sanitize('nope').ok).toBe(false)
    expect(sanitize(null).ok).toBe(false)
  })

  it('rejects view trees deeper than the frozen depth budget', () => {
    let node: any = { primitive: 'heading', props: { text: 'bottom' } }
    for (let i = 0; i < 10; i++)
      node = { primitive: 'heading', props: { text: 'x' }, children: [node] }
    const result = sanitize(node)
    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(result.issues.some((issue) => issue.code === 'descriptor.oversized')).toBe(true)
  })

  it('rejects link destinations outside the allowlist', () => {
    for (const href of [
      'javascript:alert(1)',
      'http://example.com/x',
      '//evil.example/x',
      'data:text/html,hi',
    ]) {
      const result = sanitize({ primitive: 'link', props: { href, label: 'x' } })
      expect(result.ok, href).toBe(false)
    }
    for (const href of ['/news', 'https://example.com/x', '#top']) {
      expect(isAllowlistedHref(href), href).toBe(true)
      expect(sanitize({ primitive: 'link', props: { href, label: 'x' } }).ok, href).toBe(true)
    }
  })

  it('rejects actions and form submit actions that are not declared commands', () => {
    const declared = new Set(['grammar.check'])
    expect(
      sanitize({ primitive: 'action', props: { action: 'grammar.check', label: 'Run' } }, declared)
        .ok,
    ).toBe(true)
    const bad = sanitize(
      { primitive: 'action', props: { action: 'grammar.delete-everything', label: 'Run' } },
      declared,
    )
    expect(bad.ok).toBe(false)
    if (!bad.ok)
      expect(bad.issues.some((issue) => issue.code === 'descriptor.undeclared_command')).toBe(true)
    const badForm = sanitize(
      {
        primitive: 'form',
        props: { fields: [{ name: 'q', type: 'text' }], submitAction: 'nope.nope' },
      },
      declared,
    )
    expect(badForm.ok).toBe(false)
  })

  it('rejects malformed form fields, prices, tables and oversized text', () => {
    expect(
      sanitize({ primitive: 'form', props: { fields: [{ name: 'q', type: 'widget' }] } }).ok,
    ).toBe(false)
    expect(sanitize({ primitive: 'form', props: { fields: 'nope' } }).ok).toBe(false)
    expect(sanitize({ primitive: 'price', props: { amount: '12', currency: 'USD' } }).ok).toBe(
      false,
    )
    expect(sanitize({ primitive: 'price', props: { amount: 12, currency: 'usd' } }).ok).toBe(false)
    expect(sanitize({ primitive: 'table', props: { columns: ['a'], rows: 'nope' } }).ok).toBe(false)
    expect(sanitize({ primitive: 'heading', props: { text: 'x'.repeat(5000) } }).ok).toBe(false)
  })

  it('clamps progress into range instead of failing', () => {
    const result = sanitize({ primitive: 'progress', props: { value: 150, max: 100 } })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.node.props.value).toBe(100)
  })
})

describe('A07 view renderers — HTML output is escaped and deterministic', () => {
  it('escapes text and attribute values', () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;')
    const result = sanitize({
      primitive: 'heading',
      props: { text: '<script>alert("x")</script> & friends' },
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      const html = renderViewNodeHtml(result.node)
      expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; friends')
      expect(html).not.toContain('<script>')
    }
  })

  it('renders every primitive with its frozen shape', () => {
    const render = (node: unknown, declared?: ReadonlySet<string>) => {
      const result = sanitize(node, declared)
      if (!result.ok) throw new Error(JSON.stringify(result.issues))
      return renderViewNodeHtml(result.node)
    }
    expect(render({ primitive: 'heading', props: { text: 'Title', level: 3 } })).toBe(
      '<h3>Title</h3>',
    )
    expect(render({ primitive: 'link', props: { href: '/news', label: 'News' } })).toBe(
      '<a href="/news">News</a>',
    )
    expect(
      render(
        { primitive: 'action', props: { action: 'grammar.check', label: 'Check' } },
        new Set(['grammar.check']),
      ),
    ).toBe('<button type="button" data-extension-action="grammar.check">Check</button>')
    expect(
      render({ primitive: 'error', props: { code: 'contribution.missing', message: 'Gone' } }),
    ).toBe('<div role="alert" data-error-code="contribution.missing">Gone</div>')
    expect(render({ primitive: 'progress', props: { value: 1, max: 4 } })).toBe(
      '<progress value="1" max="4"></progress>',
    )
    const price = render({ primitive: 'price', props: { amount: 1234.5, currency: 'USD' } })
    expect(price).toContain('data-currency="USD"')
    expect(price).toContain('1,234.50')
    const table = render({
      primitive: 'table',
      props: {
        columns: ['Name', 'Qty'],
        rows: [
          ['<b>Tea</b>', 2],
          ['Coffee', true],
        ],
      },
    })
    expect(table).toContain('<th>Name</th>')
    expect(table).toContain('<td>&lt;b&gt;Tea&lt;/b&gt;</td>')
    expect(table).toContain('<td>2</td>')
    const form = render(
      {
        primitive: 'form',
        props: {
          fields: [
            {
              name: 'strictness',
              type: 'select',
              options: ['standard', 'strict'],
              value: 'strict',
            },
            { name: 'note', type: 'text', label: 'Note' },
          ],
          submitAction: 'grammar.check',
        },
      },
      new Set(['grammar.check']),
    )
    expect(form).toContain('<form data-extension-form data-submit-action="grammar.check">')
    expect(form).toContain('<option value="strict" selected>strict</option>')
    expect(form).toContain('name="note"')
  })

  it('binds stored props into the root view node, stored values winning', () => {
    const view: ViewNodeV1 = { primitive: 'heading', props: { text: 'Default', level: 2 } }
    const bound = bindStoredProps(view, { text: 'Custom', extra: 'kept-in-props' })
    expect(bound.props.text).toBe('Custom')
    expect(bound.props.level).toBe(2)
    expect(view.props.text).toBe('Default')
  })
})

/* ------------------------------------------------------------------ */
/* Surface service                                                     */
/* ------------------------------------------------------------------ */

const makeLifecycle = () => {
  const store = new InMemoryExtensionRecordStore()
  const service = new ExtensionLifecycleService(
    {
      coreVersion: '0.1.0',
      schemaVersion: '1.0.0',
      grantedPermissions: [],
      now: () => '2026-12-26T00:00:00.000Z',
    },
    store,
  )
  return { service, store }
}

const makeSurfaceService = async (enableGrammar = true) => {
  const { service: lifecycle } = makeLifecycle()
  lifecycle.discover({
    manifest: grammarDescriptor.manifest,
    source: 'local-deployment',
    trusted: true,
  })
  if (enableGrammar) {
    lifecycle.install('example.grammar')
    await lifecycle.enable('example.grammar')
  }
  const descriptors = new Map<string, ExtensionDescriptorV1>([
    ['example.grammar', grammarDescriptor],
  ])
  const placements = new InMemorySurfacePlacementStore()
  const records = new InMemoryCustomRecordStore()
  const surface = new ExtensionSurfaceService({
    lifecycle,
    descriptors: () => descriptors,
    placements,
    records,
    now: () => '2026-12-26T01:00:00.000Z',
  })
  return { surface, lifecycle, placements, records, descriptors }
}

describe('A07 surface service — slots and placements', () => {
  it('knows the six workbook slots with their frozen surfaces', () => {
    expect(surfaceSlot('menu')?.surface).toBe('admin')
    expect(surfaceSlot('dashboard')?.surface).toBe('admin')
    expect(surfaceSlot('settings')?.surface).toBe('admin')
    expect(surfaceSlot('account')?.surface).toBe('account')
    expect(surfaceSlot('public-theme')?.surface).toBe('public')
    expect(surfaceSlot('puck')?.surface).toBe('public')
    expect(surfaceSlot('nope')).toBeUndefined()
  })

  it('places, edits, publishes and renders a contribution on the settings slot', async () => {
    const { surface } = await makeSurfaceService()
    const placement = await surface.place({
      slot: 'settings',
      contributionId: 'example.grammar.settings-panel',
      props: { level: 'strict' },
      propsVersion: 1,
    })
    expect(placement.status).toBe('draft')
    expect(placement.plugin).toBe('example.grammar')

    const preview = await surface.renderSlot('settings', { mode: 'preview' })
    expect(preview.entries).toHaveLength(1)
    expect(preview.entries[0].state).toBe('rendered')
    // Stored props were v1 ({level}); the descriptor migrates level -> strictness,
    // and the form renders with the migrated value bound.
    expect(preview.entries[0].html).toContain('<option value="strict" selected>strict</option>')

    const published = await surface.updatePlacement(placement.id, { status: 'published' })
    expect(published.status).toBe('published')
    const pub = await surface.renderSlot('settings', { mode: 'public' })
    expect(pub.entries).toHaveLength(1)
    expect(pub.entries[0].state).toBe('rendered')
  })

  it('keeps draft placements out of public renders', async () => {
    const { surface } = await makeSurfaceService()
    await surface.place({
      slot: 'dashboard',
      contributionId: 'example.grammar.help-note',
      props: {},
      status: 'draft',
    })
    const pub = await surface.renderSlot('dashboard', { mode: 'public' })
    expect(pub.entries).toHaveLength(0)
    const preview = await surface.renderSlot('dashboard', { mode: 'preview' })
    expect(preview.entries).toHaveLength(1)
    expect(preview.entries[0].html).toContain('Checks run locally')
  })

  it('rejects unknown slots, bad theme slots and oversized props at placement time', async () => {
    const { surface } = await makeSurfaceService()
    await expect(
      surface.place({ slot: 'nope' as never, contributionId: 'example.grammar.help-note' }),
    ).rejects.toMatchObject({ code: 'surface.unknown_slot' })
    await expect(
      surface.place({
        slot: 'public-theme',
        themeSlot: 'sidebar',
        contributionId: 'example.grammar.help-note',
      }),
    ).rejects.toMatchObject({ code: 'surface.invalid_theme_slot' })
    await expect(
      surface.place({
        slot: 'dashboard',
        contributionId: 'not-a-contribution-id',
      }),
    ).rejects.toMatchObject({ code: 'surface.invalid_contribution_id' })
    await expect(
      surface.place({
        slot: 'dashboard',
        contributionId: 'example.grammar.help-note',
        props: { blob: 'x'.repeat(20_000) },
      }),
    ).rejects.toMatchObject({ code: 'surface.props_too_large' })
  })

  it('scopes placements by site: global placements render everywhere, site ones only at home', async () => {
    const { surface } = await makeSurfaceService()
    await surface.place({
      slot: 'dashboard',
      contributionId: 'example.grammar.help-note',
      status: 'published',
    })
    await surface.place({
      slot: 'dashboard',
      contributionId: 'example.grammar.help-note',
      siteId: 'site-a',
      status: 'published',
    })
    const forA = await surface.renderSlot('dashboard', { mode: 'public', siteId: 'site-a' })
    expect(forA.entries).toHaveLength(2)
    const forB = await surface.renderSlot('dashboard', { mode: 'public', siteId: 'site-b' })
    expect(forB.entries).toHaveLength(1)
  })

  it('filters public-theme placements by theme slot and rejects surface mismatches', async () => {
    const { exampleExtensionDescriptor } = await import(
      '../../src/modules/extensions/native-surfaces'
    )
    const { service: lifecycle } = makeLifecycle()
    lifecycle.discover({
      manifest: exampleExtension.manifest,
      source: 'local-deployment',
      trusted: true,
      hooks: exampleExtension.hooks,
    })
    lifecycle.install('example.health-check')
    await lifecycle.enable('example.health-check')
    const surface = new ExtensionSurfaceService({
      lifecycle,
      descriptors: () =>
        new Map<string, ExtensionDescriptorV1>([
          ['example.health-check', exampleExtensionDescriptor],
        ]),
      placements: new InMemorySurfacePlacementStore(),
      records: new InMemoryCustomRecordStore(),
      now: () => '2026-12-26T01:00:00.000Z',
    })
    await surface.place({
      slot: 'public-theme',
      themeSlot: 'announcement',
      contributionId: 'example.health-check.public-banner',
      props: { title: 'Old title' },
      propsVersion: 1,
      status: 'published',
    })
    const announcement = await surface.renderSlot('public-theme', {
      mode: 'public',
      themeSlot: 'announcement',
    })
    expect(announcement.entries).toHaveLength(1)
    // v1 props {title} migrate to v2 {text} along the declared chain.
    expect(announcement.entries[0].html).toContain('Old title')
    const footer = await surface.renderSlot('public-theme', { mode: 'public', themeSlot: 'footer' })
    expect(footer.entries).toHaveLength(0)
    // An admin-surface contribution cannot be placed on a public slot.
    await expect(
      surface.place({
        slot: 'public-theme',
        themeSlot: 'footer',
        contributionId: 'example.health-check.dashboard-card',
      }),
    ).rejects.toMatchObject({ code: 'surface.surface_mismatch' })
  })
})

describe('A07 surface service — removal, reinstall, unknown props', () => {
  it('missing plugin: preview renders the frozen fallback, public omits and logs the code', async () => {
    const { surface, lifecycle } = await makeSurfaceService()
    const placement = await surface.place({
      slot: 'dashboard',
      contributionId: 'example.grammar.help-note',
      props: { text: 'Kept' },
      status: 'published',
    })
    await lifecycle.uninstall('example.grammar')

    const preview = await surface.renderSlot('dashboard', { mode: 'preview' })
    expect(preview.entries).toHaveLength(1)
    expect(preview.entries[0].state).toBe('missing')
    expect(preview.entries[0].html).toContain('contribution.missing')
    expect(preview.entries[0].html).toContain('example.grammar.help-note')

    const pub = await surface.renderSlot('dashboard', { mode: 'public' })
    expect(pub.entries).toHaveLength(0)
    expect(pub.diagnostics.some((entry) => entry.code === 'contribution.missing')).toBe(true)

    // The placement itself is host data: uninstall never deletes it.
    const stored = await surface.listPlacements()
    expect(stored.find((entry) => entry.id === placement.id)?.props).toEqual({ text: 'Kept' })
  })

  it('reinstall restores rendering with the preserved props, and unrelated edits leave them untouched', async () => {
    const { surface, lifecycle } = await makeSurfaceService()
    const placement = await surface.place({
      slot: 'dashboard',
      contributionId: 'example.grammar.help-note',
      props: { text: 'Still here', futureProp: { nested: [1, 2] } },
      status: 'published',
    })
    await lifecycle.uninstall('example.grammar')
    lifecycle.discover({
      manifest: grammarDescriptor.manifest,
      source: 'local-deployment',
      trusted: true,
    })
    lifecycle.install('example.grammar')
    await lifecycle.enable('example.grammar')

    const pub = await surface.renderSlot('dashboard', { mode: 'public' })
    expect(pub.entries).toHaveLength(1)
    expect(pub.entries[0].html).toContain('Still here')

    // Editing an unrelated placement must not disturb this one's props.
    const other = await surface.place({
      slot: 'dashboard',
      contributionId: 'example.grammar.help-note',
      props: { text: 'Other' },
    })
    await surface.updatePlacement(other.id, { props: { text: 'Other v2' } })
    const stored = (await surface.listPlacements()).find((entry) => entry.id === placement.id)
    expect(stored?.props).toEqual({ text: 'Still here', futureProp: { nested: [1, 2] } })
  })

  it('unmigratable stored props render the fallback with the frozen code', async () => {
    const { surface } = await makeSurfaceService()
    // settings-panel is at propsVersion 2; a placement stored at v3 has no
    // migration chain down to the current version.
    await surface.place({
      slot: 'settings',
      contributionId: 'example.grammar.settings-panel',
      props: { strictness: 'strict' },
      propsVersion: 3,
      status: 'published',
    })
    const preview = await surface.renderSlot('settings', { mode: 'preview' })
    expect(preview.entries[0].state).toBe('unmigratable')
    expect(preview.entries[0].html).toContain('contribution.props_unmigratable')
    const pub = await surface.renderSlot('settings', { mode: 'public' })
    expect(pub.entries).toHaveLength(0)
    expect(pub.diagnostics.some((entry) => entry.code === 'contribution.props_unmigratable')).toBe(
      true,
    )
  })

  it('a disabled (not enabled) plugin contributes nothing publicly', async () => {
    const { surface, lifecycle } = await makeSurfaceService()
    await surface.place({
      slot: 'dashboard',
      contributionId: 'example.grammar.help-note',
      status: 'published',
    })
    await lifecycle.disable('example.grammar')
    const pub = await surface.renderSlot('dashboard', { mode: 'public' })
    expect(pub.entries).toHaveLength(0)
    const preview = await surface.renderSlot('dashboard', { mode: 'preview' })
    expect(preview.entries[0].state).toBe('missing')
  })
})

/* ------------------------------------------------------------------ */
/* Inspector + editor insertion                                        */
/* ------------------------------------------------------------------ */

describe('A07 inspector and typed editor insertion', () => {
  it('derives inspector fields from form fields and from view root props', () => {
    const form = grammarDescriptor.contributions.find(
      (entry) => entry.id === 'example.grammar.settings-panel',
    )!
    const fields = inspectorFieldsFor(form)
    expect(fields).toEqual([
      {
        name: 'strictness',
        label: 'strictness',
        type: 'select',
        options: ['standard', 'strict'],
        required: false,
      },
    ])
    const heading = grammarDescriptor.contributions.find(
      (entry) => entry.id === 'example.grammar.help-note',
    )!
    const headingFields = inspectorFieldsFor(heading)
    expect(headingFields).toEqual([{ name: 'text', label: 'text', type: 'text', required: true }])
  })

  it('validates typed props: wrong types fail per-field, unknown props are preserved not rejected', async () => {
    const { surface } = await makeSurfaceService()
    const bad = surface.validateContributionProps('example.grammar.settings-panel', {
      strictness: 42,
    })
    expect(bad.ok).toBe(false)
    expect(bad.errors[0].field).toBe('strictness')
    const badOption = surface.validateContributionProps('example.grammar.settings-panel', {
      strictness: 'extreme',
    })
    expect(badOption.ok).toBe(false)
    const good = surface.validateContributionProps('example.grammar.settings-panel', {
      strictness: 'strict',
      somethingNew: { from: 'the future' },
    })
    expect(good.ok).toBe(true)
  })

  it('builds a Puck contribution block with stable shape and validates it into a layout', async () => {
    const { surface } = await makeSurfaceService()
    const block = surface.buildContributionBlock('example.grammar.help-note', {
      text: 'Inserted by the editor action',
    })
    expect(block.component).toBe('extension.contribution')
    expect(block.componentVersion).toBe(1)
    expect(block.props.contributionId).toBe('example.grammar.help-note')
    expect(block.props.propsVersion).toBe(2)
    expect(JSON.parse(String(block.props.valuesJson))).toEqual({
      text: 'Inserted by the editor action',
    })

    const layout: PageLayout = {
      version: 1,
      id: 'layout-a07',
      siteId: 'site-a',
      path: '/a07',
      status: 'draft',
      themeId: 'neutral-starter',
      surface: 'page',
      slot: 'main',
      blocks: [],
      revision: 1,
    }
    const inserted = insertBlockIntoLayout(layout, block)
    expect(inserted.revision).toBe(2)
    expect(inserted.blocks).toHaveLength(1)
    const checked = validateLayout(inserted)
    expect(checked.errors.filter((error) => !error.startsWith('Unavailable component'))).toEqual([])
    expect(checked.layout.blocks).toHaveLength(1)
    expect(checked.layout.blocks[0].component).toBe('extension.contribution')

    expect(() =>
      surface.buildContributionBlock('example.grammar.help-note', { text: 42 }),
    ).toThrowError(SurfaceError)
    expect(() => surface.buildContributionBlock('example.absent.nope', {})).toThrowError(
      expect.objectContaining({ code: 'contribution.missing' }),
    )
  })
})

/* ------------------------------------------------------------------ */
/* Custom records                                                      */
/* ------------------------------------------------------------------ */

describe('A07 scoped custom records', () => {
  it('registers versioned definitions and rejects conflicting re-registration', () => {
    registerRecordDefinition({
      plugin: 'example.grammar',
      name: 'check-note',
      version: 1,
      fields: [
        { name: 'note', type: 'text', required: true },
        { name: 'count', type: 'number' },
        { name: 'flagged', type: 'boolean' },
        { name: 'kind', type: 'select', options: ['typo', 'style'] },
      ],
    })
    expect(recordDefinition('example.grammar', 'check-note')?.version).toBe(1)
    // Identical re-registration is a no-op.
    registerRecordDefinition({
      plugin: 'example.grammar',
      name: 'check-note',
      version: 1,
      fields: [
        { name: 'note', type: 'text', required: true },
        { name: 'count', type: 'number' },
        { name: 'flagged', type: 'boolean' },
        { name: 'kind', type: 'select', options: ['typo', 'style'] },
      ],
    })
    expect(() =>
      registerRecordDefinition({
        plugin: 'example.grammar',
        name: 'check-note',
        version: 1,
        fields: [{ name: 'other', type: 'text' }],
      }),
    ).toThrowError(expect.objectContaining({ code: 'records.conflicting_definition' }))
    expect(() =>
      registerRecordDefinition({ plugin: 'bad', name: 'x', version: 1, fields: [] }),
    ).toThrowError(SurfaceError)
  })

  it('writes, reads and revises records with type validation and unknown-field preservation', async () => {
    const { surface } = await makeSurfaceService()
    const created = await surface.putRecord({
      plugin: 'example.grammar',
      definition: 'check-note',
      siteId: 'site-a',
      key: 'note-1',
      data: { note: 'Hello', count: 2, futureField: 'preserved' },
    })
    expect(created.revision).toBe(1)
    expect(created.definitionVersion).toBe(1)

    const read = await surface.getRecord('example.grammar', 'check-note', 'site-a', 'note-1')
    expect(read?.data).toEqual({ note: 'Hello', count: 2, futureField: 'preserved' })

    await expect(
      surface.putRecord({
        plugin: 'example.grammar',
        definition: 'check-note',
        siteId: 'site-a',
        key: 'note-2',
        data: { count: 'two' },
      }),
    ).rejects.toMatchObject({ code: 'records.validation_failed' })
    await expect(
      surface.putRecord({
        plugin: 'example.grammar',
        definition: 'check-note',
        siteId: 'site-a',
        key: 'note-3',
        data: { note: 'x', kind: 'grammar' },
      }),
    ).rejects.toMatchObject({ code: 'records.validation_failed' })
    await expect(
      surface.putRecord({
        plugin: 'example.grammar',
        definition: 'nope',
        siteId: 'site-a',
        key: 'note-4',
        data: {},
      }),
    ).rejects.toMatchObject({ code: 'records.unknown_definition' })

    const revised = await surface.putRecord({
      plugin: 'example.grammar',
      definition: 'check-note',
      siteId: 'site-a',
      key: 'note-1',
      data: { note: 'Updated', count: 3 },
      expectedRevision: 1,
    })
    expect(revised.revision).toBe(2)
    await expect(
      surface.putRecord({
        plugin: 'example.grammar',
        definition: 'check-note',
        siteId: 'site-a',
        key: 'note-1',
        data: { note: 'Stale writer' },
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: 'records.revision_conflict' })
  })

  it('hides records across plugin and site scopes', async () => {
    const { surface } = await makeSurfaceService()
    await surface.putRecord({
      plugin: 'example.grammar',
      definition: 'check-note',
      siteId: 'site-a',
      key: 'shared-key',
      data: { note: 'A' },
    })
    expect(
      await surface.getRecord('example.grammar', 'check-note', 'site-b', 'shared-key'),
    ).toBeNull()
    expect(
      await surface.getRecord('example.other', 'check-note', 'site-a', 'shared-key'),
    ).toBeNull()
    expect(
      await surface.listRecords({
        plugin: 'example.grammar',
        definition: 'check-note',
        siteId: 'site-b',
      }),
    ).toHaveLength(0)
    expect(
      await surface.listRecords({
        plugin: 'example.grammar',
        definition: 'check-note',
        siteId: 'site-a',
      }),
    ).toHaveLength(1)
  })

  it('a newer definition version is additive: old records stay readable, new fields default on write', async () => {
    registerRecordDefinition({
      plugin: 'example.grammar',
      name: 'check-note',
      version: 2,
      fields: [
        { name: 'note', type: 'text', required: true },
        { name: 'count', type: 'number' },
        { name: 'flagged', type: 'boolean' },
        { name: 'kind', type: 'select', options: ['typo', 'style'] },
        { name: 'severity', type: 'select', options: ['low', 'high'] },
      ],
    })
    const { surface } = await makeSurfaceService()
    const old = await surface.getRecord('example.grammar', 'check-note', 'site-a', 'note-1')
    // Written under v1 in the earlier test's store? No — this is a fresh
    // store; write one under an explicit v1 pin, then read it back.
    expect(old).toBeNull()
    const pinned = await surface.putRecord({
      plugin: 'example.grammar',
      definition: 'check-note',
      definitionVersion: 1,
      siteId: 'site-a',
      key: 'legacy-1',
      data: { note: 'Legacy' },
    })
    expect(pinned.definitionVersion).toBe(1)
    const read = await surface.getRecord('example.grammar', 'check-note', 'site-a', 'legacy-1')
    expect(read?.data.note).toBe('Legacy')
    const upgraded = await surface.putRecord({
      plugin: 'example.grammar',
      definition: 'check-note',
      siteId: 'site-a',
      key: 'legacy-1',
      data: { note: 'Legacy', severity: 'high' },
      expectedRevision: 1,
    })
    expect(upgraded.definitionVersion).toBe(2)
    expect(upgraded.data.severity).toBe('high')
  })
})

/* ------------------------------------------------------------------ */
/* The in-tree example descriptor                                      */
/* ------------------------------------------------------------------ */

describe('A07 native descriptor for the in-tree example extension', () => {
  it('validates under the frozen A01 rules and registers natively', async () => {
    const { exampleExtensionDescriptor } = await import(
      '../../src/modules/extensions/native-surfaces'
    )
    const validation = validateExtensionDescriptorV1(exampleExtensionDescriptor)
    expect(validation.issues).toEqual([])
    expect(exampleExtensionDescriptor.plugin).toBe(exampleExtension.manifest.key)
    expect(exampleExtensionDescriptor.manifest).toEqual(exampleExtension.manifest)
    const surfaces = new Set(exampleExtensionDescriptor.contributions.map((entry) => entry.surface))
    expect(surfaces).toEqual(new Set(['admin', 'account', 'public']))
    registerNativeDescriptor(exampleExtensionDescriptor)
    expect(nativeDescriptors().get('example.health-check')).toBe(exampleExtensionDescriptor)
    // The public banner contribution carries a prop migration chain.
    const banner = exampleExtensionDescriptor.contributions.find(
      (entry) => entry.id === 'example.health-check.public-banner',
    )!
    expect(banner.propsVersion).toBe(2)
    const migrated = applyPropMigrationsV1(exampleExtensionDescriptor, banner.id, 1, {
      title: 'Old title',
    })
    expect(migrated).toMatchObject({ ok: true, props: { text: 'Old title' }, toVersion: 2 })
  })
})
