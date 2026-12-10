'use client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { graphicTemplatePresets, type GraphicTemplate } from '@/modules/graphics/contracts'
import type { GraphicLayer } from '@/modules/media/contracts'
import { MediaPicker } from '@/modules/media/MediaPicker'

const templates = Object.keys(graphicTemplatePresets) as GraphicTemplate[]

type GraphicOutput = {
  id: string
  width: number | null
  height: number | null
  checksum: string | null
  mimeType: string | null
  sizeBytes: number | null
  downloadUrl: string
}
type GraphicReadback = {
  document: {
    id: string
    title: string
    template: string | null
    siteId: string
    sourceMediaId: string
    sourceRevision: string
    layers: GraphicLayer[]
  }
  derivative: { id: string; status: string; assetId: string | null } | null
  output: GraphicOutput | null
  editSession: { id: string; status: string } | null
}

const textEditValue = (layers: GraphicLayer[]): string => {
  for (const layer of layers)
    for (const edit of layer.recipe.edits) if (edit.type === 'text') return edit.value
  return ''
}

const withTextEditValue = (layers: GraphicLayer[], value: string): GraphicLayer[] =>
  layers.map((layer) => ({
    ...layer,
    recipe: {
      ...layer.recipe,
      edits: layer.recipe.edits.map((edit) => (edit.type === 'text' ? { ...edit, value } : edit)),
    },
  }))

export default function GraphicsStudioPage() {
  const [siteId, setSiteId] = useState('')
  const [sourceMediaId, setSourceMediaId] = useState('')
  const [title, setTitle] = useState('Untitled graphic')
  const [template, setTemplate] = useState<GraphicTemplate>('article-social')
  const [text, setText] = useState('Independent publishing, on your terms.')
  const [readback, setReadback] = useState<GraphicReadback | null>(null)
  const [layers, setLayers] = useState<GraphicLayer[]>([])
  const [status, setStatus] = useState('Create a graphic from an approved source asset.')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const spec = graphicTemplatePresets[template]

  const applyReadback = useCallback((result: GraphicReadback) => {
    setReadback(result)
    setLayers(result.document.layers)
    setSiteId(result.document.siteId)
    setSourceMediaId(result.document.sourceMediaId)
    if (result.document.template) setTemplate(result.document.template as GraphicTemplate)
    setTitle(result.document.title)
  }, [])

  const call = useCallback(
    async (
      path: string,
      init?: RequestInit,
    ): Promise<GraphicReadback & Record<string, unknown>> => {
      const response = await fetch(path, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
      })
      const body = (await response.json()) as Record<string, unknown> & { error?: string }
      if (!response.ok) throw new Error(body.error || 'Graphics Studio request failed.')
      return body as GraphicReadback & Record<string, unknown>
    },
    [],
  )

  const reopen = useCallback(
    async (documentId: string, site?: string) => {
      const params = new URLSearchParams()
      if (site) params.set('siteId', site)
      const result = await call(
        `/api/graphics/documents/${documentId}${params.size ? `?${params}` : ''}`,
      )
      applyReadback(result)
      setStatus('Graphic reopened from the server — layers below are the saved layers.')
      return result
    },
    [applyReadback, call],
  )

  // Reopen straight from a shared link: /graphics-studio?documentId=…&siteId=…
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const documentId = params.get('documentId')
    if (!documentId) return
    setBusy(true)
    void reopen(documentId, params.get('siteId') ?? undefined)
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : 'Could not reopen the graphic.'),
      )
      .finally(() => setBusy(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const run = async (action: () => Promise<void>, busyLabel: string) => {
    setBusy(true)
    setError('')
    setStatus(busyLabel)
    try {
      await action()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Graphics Studio request failed.')
      setStatus('')
    } finally {
      setBusy(false)
    }
  }

  const create = () =>
    run(async () => {
      const created = (await call('/api/graphics/documents', {
        method: 'POST',
        body: JSON.stringify({ title, template, text, sourceMediaId }),
      })) as unknown as {
        document: GraphicReadback['document']
        derivative: { id: string; status: string }
      }
      await reopen(created.document.id, created.document.siteId)
      setStatus('Graphic created and saved. Edit the text layer, save, and reopen to verify.')
    }, 'Creating graphic…')

  const saveLayers = () =>
    run(async () => {
      if (!readback) return
      const saved = await call(`/api/graphics/documents/${readback.document.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ layers, siteId }),
      })
      applyReadback(saved)
      setStatus('Layers saved.')
    }, 'Saving layers…')

  const reopenCurrent = () =>
    run(async () => {
      if (!readback) return
      await reopen(readback.document.id, siteId)
    }, 'Reopening graphic…')

  const render = () =>
    run(async () => {
      if (!readback) return
      const rendered = (await call(`/api/graphics/documents/${readback.document.id}/render`, {
        method: 'POST',
        body: JSON.stringify({ siteId }),
      })) as unknown as {
        derivative: { id: string; status: string; assetId: string }
        output: GraphicOutput | null
      }
      setReadback((current) =>
        current
          ? {
              ...current,
              derivative: {
                id: rendered.derivative.id,
                status: rendered.derivative.status,
                assetId: rendered.derivative.assetId,
              },
              output: rendered.output,
            }
          : current,
      )
      setStatus('Rendered. The exported image below carries its dimensions and checksum.')
    }, 'Rendering graphic…')

  const approve = () =>
    run(async () => {
      if (!readback) return
      const approved = (await call(`/api/graphics/documents/${readback.document.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ siteId }),
      })) as unknown as { derivative: { id: string; status: string } }
      setReadback((current) =>
        current && current.derivative
          ? {
              ...current,
              derivative: { ...current.derivative, status: approved.derivative.status },
            }
          : current,
      )
      setStatus('Graphic approved for publication.')
    }, 'Approving graphic…')

  const layerText = textEditValue(layers)
  const output = readback?.output

  return (
    <main className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-6">
      <header className="border-b border-stone-200 dark:border-stone-800 pb-5">
        <h1 className="text-3xl font-extrabold font-display">Graphics Studio</h1>
        <p className="text-sm text-stone-600">
          Governed, template-based graphics — create, edit layers, save, reopen, render and export a
          verified image.
        </p>
      </header>
      <section className="grid lg:grid-cols-2 gap-6">
        <div className="surface-card p-5 space-y-4">
          <label className="form-label" htmlFor="graphics-site-id">
            Site ID (for the media picker)
          </label>
          <input
            id="graphics-site-id"
            data-testid="graphics-site-id"
            className="form-input"
            value={siteId}
            onChange={(event) => setSiteId(event.target.value)}
            placeholder="Site id"
          />
          <label className="form-label" htmlFor="graphics-source-id">
            Approved source asset ID
          </label>
          <input
            id="graphics-source-id"
            data-testid="graphics-source-id"
            className="form-input"
            value={sourceMediaId}
            onChange={(event) => setSourceMediaId(event.target.value)}
            placeholder="Media asset id"
          />
          {siteId ? (
            <MediaPicker
              siteId={siteId}
              selectedId={sourceMediaId}
              onSelect={(media) => setSourceMediaId(media.id)}
            />
          ) : null}
          <Link className="btn btn-secondary w-full" href="/admin/media-library">
            Open Media Library
          </Link>
          <label className="form-label" htmlFor="graphics-title">
            Title
          </label>
          <input
            id="graphics-title"
            data-testid="graphics-title"
            className="form-input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <label className="form-label" htmlFor="graphics-template">
            Template
          </label>
          <select
            id="graphics-template"
            data-testid="graphics-template"
            className="form-select"
            value={template}
            onChange={(event) => setTemplate(event.target.value as GraphicTemplate)}
          >
            {templates.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
          <p className="text-xs text-stone-500">
            Approved preset: {spec.width} × {spec.height} · {spec.preset}
          </p>
          <label className="form-label" htmlFor="graphics-text">
            Text
          </label>
          <textarea
            id="graphics-text"
            data-testid="graphics-text"
            className="form-textarea"
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={4}
          />
          <button
            type="button"
            className="btn btn-primary w-full"
            disabled={busy || !sourceMediaId}
            onClick={() => void create()}
          >
            Create graphic
          </button>
          {status ? (
            <p role="status" aria-label="Graphics Studio status" className="text-sm">
              {status}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          ) : null}
        </div>
        <div className="surface-card p-6 space-y-4">
          {readback ? (
            <>
              <h2 className="text-xl font-bold font-display">{readback.document.title}</h2>
              <p className="text-xs text-stone-500">
                Document {readback.document.id} · source revision {readback.document.sourceRevision}
              </p>
              <p className="text-sm" data-testid="graphics-derivative-status">
                Derivative status: {readback.derivative?.status ?? 'pending'}
                {readback.editSession ? ` · edit session ${readback.editSession.status}` : ''}
              </p>
              <h3 className="form-label">Layers</h3>
              <ul className="space-y-2" data-testid="graphics-layers">
                {layers.map((layer) => (
                  <li key={layer.id} className="text-sm">
                    {layer.name} · opacity {layer.opacity} · {layer.recipe.edits.length} edit(s)
                  </li>
                ))}
              </ul>
              <label className="form-label" htmlFor="graphics-layer-text">
                Text layer value
              </label>
              <textarea
                id="graphics-layer-text"
                data-testid="graphics-layer-text"
                className="form-textarea"
                value={layerText}
                onChange={(event) => setLayers(withTextEditValue(layers, event.target.value))}
                rows={3}
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void saveLayers()}
                >
                  Save layers
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => void reopenCurrent()}
                >
                  Reopen
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => void render()}
                >
                  Render
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy || !output}
                  onClick={() => void approve()}
                >
                  Approve
                </button>
              </div>
              {output ? (
                <div className="space-y-2" data-testid="graphics-output">
                  <p className="text-sm">
                    Rendered asset {output.id}: {output.width} × {output.height} · {output.mimeType}{' '}
                    · {output.sizeBytes} bytes
                  </p>
                  <p className="text-xs break-all">Checksum: {output.checksum}</p>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={output.downloadUrl}
                    alt={readback.document.title}
                    className="w-full max-w-md border border-stone-200"
                  />
                  <a
                    className="btn btn-primary w-full"
                    href={output.downloadUrl}
                    download
                    data-testid="graphics-export"
                  >
                    Download rendered graphic
                  </a>
                </div>
              ) : null}
            </>
          ) : (
            <div
              className="w-full max-w-md aspect-square bg-stone-900 text-white p-8 flex flex-col justify-end"
              style={{ aspectRatio: `${spec.width}/${spec.height}` }}
            >
              <span className="text-xs uppercase tracking-widest opacity-70">
                Brand token preview
              </span>
              <strong className="text-3xl font-display mt-3">{text}</strong>
              <span className="mt-6 text-xs opacity-70">
                Registered variant: graphics.{template}.v1
              </span>
            </div>
          )}
        </div>
      </section>
    </main>
  )
}
