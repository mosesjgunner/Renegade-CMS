'use client'
import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'

import {
  classifySurfaceFailure,
  ConfirmDestructive,
  DisabledWithReason,
  FormField,
  SurfaceHttpError,
  SurfaceStatePanel,
  type SurfaceFailure,
} from './forms'

type Item = {
  document: Record<string, unknown>
  portable: Record<string, unknown>
  readiness: { ready: boolean; blockers: string[]; warnings: string[] }
}

export default function CatalogCommandCenter() {
  const [items, setItems] = useState<Item[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [message, setMessage] = useState('')
  // UX2-02: the initial load is a shared surface state, not a status
  // string — loading never renders the empty table, and a failed load
  // renders the actionable panel (retry / sign-in) instead of bare text.
  const [loadPhase, setLoadPhase] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [loadFailure, setLoadFailure] = useState<SurfaceFailure | null>(null)
  const [importText, setImportText] = useState('[]')
  const [importError, setImportError] = useState<string | null>(null)
  const refresh = async () => {
    const response = await fetch('/api/admin/catalog')
    const body = await response.json()
    if (!response.ok)
      throw new SurfaceHttpError(response.status, body.error ?? 'The catalog could not be loaded.')
    setItems(body.products)
    setMessage(`${body.products.length} products loaded.`)
  }
  const reload = async () => {
    setLoadPhase('loading')
    setLoadFailure(null)
    try {
      await refresh()
      setLoadPhase('ready')
    } catch (error) {
      setLoadFailure(
        classifySurfaceFailure(error, {
          online: typeof navigator === 'undefined' ? true : navigator.onLine,
        }),
      )
      setLoadPhase('failed')
    }
  }
  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const exportValue = useMemo(
    () =>
      JSON.stringify(
        items.map((item) => item.portable),
        null,
        2,
      ),
    [items],
  )
  const transition = async (productId: string, action: string) => {
    setMessage(`${action}…`)
    const response = await fetch('/api/admin/catalog', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId, action }),
    })
    const body = await response.json()
    if (!response.ok) return setMessage(body.error)
    await reload()
  }
  const archive = async () => {
    const response = await fetch('/api/admin/catalog', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productIds: selected }),
    })
    const body = await response.json()
    // Throw on failure so the shared ConfirmDestructive flow stays in
    // its error state instead of reporting a completion that did not happen.
    if (!response.ok) throw new Error(body.error ?? 'Archiving did not complete.')
    setMessage(
      `Archived ${body.archived.length} products. ${body.warnings.filter((item: { dependencies: string[] }) => item.dependencies.length).length} have retained dependencies.`,
    )
    setSelected([])
    await reload()
  }
  const runImport = async (mode: 'dry-run' | 'apply') => {
    // A JSON syntax problem is an input error on this field (UXI-08):
    // it belongs under the field with the fix, not in the status line.
    let products: unknown
    try {
      products = JSON.parse(importText) as unknown
      setImportError(null)
    } catch {
      setImportError(
        'That is not valid JSON — check for a missing comma, bracket, or quote in the catalog text, then try again.',
      )
      return
    }
    try {
      const response = await fetch('/api/admin/catalog/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ products, mode, source: 'catalog-command-center' }),
      })
      const body = await response.json()
      if (response.ok && mode === 'apply') await reload()
      setMessage(
        response.ok
          ? `${mode}: ${body.plan.creates.length} create, ${body.plan.updates.length} update, ${body.plan.unchanged.length} unchanged, ${body.plan.errors.length} errors${body.replay ? ' (replay)' : ''}.`
          : body.error,
      )
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Invalid import JSON.')
    }
  }
  return (
    <main className="max-w-7xl mx-auto p-6 space-y-8">
      <header>
        <h1 className="text-3xl font-black">Catalog</h1>
        <p>Readiness, previews, revisions, lifecycle, dependencies and portable import/export.</p>
      </header>
      {message ? (
        <p role="status" aria-live="polite">
          {message}
        </p>
      ) : null}
      {loadPhase === 'loading' ? (
        <SurfaceStatePanel kind="loading" message="Loading catalog…" testId="catalog-loading" />
      ) : null}
      {loadPhase === 'failed' && loadFailure ? (
        <SurfaceStatePanel
          kind={loadFailure.kind}
          message={`${loadFailure.message} No products were changed.`}
          requiresSignIn={loadFailure.requiresSignIn}
          onRetry={() => void reload()}
          retryLabel="Retry loading the catalog"
          testId="catalog-load-error"
        />
      ) : null}
      <section aria-labelledby="products-heading" className="space-y-4">
        <div className="flex flex-wrap gap-3 items-center">
          <h2 id="products-heading" className="text-2xl font-bold">
            Products
          </h2>
          <Link href="/admin/collections/products/create">Create product</Link>
          <DisabledWithReason
            disabled={!selected.length}
            reason="Select at least one product first — tick a product's checkbox in the list."
          >
            <ConfirmDestructive
              triggerLabel="Archive selected"
              scope={`${selected.length} selected product${selected.length === 1 ? '' : 's'}`}
              consequence="They are archived and stop appearing in the store. Products with retained dependencies keep those dependencies. There is no un-archive action here."
              confirmLabel="Archive them"
              onConfirm={archive}
              disabled={!selected.length}
            />
          </DisabledWithReason>
          <a
            href={`data:application/json;charset=utf-8,${encodeURIComponent(exportValue)}`}
            download="renegade-catalog-v1.json"
          >
            Export JSON
          </a>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th scope="col">Select</th>
                <th scope="col">Product</th>
                <th scope="col">State</th>
                <th scope="col">Readiness</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loadPhase === 'ready' && items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-stone-600 dark:text-stone-300">
                    No catalog products found. Create a product in Collections &rarr; Products to
                    begin.
                  </td>
                </tr>
              ) : loadPhase !== 'ready' ? null : (
                items.map(({ document, readiness }) => {
                  const id = String(document.id)
                  const state = String(document.state)
                  return (
                    <tr key={id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Select ${String(document.name)}`}
                          checked={selected.includes(id)}
                          onChange={(event) =>
                            setSelected(
                              event.target.checked
                                ? [...selected, id]
                                : selected.filter((value) => value !== id),
                            )
                          }
                        />
                      </td>
                      <th scope="row">
                        {String(document.name)}
                        <br />
                        <small>{String(document.canonicalPath)}</small>
                      </th>
                      <td>{state}</td>
                      <td>
                        {readiness.ready ? (
                          'Ready'
                        ) : (
                          <details>
                            <summary>{readiness.blockers.length} blocker(s)</summary>
                            <ul>
                              {readiness.blockers.map((blocker) => (
                                <li key={blocker}>{blocker}</li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </td>
                      <td className="space-x-2">
                        <a href={`/admin/collections/products/${encodeURIComponent(id)}`}>Edit</a>
                        <a
                          href={`/admin/catalog/preview/${encodeURIComponent(id)}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Preview
                        </a>
                        {state === 'draft' ? (
                          <button onClick={() => void transition(id, 'request-review')}>
                            Request review
                          </button>
                        ) : null}
                        {state === 'review' ? (
                          <button onClick={() => void transition(id, 'approve')}>Approve</button>
                        ) : null}
                        {state === 'approved' ? (
                          <DisabledWithReason
                            disabled={!readiness.ready}
                            reason={`Not ready to publish — ${readiness.blockers[0] ?? 'resolve the blockers listed under Readiness first.'}`}
                          >
                            <button
                              disabled={!readiness.ready}
                              onClick={() => void transition(id, 'publish')}
                            >
                              Publish
                            </button>
                          </DisabledWithReason>
                        ) : null}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
      <section aria-labelledby="import-heading" className="space-y-3">
        <h2 id="import-heading" className="text-2xl font-bold">
          Import
        </h2>
        <FormField fieldId="catalog-import" label="Catalog JSON" error={importError}>
          {(ariaProps) => (
            <textarea
              {...ariaProps}
              rows={10}
              className="w-full font-mono"
              value={importText}
              onChange={(event) => {
                setImportText(event.target.value)
                if (importError) setImportError(null)
              }}
            />
          )}
        </FormField>
        <div className="flex gap-3">
          <button type="button" onClick={() => void runImport('dry-run')}>
            Dry run
          </button>
          <button type="button" onClick={() => void runImport('apply')}>
            Apply validated import
          </button>
        </div>
      </section>
    </main>
  )
}
