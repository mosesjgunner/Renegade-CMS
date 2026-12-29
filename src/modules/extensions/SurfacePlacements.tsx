'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * EXTENSION-PRO A07 — surface placements.
 *
 * Places validated extension contributions into the host's native
 * slots (menu, dashboard, settings, account, public theme, Puck) and
 * edits their stored instance props through the typed inspector the
 * server derives from each contribution's view. Everything shown comes
 * from POST /api/admin/integrations `surfaces.*`; placement mutations
 * are operator-only on the server — this component only explains.
 * Previews render through the same frozen view model as the public
 * page, so what is previewed here is what ships.
 */

type SlotInfo = {
  id: string
  label: string
  surface: 'admin' | 'account' | 'public'
  themeSlots: string[]
}

type ContributionInfo = {
  id: string
  plugin: string
  surface: string
  label: string
  propsVersion: number
  enabled: boolean
}

type Placement = {
  id: string
  slot: string
  themeSlot: string | null
  contributionId: string
  plugin: string
  siteId: string | null
  props: Record<string, unknown>
  propsVersion: number
  status: 'draft' | 'published'
  position: number
}

type InspectorField = {
  name: string
  label: string
  type: 'text' | 'number' | 'boolean' | 'select'
  options?: string[]
  required: boolean
}

type RenderedSlotItem = {
  placementId: string
  contributionId: string
  state: string
  code?: string
  html?: string
}

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch('/api/admin/integrations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    const reason = typeof data.reason === 'string' ? ` ${data.reason}` : ''
    const recovery = typeof data.recovery === 'string' ? ` ${data.recovery}` : ''
    throw new Error(`${String(data.error ?? 'Request failed.')}${reason}${recovery}`)
  }
  return data
}

export default function SurfacePlacements() {
  const [slots, setSlots] = useState<SlotInfo[]>([])
  const [contributions, setContributions] = useState<ContributionInfo[]>([])
  const [placements, setPlacements] = useState<Placement[]>([])
  const [canOperate, setCanOperate] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [slot, setSlot] = useState('dashboard')
  const [themeSlot, setThemeSlot] = useState('')
  const [contributionId, setContributionId] = useState('')
  const [fields, setFields] = useState<InspectorField[]>([])
  const [draftProps, setDraftProps] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<RenderedSlotItem[]>([])
  const [previewSlot, setPreviewSlot] = useState('dashboard')

  const refresh = useCallback(async () => {
    try {
      const data = await post({ action: 'surfaces.list' })
      setSlots((data.slots as SlotInfo[]) ?? [])
      setContributions((data.contributions as ContributionInfo[]) ?? [])
      setPlacements((data.placements as Placement[]) ?? [])
      setCanOperate(data.canOperate === true)
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Failed to load surfaces.')
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!contributionId) {
      setFields([])
      return
    }
    void post({ action: 'surfaces.inspect', contributionId })
      .then((data) => {
        setFields((data.fields as InspectorField[]) ?? [])
        setDraftProps({})
      })
      .catch(() => setFields([]))
  }, [contributionId])

  const typedProps = (): Record<string, unknown> => {
    const props: Record<string, unknown> = {}
    for (const field of fields) {
      const raw = draftProps[field.name]
      if (raw === undefined || raw === '') continue
      props[field.name] =
        field.type === 'number' ? Number(raw) : field.type === 'boolean' ? raw === 'true' : raw
    }
    return props
  }

  const place = async () => {
    try {
      await post({
        action: 'surfaces.place',
        slot,
        themeSlot: slot === 'public-theme' && themeSlot ? themeSlot : undefined,
        contributionId,
        props: typedProps(),
        status: 'draft',
      })
      await refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Placement failed.')
    }
  }

  const act = async (body: Record<string, unknown>) => {
    try {
      await post(body)
      await refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Action failed.')
    }
  }

  const renderPreview = async () => {
    try {
      const data = await post({ action: 'surfaces.render', slot: previewSlot, mode: 'preview' })
      setPreview((data.entries as RenderedSlotItem[]) ?? [])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Preview failed.')
    }
  }

  const slotInfo = slots.find((entry) => entry.id === slot)

  return (
    <div className="space-y-8">
      {error ? (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      ) : null}
      {!canOperate ? (
        <p className="text-sm text-stone-600 dark:text-stone-400">
          You are signed in as site staff. Placements are deployment-scoped, so placing, editing and
          removing them is operator-only on the server; you can browse and preview here.
        </p>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Place a contribution</h2>
        <div className="flex flex-wrap gap-3">
          <label className="text-sm">
            Slot{' '}
            <select value={slot} onChange={(event) => setSlot(event.target.value)}>
              {slots.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
          {slot === 'public-theme' ? (
            <label className="text-sm">
              Theme slot{' '}
              <select value={themeSlot} onChange={(event) => setThemeSlot(event.target.value)}>
                <option value="">Any</option>
                {(slotInfo?.themeSlots ?? []).map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="text-sm">
            Contribution{' '}
            <select
              value={contributionId}
              onChange={(event) => setContributionId(event.target.value)}
            >
              <option value="">Choose…</option>
              {contributions
                .filter((entry) => !slotInfo || entry.surface === slotInfo.surface)
                .map((entry) => (
                  <option key={entry.id} value={entry.id} disabled={!entry.enabled}>
                    {entry.label} ({entry.id}){entry.enabled ? '' : ' — plugin not enabled'}
                  </option>
                ))}
            </select>
          </label>
        </div>
        {fields.length > 0 ? (
          <div className="flex flex-wrap gap-3">
            {fields.map((field) => (
              <label key={field.name} className="text-sm">
                {field.label}
                {field.required ? ' *' : ''}{' '}
                {field.type === 'select' ? (
                  <select
                    value={draftProps[field.name] ?? ''}
                    onChange={(event) =>
                      setDraftProps({ ...draftProps, [field.name]: event.target.value })
                    }
                  >
                    <option value="">—</option>
                    {(field.options ?? []).map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                ) : field.type === 'boolean' ? (
                  <select
                    value={draftProps[field.name] ?? ''}
                    onChange={(event) =>
                      setDraftProps({ ...draftProps, [field.name]: event.target.value })
                    }
                  >
                    <option value="">—</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                ) : (
                  <input
                    type={field.type === 'number' ? 'number' : 'text'}
                    value={draftProps[field.name] ?? ''}
                    onChange={(event) =>
                      setDraftProps({ ...draftProps, [field.name]: event.target.value })
                    }
                  />
                )}
              </label>
            ))}
          </div>
        ) : null}
        <button
          type="button"
          disabled={!canOperate || !contributionId}
          onClick={() => void place()}
          className="rounded border px-3 py-1 text-sm disabled:opacity-50"
        >
          Place as draft
        </button>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Placements</h2>
        {placements.length === 0 ? (
          <p className="text-sm text-stone-600 dark:text-stone-400">No placements yet.</p>
        ) : (
          <ul className="space-y-2">
            {placements.map((placement) => (
              <li key={placement.id} className="rounded border p-3 text-sm">
                <strong>{placement.contributionId}</strong> in {placement.slot}
                {placement.themeSlot ? ` (${placement.themeSlot})` : ''}
                {placement.siteId ? ` · site ${placement.siteId}` : ' · all sites'} ·{' '}
                {placement.status} · props v{placement.propsVersion}
                <pre className="mt-1 overflow-x-auto text-xs">
                  {JSON.stringify(placement.props)}
                </pre>
                {canOperate ? (
                  <span className="mt-2 flex gap-2">
                    <button
                      type="button"
                      className="rounded border px-2 py-0.5"
                      onClick={() =>
                        void act({
                          action: 'surfaces.update',
                          id: placement.id,
                          status: placement.status === 'published' ? 'draft' : 'published',
                        })
                      }
                    >
                      {placement.status === 'published' ? 'Unpublish' : 'Publish'}
                    </button>
                    <button
                      type="button"
                      className="rounded border px-2 py-0.5"
                      onClick={() => void act({ action: 'surfaces.remove', id: placement.id })}
                    >
                      Remove placement
                    </button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Preview a slot</h2>
        <div className="flex gap-3">
          <select
            aria-label="Preview slot"
            value={previewSlot}
            onChange={(event) => setPreviewSlot(event.target.value)}
          >
            {slots.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="rounded border px-3 py-1 text-sm"
            onClick={() => void renderPreview()}
          >
            Preview (drafts included)
          </button>
        </div>
        {preview.map((item) => (
          <div key={item.placementId} className="rounded border p-3">
            <p className="text-xs text-stone-500">
              {item.contributionId} — {item.state}
              {item.code ? ` (${item.code})` : ''}
            </p>
            {item.html ? (
              <div dangerouslySetInnerHTML={{ __html: item.html }} />
            ) : (
              <p className="text-sm">Nothing renders for this placement.</p>
            )}
          </div>
        ))}
      </section>
    </div>
  )
}
