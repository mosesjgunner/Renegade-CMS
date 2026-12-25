'use client'

import '@puckeditor/core/no-external.css'
import { Puck, createUsePuck, type Config, type Data, type Field } from '@puckeditor/core'
import { useCallback, useEffect, useMemo, useState } from 'react'

import {
  slotFieldNames,
  type BlockInteraction,
  type BlockStyleOverrides,
  type LayoutBlock,
  type PageLayout,
  type PresentationField,
  type ReferenceValue,
} from '../public/page-builder'
import { paletteFor, puckVisualEditor } from './puck-adapter'
import type { PresentationDocument, ResponsivePolicyId } from './contracts'
import { editorFieldPlan, type GuidanceMode } from '../guided/guidance'
import { resolveTheme } from './registry'
import { BlockStyleScope } from './BlockStyle'
import { InteractionsInspector } from './InteractionsInspector'
import { StyleInspector } from './StyleInspector'
import { styleApplies, styleableProperties } from './style-engine'
import { KitIcon, isKitIconName, kitIconInfo, KIT_ICON_NAMES } from './icons'

/** Every block id in a layout, slot children included — the target
 * list the InteractionsInspector offers beside 'self' (PX-06). */
function layoutBlockIds(layout: PageLayout): string[] {
  const ids: string[] = []
  const walk = (blocks: LayoutBlock[]) => {
    for (const block of blocks) {
      ids.push(block.id)
      for (const value of Object.values(block.props)) {
        if (
          Array.isArray(value) &&
          value.length > 0 &&
          typeof value[0] === 'object' &&
          value[0] !== null &&
          'component' in (value[0] as Record<string, unknown>)
        )
          walk(value as LayoutBlock[])
      }
    }
  }
  walk(layout.blocks)
  return ids
}

function documentFor(layout: PageLayout): PresentationDocument {
  const theme = resolveTheme(layout.themeId)
  const slot = layout.slot ?? 'main'
  return {
    version: 1,
    siteId: layout.siteId,
    theme: { id: theme.id, version: theme.version },
    template: { id: 'layout', version: '1.0.0' },
    surface: 'layout',
    slots: { [slot]: layout.blocks },
  }
}

export function toEditorData(layout: PageLayout): Data {
  return puckVisualEditor.toEditor(documentFor(layout))
}

export function fromEditorData(layout: PageLayout, data: Data): PageLayout {
  const document = puckVisualEditor.fromEditor(documentFor(layout), data)
  return {
    ...layout,
    blocks: document.slots[layout.slot ?? 'main'] ?? [],
    revision: layout.revision + 1,
  }
}

function ReferenceChooser({
  value,
  onChange,
  kind,
  layoutId,
}: {
  value?: ReferenceValue
  onChange: (value: ReferenceValue | undefined) => void
  kind: 'media' | 'link'
  layoutId: string
}) {
  const [error, setError] = useState('')
  const [options, setOptions] = useState<ReferenceValue[]>([])
  const loadChoices = useCallback(() => {
    setError('')
    void fetch(`/api/layouts/${layoutId}/choices?kind=${kind}`, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Choices unavailable.')
        return response.json()
      })
      .then((body) => setOptions(Array.isArray(body.options) ? body.options : []))
      .catch(() => setError('Choices unavailable. Refresh to retry.'))
  }, [kind, layoutId])
  useEffect(loadChoices, [loadChoices])
  return (
    <>
      {error ? <span role="alert">{error}</span> : null}
      <select
        aria-label={kind === 'media' ? 'Choose media from library' : 'Choose internal destination'}
        value={value?.id ?? ''}
        onChange={(event) => onChange(options.find((option) => option.id === event.target.value))}
      >
        <option value="">Choose…</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
      <button type="button" onClick={loadChoices}>
        Refresh {kind} choices
      </button>
    </>
  )
}

function QueryEditor({
  value,
  onChange,
}: {
  value?: Record<string, unknown>
  onChange: (value: object) => void
}) {
  const query = { collection: 'content', limit: 6, sort: 'newest', ...value }
  return (
    <fieldset aria-label="Content query" style={{ display: 'grid', gap: 8 }}>
      <select
        value={String(query.collection)}
        onChange={(event) => onChange({ ...query, collection: event.target.value })}
      >
        <option value="content">Articles and pages</option>
        <option value="events">Events</option>
        <option value="albums">Albums</option>
        <option value="discussions">Discussions</option>
      </select>
      <select
        value={String(query.sort)}
        onChange={(event) => onChange({ ...query, sort: event.target.value })}
      >
        <option value="newest">Newest first</option>
        <option value="oldest">Oldest first</option>
        <option value="title">Title</option>
      </select>
      <input
        aria-label="Maximum results"
        type="number"
        min={1}
        max={24}
        value={Number(query.limit)}
        onChange={(event) => onChange({ ...query, limit: Number(event.target.value) })}
      />
    </fieldset>
  )
}

function IconChooser({
  value,
  onChange,
  label,
}: {
  value: unknown
  onChange: (value: string | undefined) => void
  label: string
}) {
  const selected = isKitIconName(value) ? value : undefined
  const info = selected ? kitIconInfo(selected) : undefined
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <select
        aria-label={label}
        value={selected ?? ''}
        onChange={(event) =>
          onChange(isKitIconName(event.target.value) ? event.target.value : undefined)
        }
      >
        <option value="">Default / none</option>
        {KIT_ICON_NAMES.map((name) => {
          const choice = kitIconInfo(name)
          return (
            <option key={name} value={name}>
              {choice.label}
              {choice.license ? ' (Tabler)' : ''}
            </option>
          )
        })}
      </select>
      {selected && info ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <KitIcon name={selected} size="1.75rem" />
          <span>{info.label}</span>
          {info.license ? (
            <a href={info.license} target="_blank" rel="noreferrer">
              MIT license
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function puckField(field: PresentationField, layoutId: string, iconField: boolean): Field {
  if (iconField && field.type === 'select')
    return {
      type: 'custom',
      label: field.label,
      render: ({ value, onChange }) => (
        <IconChooser value={value} onChange={onChange} label={field.label} />
      ),
    }
  if (field.type === 'slot') return { type: 'slot', label: field.label }
  if (field.type === 'text') return { type: 'text', label: field.label }
  if (field.type === 'long-text') return { type: 'textarea', label: field.label }
  if (field.type === 'number')
    return { type: 'number', label: field.label, min: field.min, max: field.max }
  if (field.type === 'boolean')
    return {
      type: 'radio',
      label: field.label,
      options: [
        { label: 'Yes', value: true },
        { label: 'No', value: false },
      ],
    }
  if (field.type === 'select' || field.type === 'alignment' || field.type === 'token')
    return {
      type: 'select',
      label: field.label,
      options: field.options.map((value) => ({ label: value, value })),
    }
  if (field.type === 'content-query')
    return {
      type: 'custom',
      label: field.label,
      render: ({ value, onChange }) => (
        <QueryEditor value={value as Record<string, unknown>} onChange={onChange} />
      ),
    }
  return {
    type: 'custom',
    label: field.label,
    render: ({ value, onChange }) => (
      <ReferenceChooser
        value={value as ReferenceValue}
        onChange={onChange}
        kind={field.type as 'media' | 'link'}
        layoutId={layoutId}
      />
    ),
  }
}

const useEditor = createUsePuck()

function SelectedBlockStyleInspector(props: React.ComponentProps<typeof StyleInspector>) {
  const blockProps = useEditor((store) => store.selectedItem?.props)
  return <StyleInspector {...props} blockProps={blockProps} />
}

const ROOT_BLOCK_ZONE = 'root:default-zone'

function KeyboardBlockControls() {
  const state = useEditor((store) => store.appState)
  const dispatch = useEditor((store) => store.dispatch)
  const config = useEditor((store) => store.config)
  const [insertType, setInsertType] = useState('publisher.hero')
  const [blockSearch, setBlockSearch] = useState('')
  const search = blockSearch.trim().toLowerCase()
  const available = Object.entries(config.components).filter(([type, definition]) =>
    `${definition.label ?? type} ${type}`.toLowerCase().includes(search),
  )
  const selectedType = available.some(([type]) => type === insertType)
    ? insertType
    : available[0]?.[0] || ''
  const selection = state.ui.itemSelector
  const nestedSelection = !!selection?.zone && selection.zone !== ROOT_BLOCK_ZONE
  // The toolbar operates on the top-level list. A nested index names a
  // different block in its own slot; never reuse it as a top-level index.
  const index = nestedSelection ? undefined : selection?.index
  const selected = typeof index === 'number' && state.data.content[index]
  return (
    <div aria-label="Keyboard block controls" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      <input
        type="search"
        aria-label="Search blocks"
        value={blockSearch}
        onChange={(event) => setBlockSearch(event.target.value)}
        placeholder="Search blocks"
      />
      <select
        aria-label="Block to add"
        value={selectedType}
        disabled={!selectedType}
        onChange={(event) => setInsertType(event.target.value)}
      >
        {!available.length ? <option value="">No matching blocks</option> : null}
        {available.map(([type, definition]) => (
          <option key={type} value={type}>
            {definition.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={!selectedType}
        onClick={() =>
          dispatch({
            type: 'insert',
            componentType: selectedType,
            destinationIndex: state.data.content.length,
            destinationZone: ROOT_BLOCK_ZONE,
          })
        }
      >
        Add block
      </button>
      <select
        aria-label="Selected block"
        value={selected ? String(index) : ''}
        onChange={(event) =>
          dispatch({
            type: 'setUi',
            ui: {
              itemSelector:
                event.target.value === ''
                  ? null
                  : { index: Number(event.target.value), zone: ROOT_BLOCK_ZONE },
            },
          })
        }
      >
        <option value="">Select a block</option>
        {state.data.content.map((item, i) => (
          <option key={item.props.id} value={i}>
            {i + 1}. {String(item.props.title ?? config.components[item.type]?.label ?? item.type)}
          </option>
        ))}
      </select>
      {nestedSelection ? <span>These controls apply to top-level blocks.</span> : null}
      <button
        type="button"
        disabled={!selected || index === 0}
        onClick={() =>
          dispatch({
            type: 'reorder',
            sourceIndex: index!,
            destinationIndex: index! - 1,
            destinationZone: ROOT_BLOCK_ZONE,
          })
        }
      >
        Move up
      </button>
      <button
        type="button"
        disabled={!selected || index === state.data.content.length - 1}
        onClick={() =>
          dispatch({
            type: 'reorder',
            sourceIndex: index!,
            destinationIndex: index! + 1,
            destinationZone: ROOT_BLOCK_ZONE,
          })
        }
      >
        Move down
      </button>
      <button
        type="button"
        disabled={!selected}
        onClick={() =>
          dispatch({ type: 'duplicate', sourceIndex: index!, sourceZone: ROOT_BLOCK_ZONE })
        }
      >
        Duplicate block
      </button>
      <button
        type="button"
        disabled={!selected}
        onClick={() => dispatch({ type: 'remove', index: index!, zone: ROOT_BLOCK_ZONE })}
      >
        Delete block
      </button>
    </div>
  )
}

export function VisualEditor({
  layout,
  onChange,
  onPublish,
  responsivePolicy,
  guidanceMode = 'advanced',
}: {
  layout: PageLayout
  onChange: (layout: PageLayout) => void
  onPublish: (layout: PageLayout) => void
  /**
   * The site package's derived responsive policy, threaded from
   * BuilderShell (SITE-02 PX-06, the PX-02 filed-forward item). The
   * canvas applies style overrides under this policy so what the
   * editor shows is what the public path publishes for the site.
   * Until the shell's overview lands (or for callers that never
   * provide one) the canvas keeps the PX-02 default of v2.
   */
  responsivePolicy?: ResponsivePolicyId
  /**
   * SITE-02 PX-14 guidance mode, threaded from BuilderShell. In
   * 'guided' mode the advanced Interactions field is not offered
   * (progressive disclosure); stored interactions on blocks are
   * never touched by the mode — the adapter round-trips them from
   * props whether or not the field is offered. Default 'advanced'
   * preserves every existing caller's behavior.
   */
  guidanceMode?: GuidanceMode
}) {
  const { id, siteId, themeId, slot = 'main' } = layout
  const blockIds = layoutBlockIds(layout)
  const blockIdKey = blockIds.join(',')
  const config = useMemo(() => {
    const theme = resolveTheme(themeId)
    const document: PresentationDocument = {
      version: 1,
      siteId,
      theme: { id: theme.id, version: theme.version },
      template: { id: 'layout', version: '1.0.0' },
      surface: 'layout',
      slots: { [slot]: [] },
    }
    const palette = paletteFor(document)
    const allowed = new Set(palette.flatMap((category) => category.components))
    return {
      root: { fields: {} },
      categories: Object.fromEntries(
        palette.map((category) => [
          category.id,
          {
            title: category.label,
            components: category.components,
            defaultExpanded: category.id === 'introduction',
          },
        ]),
      ),
      components: Object.fromEntries(
        Object.values(theme.componentRegistry)
          .filter((definition) => allowed.has(definition.id))
          .map((definition) => [
            definition.id,
            {
              label: definition.label,
              fields: {
                ...Object.fromEntries(
                  Object.entries(definition.fields).map(([name, field]) => [
                    name,
                    puckField(
                      field,
                      id,
                      (definition.id === 'publisher.icon' && name === 'icon') ||
                        (definition.id === 'publisher.feature-grid' &&
                          /^feature[1-6]Icon$/.test(name)),
                    ),
                  ]),
                ),
                // The revision-R1 style overrides surface as one custom
                // field (the shared StyleInspector), only when the
                // component declares a styleable property (PX-02).
                ...(styleableProperties(definition).length > 0
                  ? {
                      __style: {
                        type: 'custom',
                        label: 'Styles',
                        render: ({
                          value,
                          onChange,
                        }: {
                          value?: BlockStyleOverrides
                          onChange: (value: BlockStyleOverrides | undefined) => void
                        }) => (
                          <SelectedBlockStyleInspector
                            definition={definition}
                            overridesApply={styleApplies(responsivePolicy ?? 'core-responsive-v2')}
                            value={value}
                            onChange={onChange}
                          />
                        ),
                      } as Field,
                    }
                  : {}),
                // The revision-R1 interaction declarations surface as
                // one custom field (the InteractionsInspector) on
                // every component — the vocabulary is not
                // component-dependent (PX-06). Targets are the other
                // blocks in the layout being edited. SITE-02 PX-14:
                // in guided mode the field is not offered
                // (progressive disclosure for beginners); a block's
                // stored interactions ride through its props either
                // way, so the mode can never delete them.
                ...(editorFieldPlan(guidanceMode).interactions
                  ? {
                      __interactions: {
                        type: 'custom',
                        label: 'Interactions',
                        render: ({
                          value,
                          onChange,
                        }: {
                          value?: readonly BlockInteraction[]
                          onChange: (value: readonly BlockInteraction[] | undefined) => void
                        }) => (
                          <InteractionsInspector
                            value={value}
                            onChange={onChange}
                            targets={blockIds}
                          />
                        ),
                      } as unknown as Field,
                    }
                  : {}),
              },
              defaultProps: {
                title: definition.label,
                alignment: 'left',
                spacing: 'normal',
                ...(definition.fields.variant ? { variant: 'default' } : {}),
                ...Object.fromEntries(slotFieldNames(definition).map((name) => [name, []])),
              },
              // The canvas applies overrides under the site package's
              // derived policy, threaded from BuilderShell (PX-06,
              // closing the PX-02 filed-forward item), so what the
              // editor shows is what the public path publishes for
              // this site. Default v2 until the shell provides one.
              render: (props: Record<string, unknown>) => (
                <BlockStyleScope
                  block={{
                    id: String(props.id ?? definition.id),
                    component: definition.id,
                    componentVersion: definition.version,
                    props,
                    style: props.__style as BlockStyleOverrides | undefined,
                  }}
                  policy={responsivePolicy ?? 'core-responsive-v2'}
                >
                  {definition.render(props)}
                </BlockStyleScope>
              ),
            },
          ]),
      ),
    } as unknown as Config
    // blockIdKey: the InteractionsInspector's target list is derived
    // from the layout's block ids, so the config rebuilds when the
    // set of blocks changes. guidanceMode (PX-14) rebuilds it when
    // the offered field set changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, siteId, themeId, slot, responsivePolicy, blockIdKey, guidanceMode])

  return (
    <Puck
      key={`${layout.id}:${layout.themeId}:${layout.slot ?? 'main'}`}
      config={config}
      data={toEditorData(layout)}
      viewports={[
        { width: 375, label: 'Mobile', icon: 'Smartphone' },
        { width: 768, label: 'Tablet', icon: 'Tablet' },
        { width: 1280, label: 'Desktop', icon: 'Monitor' },
      ]}
      overrides={{ headerActions: KeyboardBlockControls }}
      permissions={{ drag: true, duplicate: true, delete: true, edit: true, insert: true }}
      onChange={(data) => onChange(fromEditorData(layout, data))}
      onPublish={(data) => onPublish(fromEditorData(layout, data))}
      headerTitle="Renegade visual editor"
      headerPath={`${layout.surface ?? 'page'} / ${layout.slot ?? 'main'}`}
    />
  )
}
