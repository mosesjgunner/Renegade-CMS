'use client'

import { useEffect, useState } from 'react'
import { MediaPicker, type PickableMedia } from '../media/MediaPicker'
import { MediaUploader } from '../media/MediaUploader'
import { ConfirmDestructive } from './forms'
import { MediaGovernancePanel } from './MediaGovernancePanel'
import { ImageEditorModal, type ImageEditorAsset } from '../media/image-editor'

type VariantData = {
  id: string
  recipeKey: string
  label: string
  format: string
  width: number | null
  height: number | null
  sizeBytes: number
  bytesSaved: number
  percentSaved: number
  processingState: string
  errorMessage: string | null
  url: string
}

type VariantsInspection = {
  original: {
    id: string
    title: string
    originalFilename: string | null
    mimeType: string
    sizeBytes: number
    width: number | null
    height: number | null
    aspectRatio: number | null
    dominantColor: string | null
    focalPoint: { x: number; y: number }
    cropSettings: { x: number; y: number; width: number; height: number } | null
    url: string
    canDownload: boolean
  }
  variants: VariantData[]
  summary: {
    totalVariants: number
    readyVariants: number
    totalVariantBytes: number
    totalSavingsBytes: number
    averagePercentSaved: number
  }
}

export function MediaLibraryClient({
  siteId,
  siteName,
  maxUploadBytes,
}: {
  siteId: string
  siteName?: string
  maxUploadBytes?: number
}) {
  const [selected, setSelected] = useState<PickableMedia>()
  const [editingAsset, setEditingAsset] = useState<ImageEditorAsset | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [message, setMessage] = useState('')
  const [inspection, setInspection] = useState<VariantsInspection | null>(null)
  const [detailError, setDetailError] = useState('')
  const [focalPoint, setFocalPoint] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.5 })
  const [isRegenerating, setIsRegenerating] = useState(false)
  const [replacementImpact, setReplacementImpact] = useState<
    Array<{
      id: string
      targetType: string
      targetId: string
      field: string
      slot: string
      lifecycle: string
    }>
  >([])

  const refresh = () => setRefreshKey((value) => value + 1)

  const selectedId = selected?.id

  // Load variant inspection and detail whenever selected media changes
  useEffect(() => {
    if (!selectedId) return

    let active = true
    // GUI-06A: detail/variant failures used to vanish into silent
    // catches, leaving a stale inspector that looked authoritative.
    // Failures are now surfaced with a retry; the last good detail is
    // kept and labeled as such instead of being silently stale.
    setDetailError('')
    fetch(`/api/media/${selectedId}?siteId=${encodeURIComponent(siteId)}`)
      .then((res) => {
        if (!res.ok) throw new Error(`detail ${res.status}`)
        return res.json()
      })
      .then((data: { asset?: PickableMedia; media?: PickableMedia } | null) => {
        const detail = data?.asset ?? data?.media
        if (active && detail) {
          setSelected((prev) => (prev && prev.id === detail.id ? detail : prev))
        }
      })
      .catch(() => {
        if (active)
          setDetailError('Asset details could not be refreshed. What you see may be out of date.')
      })

    fetch(`/api/media/${selectedId}/variants?siteId=${encodeURIComponent(siteId)}`)
      .then((res) => {
        if (!res.ok) throw new Error(`variants ${res.status}`)
        return res.json()
      })
      .then((data: VariantsInspection | null) => {
        if (active && data) {
          setInspection(data)
          if (data.original.focalPoint) {
            setFocalPoint(data.original.focalPoint)
          }
        }
      })
      .catch(() => {
        if (active)
          setDetailError(
            (prev) =>
              prev || 'Variant details could not be loaded. Processing state may be out of date.',
          )
      })

    return () => {
      active = false
    }
  }, [selectedId, siteId, refreshKey])

  const update = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selected) return
    const form = new FormData(event.currentTarget)
    const response = await fetch(`/api/media/${selected.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        siteId,
        title: form.get('title'),
        altText: form.get('altText'),
        caption: form.get('caption'),
        creatorCredit: form.get('creatorCredit'),
        source: form.get('source'),
        licenseType: form.get('licenseType'),
        licenseUrl: form.get('licenseUrl'),
      }),
    })
    const body = await response.json()
    setMessage(response.ok ? 'Metadata saved.' : body.error || 'Metadata update failed.')
    if (response.ok) {
      setSelected((prev) => (prev ? { ...prev, ...body.media } : body.media))
      refresh()
    }
  }

  const attach = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selected) return
    const form = new FormData(event.currentTarget)
    const contentId = String(form.get('contentId') ?? '').trim()
    const purpose = String(form.get('purpose') ?? 'hero')
    const response = await fetch('/api/media/attach', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        siteId,
        mediaId: selected.id,
        contentId,
        purpose,
      }),
    })
    const body = await response.json()
    setMessage(
      response.ok ? `Attached to content ${contentId}.` : body.error || 'Attachment failed.',
    )
    if (response.ok) {
      refresh()
    }
  }

  // Confirmation for both actions is the ConfirmDestructive dialog at
  // the call sites; failures throw so the dialog surfaces them (with the
  // wording the status line used before) instead of reporting success.
  const tombstone = async () => {
    if (!selected) return
    const response = await fetch(
      `/api/media/${selected.id}?siteId=${encodeURIComponent(siteId)}&mode=tombstone&tombstoneLabel=${encodeURIComponent('[Withdrawn by editor]')}`,
      { method: 'DELETE' },
    )
    const body = await response.json()
    if (!response.ok) {
      throw new Error(body.error || 'Tombstone failed.')
    }
    setMessage('Media tombstoned and withdrawn from public delivery.')
    setSelected((prev) => (prev ? { ...prev, ...body.media } : body.media))
    refresh()
  }

  const remove = async () => {
    if (!selected) return
    const response = await fetch(`/api/media/${selected.id}?siteId=${encodeURIComponent(siteId)}`, {
      method: 'DELETE',
    })
    const body = response.status === 204 ? {} : await response.json()
    if (!response.ok) {
      throw new Error(body.error || 'Deletion failed.')
    }
    setMessage('Media deleted.')
    setSelected(undefined)
    setInspection(null)
    refresh()
  }

  const previewReplacement = async () => {
    if (!selected) return
    const response = await fetch(`/api/media/${selected.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ siteId }),
    })
    const body = await response.json()
    if (!response.ok) return setMessage(body.error || 'Replacement preview failed.')
    setReplacementImpact(body.impact.usages)
    setMessage(`${body.impact.affected} usages will be affected by a global replacement.`)
  }

  const replace = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selected) return
    const form = new FormData(event.currentTarget)
    const response = await fetch(`/api/media/${selected.id}`, { method: 'PUT', body: form })
    const body = await response.json()
    setMessage(
      response.ok
        ? 'Replacement created with immutable audit evidence.'
        : body.error || 'Replacement failed.',
    )
    if (response.ok) {
      setReplacementImpact([])
      refresh()
    }
  }

  const regenerate = async () => {
    if (!selected) return
    setIsRegenerating(true)
    setMessage('Regenerating variants...')
    try {
      const response = await fetch(`/api/media/${selected.id}/variants`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          siteId,
          focalPoint,
          force: true,
        }),
      })
      const body = await response.json()
      if (response.ok) {
        setMessage(`Regeneration queued (${body.job?.id || 'worker job'}).`)
        refresh()
      } else {
        setMessage(body.error || 'Regeneration failed.')
      }
    } catch {
      setMessage('Failed to trigger variant regeneration.')
    } finally {
      setIsRegenerating(false)
    }
  }

  const saveFocalPoint = async () => {
    if (!selected) return
    try {
      const response = await fetch(`/api/media/${selected.id}/variants`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          siteId,
          focalPoint,
        }),
      })
      if (response.ok) {
        setMessage('Focal point updated.')
        refresh()
      } else {
        const body = await response.json().catch(() => ({}))
        setMessage(body.error || 'Failed to update focal point.')
      }
    } catch {
      setMessage('Failed to update focal point.')
    }
  }

  const handleFocalPointClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = Math.max(
      0,
      Math.min(1, Number(((event.clientX - rect.left) / rect.width).toFixed(2))),
    )
    const y = Math.max(
      0,
      Math.min(1, Number(((event.clientY - rect.top) / rect.height).toFixed(2))),
    )
    setFocalPoint({ x, y })
  }

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }

  return (
    <div id="media-library-client-root" style={{ marginTop: '1.5rem' }}>
      <h2 style={{ fontSize: '1.5rem', fontWeight: 700, marginBottom: '0.25rem' }}>
        Media Library
      </h2>
      <p style={{ color: '#4b5563', marginBottom: '1rem' }}>
        Upload, organize, and select canonical media assets. Storage locations are never displayed.
      </p>
      <MediaUploader
        siteId={siteId}
        maxUploadBytes={maxUploadBytes}
        siteName={siteName}
        onComplete={() => {
          setMessage('Upload complete.')
          refresh()
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('renegade:media-uploaded'))
          }
        }}
      />
      <MediaPicker
        siteId={siteId}
        selectedId={selected?.id}
        refreshKey={refreshKey}
        onSelect={setSelected}
      />
      <MediaGovernancePanel
        key={selected?.id ?? 'governance'}
        siteId={siteId}
        selectedId={selected?.id}
      />
      {selected && (
        <section aria-label="Selected media management" key={selected.id}>
          <h2>{selected.title}</h2>
          <p>{selected.url}</p>
          <dl data-testid="selected-media-summary" style={{ fontSize: '0.9rem' }}>
            <div>
              <dt style={{ display: 'inline', fontWeight: 600 }}>Filename: </dt>
              <dd style={{ display: 'inline', margin: 0 }}>{selected.originalFilename || '—'}</dd>
            </div>
            <div>
              <dt style={{ display: 'inline', fontWeight: 600 }}>Kind / MIME: </dt>
              <dd style={{ display: 'inline', margin: 0 }}>
                {selected.kind || 'document'} ({selected.mimeType || 'unknown'})
              </dd>
            </div>
            <div>
              <dt style={{ display: 'inline', fontWeight: 600 }}>Retention: </dt>
              <dd style={{ display: 'inline', margin: 0 }}>
                {selected.retentionMode || 'permanent'}
                {selected.tombstoneLabel ? ` — ${selected.tombstoneLabel}` : ''}
              </dd>
            </div>
            {selected.replaceGloballyWith && (
              <div>
                <dt style={{ display: 'inline', fontWeight: 600 }}>Replaced globally with: </dt>
                <dd style={{ display: 'inline', margin: 0 }}>{selected.replaceGloballyWith}</dd>
              </div>
            )}
            <div>
              <dt style={{ display: 'inline', fontWeight: 600 }}>Content references: </dt>
              <dd style={{ display: 'inline', margin: 0 }}>
                {selected.usageCount ?? selected.usages?.length ?? 0} active reference(s)
              </dd>
            </div>
            <div>
              <dt style={{ display: 'inline', fontWeight: 600 }}>Version history: </dt>
              <dd style={{ display: 'inline', margin: 0 }}>
                {selected.versionCount ?? selected.versions?.length ?? 0} replacement version(s)
              </dd>
            </div>
          </dl>

          {selected.usages && selected.usages.length > 0 && (
            <ul aria-label="Active content references" data-testid="selected-media-usages">
              {selected.usages.map((u) => (
                <li key={u.id}>
                  {u.targetType}:{u.targetId} ({u.field} / {u.purpose} / {u.lifecycle})
                </li>
              ))}
            </ul>
          )}

          {selected.versions && selected.versions.length > 0 && (
            <ul aria-label="Asset version history" data-testid="selected-media-versions">
              {selected.versions.map((v) => (
                <li key={v.id}>
                  {v.versionLabel} — mode: {v.mode} ({v.replacesAssetId} → {v.assetId})
                  {v.reason ? ` — ${v.reason}` : ''}
                </li>
              ))}
            </ul>
          )}

          {/* Metadata form */}
          <form onSubmit={update}>
            <label>
              Title <input name="title" defaultValue={selected.title} required />
            </label>
            <label>
              Alt text <input name="altText" defaultValue={selected.altText} />
            </label>
            <label>
              Caption <textarea name="caption" defaultValue={selected.caption} />
            </label>
            <label>
              Creator / credit <input name="creatorCredit" />
            </label>
            <label>
              Source <input name="source" />
            </label>
            <details>
              <summary>Rights and governance</summary>
              <label>
                License type{' '}
                <select name="licenseType">
                  <option value="">Not specified</option>
                  <option value="owned">Owned</option>
                  <option value="licensed">Licensed</option>
                  <option value="creative-commons">Creative Commons</option>
                  <option value="public-domain">Public domain</option>
                </select>
              </label>
              <label>
                License URL <input name="licenseUrl" type="url" />
              </label>
            </details>
            <button type="submit">Save metadata</button>
          </form>

          <details style={{ marginTop: '1rem' }}>
            <summary>Replace this asset</summary>
            <p>
              Preview shows every known use before you choose a new asset only, selected rewiring,
              or an explicit global replacement. Cross-site targets and loops are refused.
            </p>
            <button type="button" onClick={previewReplacement}>
              Preview impact
            </button>
            {replacementImpact.length > 0 && (
              <ul aria-label="Replacement impact">
                {replacementImpact.map((usage) => (
                  <li key={usage.id}>
                    {usage.targetType} {usage.targetId} — {usage.field || usage.slot} (
                    {usage.lifecycle})
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={replace}>
              <input type="hidden" name="siteId" value={siteId} />
              <label>
                Replacement file <input name="file" type="file" required />
              </label>
              <label>
                Replacement name{' '}
                <input name="title" required defaultValue={`${selected.title} replacement`} />
              </label>
              <label>
                Replacement alt <input name="altText" defaultValue={selected.altText} />
              </label>
              <label>
                Choice{' '}
                <select name="mode">
                  <option value="new-asset">New asset only</option>
                  <option value="selected-usages">Selected usages</option>
                  <option value="all-usages">All usages</option>
                </select>
              </label>
              <label>
                Selected usage IDs (comma separated) <input name="usageIds" />
              </label>
              <label>
                Reason <input name="reason" />
              </label>
              <button type="submit">Create replacement</button>
            </form>
          </details>

          {/* MED-03: Variant Inspection and Controls */}
          {inspection && (
            <div
              style={{
                marginTop: '1.5rem',
                padding: '1rem',
                border: '1px solid #ccc',
                borderRadius: '8px',
              }}
            >
              <h3 style={{ marginTop: 0 }}>Generated Variants & Optimization</h3>
              <p>
                Variants are copies made from your original for different sizes and formats.
                Generating them does not replace the original.
              </p>

              <div
                style={{
                  display: 'flex',
                  gap: '1.5rem',
                  flexWrap: 'wrap',
                  marginBottom: '1rem',
                }}
              >
                {/* Visual focal point picker */}
                <div>
                  <p style={{ fontWeight: 600, marginBottom: '0.25rem' }}>
                    Focal Point & Crop Preview
                  </p>
                  <div
                    aria-label="Focal point preview"
                    onClick={handleFocalPointClick}
                    style={{
                      position: 'relative',
                      width: '240px',
                      height: '160px',
                      backgroundColor: '#1a1a1a',
                      borderRadius: '4px',
                      overflow: 'hidden',
                      cursor: 'crosshair',
                      border: '1px solid #555',
                    }}
                    title="Click to place focal point"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={inspection.original.url}
                      alt={selected.title}
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                        opacity: 0.85,
                      }}
                    />
                    {/* Target crosshair pin */}
                    <div
                      style={{
                        position: 'absolute',
                        left: `${focalPoint.x * 100}%`,
                        top: `${focalPoint.y * 100}%`,
                        transform: 'translate(-50%, -50%)',
                        width: '18px',
                        height: '18px',
                        borderRadius: '50%',
                        border: '2px solid #ffffff',
                        backgroundColor: '#ff3366',
                        boxShadow: '0 0 4px rgba(0,0,0,0.8)',
                        pointerEvents: 'none',
                      }}
                    />
                  </div>
                  <p style={{ fontSize: '0.8rem', color: '#666', marginTop: '0.25rem' }}>
                    Focal point: X: {focalPoint.x}, Y: {focalPoint.y}
                  </p>
                  <button
                    type="button"
                    onClick={saveFocalPoint}
                    style={{
                      marginTop: '0.25rem',
                      padding: '0.35rem 0.75rem',
                      fontSize: '0.85rem',
                      cursor: 'pointer',
                    }}
                  >
                    Save Focal Point
                  </button>
                </div>

                {/* Original metadata & savings summary */}
                <div style={{ flex: 1, minWidth: '220px' }}>
                  <p style={{ fontWeight: 600, marginBottom: '0.25rem' }}>
                    Original Specifications
                  </p>
                  <ul style={{ fontSize: '0.9rem', listStyle: 'none', padding: 0, margin: 0 }}>
                    <li>
                      <strong>Dimensions:</strong> {inspection.original.width || '—'} ×{' '}
                      {inspection.original.height || '—'} px
                    </li>
                    <li>
                      <strong>Size:</strong> {formatBytes(inspection.original.sizeBytes)}
                    </li>
                    <li>
                      <strong>Format:</strong> {inspection.original.mimeType}
                    </li>
                    {inspection.original.dominantColor && (
                      <li style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <strong>Dominant Color:</strong>
                        <span
                          style={{
                            display: 'inline-block',
                            width: '14px',
                            height: '14px',
                            borderRadius: '3px',
                            backgroundColor: inspection.original.dominantColor,
                            border: '1px solid #777',
                          }}
                        />
                        {inspection.original.dominantColor}
                      </li>
                    )}
                  </ul>

                  <div
                    style={{
                      marginTop: '0.75rem',
                      padding: '0.5rem',
                      backgroundColor: '#f5f5f5',
                      borderRadius: '4px',
                      fontSize: '0.85rem',
                    }}
                  >
                    <strong>File Savings:</strong>{' '}
                    {inspection.summary.totalSavingsBytes > 0
                      ? `Saved ${inspection.summary.averagePercentSaved}% (${formatBytes(inspection.summary.totalSavingsBytes)} reduction)`
                      : 'Variants processing'}
                  </div>

                  <div style={{ marginTop: '0.75rem', display: 'flex', gap: '0.5rem' }}>
                    <button
                      type="button"
                      onClick={regenerate}
                      disabled={isRegenerating}
                      style={{ padding: '0.4rem 0.8rem', cursor: 'pointer' }}
                    >
                      {isRegenerating ? 'Regenerating...' : 'Regenerate Variants'}
                    </button>
                    {inspection.original.canDownload && (
                      <a
                        href={`${inspection.original.url}?download=true`}
                        download
                        style={{
                          display: 'inline-block',
                          padding: '0.4rem 0.8rem',
                          backgroundColor: '#e0e0e0',
                          color: '#222',
                          textDecoration: 'none',
                          borderRadius: '4px',
                          fontSize: '0.85rem',
                        }}
                      >
                        Download original
                      </a>
                    )}
                    {(inspection.original.mimeType?.startsWith('image/') ||
                      selected.mimeType?.startsWith('image/')) && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditingAsset({
                            id: selected.id,
                            title: selected.title,
                            altText: selected.altText,
                            caption: selected.caption,
                            mimeType: selected.mimeType || inspection.original.mimeType,
                            url: selected.url || inspection.original.url || `/media/${selected.id}`,
                            siteId,
                            width: inspection.original.width,
                            height: inspection.original.height,
                          })
                        }
                        style={{
                          padding: '0.4rem 0.8rem',
                          backgroundColor: '#2563eb',
                          color: '#fff',
                          border: '1px solid #1d4ed8',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          fontSize: '0.85rem',
                          fontWeight: 600,
                        }}
                      >
                        Edit in Image Editor
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Variants table */}
              <p style={{ fontWeight: 600, margin: '0.5rem 0 0.25rem 0' }}>Approved Variants</p>
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  fontSize: '0.85rem',
                  textAlign: 'left',
                }}
              >
                <thead>
                  <tr style={{ borderBottom: '1px solid #ccc' }}>
                    <th style={{ padding: '0.4rem' }}>Variant</th>
                    <th style={{ padding: '0.4rem' }}>Format</th>
                    <th style={{ padding: '0.4rem' }}>Dimensions</th>
                    <th style={{ padding: '0.4rem' }}>Size</th>
                    <th style={{ padding: '0.4rem' }}>Savings</th>
                    <th style={{ padding: '0.4rem' }}>Status</th>
                    <th style={{ padding: '0.4rem' }}>Preview</th>
                  </tr>
                </thead>
                <tbody>
                  {inspection.variants.map((variant) => (
                    <tr key={variant.id} style={{ borderBottom: '1px solid #eee' }}>
                      <td style={{ padding: '0.4rem' }}>{variant.label}</td>
                      <td style={{ padding: '0.4rem', textTransform: 'uppercase' }}>
                        {variant.format}
                      </td>
                      <td style={{ padding: '0.4rem' }}>
                        {variant.width && variant.height
                          ? `${variant.width} × ${variant.height}`
                          : '—'}
                      </td>
                      <td style={{ padding: '0.4rem' }}>{formatBytes(variant.sizeBytes)}</td>
                      <td style={{ padding: '0.4rem', color: '#16a34a' }}>
                        {variant.percentSaved > 0 ? `-${variant.percentSaved}%` : '—'}
                      </td>
                      <td style={{ padding: '0.4rem' }}>
                        <span
                          style={{
                            padding: '0.15rem 0.4rem',
                            borderRadius: '3px',
                            fontSize: '0.75rem',
                            backgroundColor:
                              variant.processingState === 'ready'
                                ? '#dcfce7'
                                : variant.processingState === 'failed'
                                  ? '#fee2e2'
                                  : '#fef3c7',
                            color:
                              variant.processingState === 'ready'
                                ? '#166534'
                                : variant.processingState === 'failed'
                                  ? '#991b1b'
                                  : '#92400e',
                          }}
                        >
                          {variant.processingState}
                        </span>
                      </td>
                      <td style={{ padding: '0.4rem' }}>
                        {variant.processingState === 'ready' ? (
                          <a href={variant.url} target="_blank" rel="noopener noreferrer">
                            View {variant.label || variant.format}
                          </a>
                        ) : (
                          'Not available yet'
                        )}
                      </td>
                    </tr>
                  ))}
                  {inspection.variants.length === 0 && (
                    <tr>
                      <td colSpan={7} style={{ padding: '0.5rem', color: '#777' }}>
                        No variants generated yet. Click &quot;Regenerate variants&quot; to process.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          <details style={{ marginTop: '1rem' }}>
            <summary>Attach to article or content</summary>
            <form onSubmit={attach} data-testid="attach-media-form">
              <label>
                Content ID <input name="contentId" required placeholder="Content ID" />
              </label>
              <label>
                Attachment purpose{' '}
                <select name="purpose" defaultValue="hero">
                  <option value="hero">Hero media</option>
                  <option value="inline">Inline / attachment</option>
                </select>
              </label>
              <button type="submit">Attach media</button>
            </form>
          </details>

          <div style={{ marginTop: '1rem', display: 'flex', gap: '0.5rem' }}>
            <ConfirmDestructive
              key={`tombstone:${selected.id}:${selected.tombstoneLabel ?? ''}`}
              triggerLabel="Tombstone / withdraw media"
              scope={`Withdrawal of ${selected.title} from public delivery`}
              consequence="Existing links may stop displaying this file."
              confirmLabel="Withdraw this media"
              onConfirm={tombstone}
            />
            <ConfirmDestructive
              key={`delete:${selected.id}`}
              triggerLabel="Delete orphaned media"
              scope={`Permanent deletion of ${selected.title}`}
              consequence="This cannot be undone. Referenced media is protected."
              confirmLabel="Delete permanently"
              onConfirm={remove}
            />
          </div>
        </section>
      )}
      {message && <p role="status">{message}</p>}
      {detailError && (
        <p role="alert">
          {detailError}{' '}
          <button type="button" onClick={refresh}>
            Retry
          </button>
        </p>
      )}
      <ImageEditorModal
        asset={editingAsset}
        isOpen={Boolean(editingAsset)}
        onClose={() => setEditingAsset(null)}
        onSaved={() => {
          refresh()
          setMessage('Image edited and saved successfully.')
        }}
      />
    </div>
  )
}
