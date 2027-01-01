'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { OperatorActionReview } from './OperatorActionReview'
import { aiDestination, aiProposalStatus } from './ai-review-copy'
import { providerDisclosureForEndpoint } from '../ai/provider-disclosure'

type Site = { id: string; name: string }
type Connection = {
  id: string
  label: string
  providerLabel: string
  providerKey: string
  endpoint: string
  model: string
  models: string[]
  capabilities: string[]
  allowedTasks: string[]
  status: string
  lastError: string | null
  lastTestedAt: string | null
  perTaskUsd: number
  monthlyUsd: number
  spentMonthUsd: number
  budgetMonth: string | null
  maxInputTokens: number
  maxOutputTokens: number
  requestsPerMinute?: number
}
type Proposal = {
  id: string
  task: string
  targetCollection: string
  targetId: string
  status: string
  original: unknown
  output: unknown
  contextPreview: unknown
  usage?: { inputTokens: number; outputTokens: number; estimatedCostUsd: number | null }
  auditId?: string
  requestedBy?: string
  decidedBy?: string | null
  decidedAt?: string | null
  createdAt?: string
  application?: { revisionId?: string | null; fields?: string[] }
  failureCode?: string
}
const tasks = [
  ['editor.improve-selection', 'Writer revision of one draft text node'],
  ['intelligence.metadata-seo', 'Discovery title and description'],
  ['intelligence.taxonomy', 'Taxonomy terms from this site’s own vocabulary'],
  ['intelligence.related-links', 'Related links to this site’s published content'],
  ['media.alt-text', 'Media alt text, caption and description from metadata'],
  ['distribution.copy-variants', 'Distribution draft copy variants'],
] as const

async function jsonRequest(url: string, init?: RequestInit) {
  const response = await fetch(url, init)
  const body = await response.json()
  if (!response.ok) throw new Error(body.error || 'Request failed.')
  return body
}

export default function AiStudio() {
  const [sites, setSites] = useState<Site[]>([])
  const [siteId, setSiteId] = useState('')
  const [canConfigure, setCanConfigure] = useState(false)
  const [connections, setConnections] = useState<Connection[]>([])
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([])
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [task, setTask] = useState<string>(tasks[0][0])
  const [targetId, setTargetId] = useState('')
  const [selection, setSelection] = useState('')
  const [connectionId, setConnectionId] = useState('')
  const [preview, setPreview] = useState<{
    original: unknown
    contextPreview: unknown
    contextText: string
    contextKey: string
    reviewKey: string
  } | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [cancel, setCancel] = useState<AbortController | null>(null)
  const [review, setReview] = useState<
    | { kind: 'request'; provider: Connection | null }
    | { kind: 'apply'; proposal: Proposal; index?: number; edited?: boolean }
    | null
  >(null)
  const inFlight = useRef(false)
  const refreshVersion = useRef(0)
  const [form, setForm] = useState({
    label: '',
    providerKey: 'ai.openai-compatible',
    endpoint: 'https://api.openai.com/v1',
    model: '',
    apiKey: '',
    perTaskUsd: 0.25,
    monthlyUsd: 10,
    maxInputTokens: 6000,
    maxOutputTokens: 600,
    requestsPerMinute: 60,
    inputUsdPer1k: 0.01,
    outputUsdPer1k: 0.01,
  })
  const [allowSiteDesign, setAllowSiteDesign] = useState(false)
  const [editDrafts, setEditDrafts] = useState<Record<string, string>>({})

  const refresh = useCallback(async (selected: string) => {
    if (!selected) return
    const version = ++refreshVersion.current
    const [connectionsResult, proposalsResult] = await Promise.all([
      jsonRequest(`/api/admin/ai/connections?siteId=${encodeURIComponent(selected)}`),
      jsonRequest(`/api/admin/ai/proposals?siteId=${encodeURIComponent(selected)}`),
    ])
    if (version !== refreshVersion.current) return
    setConnections(connectionsResult.connections)
    setProposals(proposalsResult.proposals)
  }, [])
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const requestedTask = params.get('task')
    if (tasks.some(([key]) => key === requestedTask)) setTask(requestedTask!)
    setTargetId(params.get('targetId') || '')
    void jsonRequest('/api/admin/ai/sites')
      .then((data) => {
        setSites(data.sites)
        setCanConfigure(data.canConfigure)
        setSiteId((old) => old || data.sites[0]?.id || '')
      })
      .catch((error) => setMessage(error.message))
  }, [])
  useEffect(() => {
    void refresh(siteId).catch((error) => setMessage(error.message))
  }, [refresh, siteId])

  const run = async (action: () => Promise<void>) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setMessage('')
    try {
      await action()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Action failed.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  const requestBody = { siteId, task, targetId, selection }
  const contextKey = JSON.stringify(requestBody)
  const reviewedPreview = preview?.contextKey === contextKey ? preview : null
  const selectedProvider =
    connections.find(
      (item) =>
        item.id === connectionId && item.status === 'active' && item.allowedTasks.includes(task),
    ) ?? null
  const configure = () =>
    run(async () => {
      const result = await jsonRequest('/api/admin/ai/connections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          siteId,
          allowedTasks: [
            ...tasks.map(([key]) => key),
            // AI-EDIT slice 1: every owner connection may serve the
            // phone editing surface (its own panel, not this studio's
            // workflow list) unless the owner removes it by hand.
            'ai-edit.content',
            ...(allowSiteDesign ? ['site.design-draft', 'site.improve-section'] : []),
          ],
        }),
      })
      setForm((current) => ({ ...current, apiKey: '' }))
      setMessage(
        `Connection saved as ${result.connection.status}. ${result.connection.lastError || 'Test passed.'}`,
      )
      await refresh(siteId)
    })
  const discover = () =>
    run(async () => {
      setDiscoveredModels([])
      const result = await jsonRequest('/api/admin/ai/connections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, siteId, action: 'discover' }),
      })
      setDiscoveredModels(result.models)
      setMessage(
        `Advertised models: ${result.models.join(', ') || 'none'}. Save and test a selected model to verify capabilities.`,
      )
    })
  const control = (id: string, action: string) =>
    run(async () => {
      const result = await jsonRequest('/api/admin/ai/connections', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, siteId, action }),
      })
      setMessage(
        `${result.connection.label}: ${result.connection.status}. ${result.connection.lastError || ''}`,
      )
      await refresh(siteId)
    })
  const inspect = () =>
    run(async () => {
      const result = await jsonRequest('/api/admin/ai/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      })
      setPreview({ ...result, contextKey })
    })
  const requestProposal = (provider: Connection | null) =>
    run(async () => {
      if (!reviewedPreview?.reviewKey)
        throw new Error('Preview the source context before requesting a proposal.')
      const controller = new AbortController()
      setCancel(controller)
      try {
        const result = await jsonRequest('/api/admin/ai/proposals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...requestBody,
            connectionId: provider?.id,
            contextReviewKey: reviewedPreview.reviewKey,
            reviewedProvider: provider
              ? { endpoint: provider.endpoint, model: provider.model }
              : undefined,
          }),
          signal: controller.signal,
        })
        setMessage(`${aiProposalStatus(result.proposal.status)}. Review the recorded result below.`)
        await refresh(siteId)
      } catch (error) {
        if (!controller.signal.aborted) throw error
        setMessage(
          'Stopped waiting. The provider may still have processed the request or recorded usage. Refresh the proposal history before retrying.',
        )
      } finally {
        setCancel(null)
      }
    })
  const decide = (proposalId: string, decision: 'apply' | 'decline', variantIndex = 0) =>
    run(async () => {
      await jsonRequest(`/api/admin/ai/proposals/${proposalId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId, decision, variantIndex }),
      })
      setMessage(`Proposal ${decision === 'apply' ? 'applied' : 'declined'} and attributed.`)
      await refresh(siteId)
    })
  const decideEdited = (proposal: Proposal) =>
    run(async () => {
      const draft = editDrafts[proposal.id]
      if (draft === undefined) throw new Error('Edit the proposal output first.')
      // Text proposals travel as plain text; structured proposals as JSON
      // text the server parses and re-validates with the gateway validator.
      let editedOutput: unknown = draft
      if (typeof proposal.output !== 'string') {
        try {
          editedOutput = JSON.parse(draft)
        } catch {
          throw new Error('Edited output must be valid JSON for this workflow.')
        }
      }
      await jsonRequest(`/api/admin/ai/proposals/${proposal.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId, decision: 'edit-apply', editedOutput }),
      })
      setMessage('Edited proposal applied and attributed (edit recorded on the application).')
      await refresh(siteId)
    })
  const input = (name: keyof typeof form, type = 'text') => (
    <label className="grid gap-1 text-sm" key={name}>
      <span>{name}</span>
      <input
        className="w-full min-w-0 max-w-full rounded border p-2"
        type={type}
        list={name === 'model' ? 'ai-advertised-models' : undefined}
        value={form[name]}
        onChange={(event) =>
          setForm((current) => ({
            ...current,
            [name]: type === 'number' ? Number(event.target.value) : event.target.value,
          }))
        }
      />
    </label>
  )
  return (
    <main className="mx-auto max-w-5xl space-y-8 px-4 py-10">
      <header>
        <h1 className="text-3xl font-bold">AI proposals</h1>
        <p>
          Supported text adapters produce reviewable proposals. Every change requires an editor to
          apply it.
        </p>
      </header>
      <label className="grid min-w-0 gap-1">
        Site
        <select
          className="w-full min-w-0 max-w-full rounded border p-2"
          value={siteId}
          onChange={(e) => {
            // Selecting the current site must not invalidate its in-flight
            // refresh or clear the already-loaded provider list.
            if (e.target.value === siteId) return
            refreshVersion.current++
            setConnections([])
            setProposals([])
            setConnectionId('')
            setSiteId(e.target.value)
            setPreview(null)
          }}
        >
          {sites.map((site) => (
            <option key={site.id} value={site.id}>
              {site.name}
            </option>
          ))}
        </select>
      </label>
      {message && (
        <p role="status" className="rounded border p-3">
          {message}
        </p>
      )}
      {canConfigure && (
        <section className="space-y-4 rounded border p-5" aria-label="Provider connections">
          <h2 className="text-xl font-semibold">Configure a tested provider</h2>
          <p>
            OpenAI-compatible uses model discovery and chat completions; local Ollama uses tags and
            non-streaming generate. Text and JSON capabilities are enabled only after a successful
            probe of the selected model. Neither adapter inspects image pixels.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {input('label')}
            <label className="grid gap-1 text-sm">
              Adapter
              <select
                aria-label="Adapter"
                className="w-full min-w-0 max-w-full rounded border p-2"
                value={form.providerKey}
                onChange={(e) =>
                  setForm((current) => ({
                    ...current,
                    providerKey: e.target.value,
                    endpoint:
                      e.target.value === 'ai.ollama'
                        ? 'http://127.0.0.1:11434'
                        : 'https://api.openai.com/v1',
                  }))
                }
              >
                <option value="ai.openai-compatible">OpenAI-compatible chat completions</option>
                <option value="ai.ollama">Local Ollama generate</option>
              </select>
            </label>
            {input('endpoint')}
            {input('model')}
            <datalist id="ai-advertised-models">
              {discoveredModels.map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>
            {input('apiKey', 'password')}
            {(
              [
                'perTaskUsd',
                'monthlyUsd',
                'maxInputTokens',
                'maxOutputTokens',
                'requestsPerMinute',
                'inputUsdPer1k',
                'outputUsdPer1k',
              ] as const
            ).map((name) => input(name, 'number'))}
          </div>
          {(() => {
            const disclosure = providerDisclosureForEndpoint(form.endpoint)
            return disclosure ? (
              <p className="rounded border p-3 text-sm" role="note">
                <strong>{disclosure.provider}:</strong> {disclosure.dataTrade}
              </p>
            ) : null
          })()}
          <label className="block text-sm">
            <input
              type="checkbox"
              checked={allowSiteDesign}
              onChange={(event) => setAllowSiteDesign(event.target.checked)}
            />{' '}
            Allow optional AI site and section design proposals in the visual builder
          </label>
          <button
            className="rounded border px-4 py-2"
            disabled={busy || !siteId}
            onClick={discover}
          >
            Discover models
          </button>{' '}
          <button
            className="rounded bg-red-700 px-4 py-2 text-white disabled:opacity-50"
            disabled={busy || !siteId}
            onClick={configure}
          >
            Save and test connection
          </button>
        </section>
      )}
      <section className="space-y-3 rounded border p-5" aria-label="Connection health">
        <h2 className="text-xl font-semibold">Connections</h2>
        {!connections.length && (
          <p>
            No provider configured. Editors can still inspect context and receive a no-provider
            state.
          </p>
        )}
        {connections.map((item) => (
          <div key={item.id} className="rounded border p-3">
            <strong>{item.label}</strong> · {item.providerLabel} · {item.status}
            <br />
            <small>
              Model: {item.model}; discovered models: {item.models.join(', ') || 'none'};
              capabilities: {item.capabilities.join(', ') || 'none'}
            </small>
            <br />
            <small>
              Task budget ${item.perTaskUsd}; {item.budgetMonth || 'Current'} month estimated spend
              ${item.spentMonthUsd || 0} / ${item.monthlyUsd}; rate limit{' '}
              {item.requestsPerMinute ?? 60} requests/min; last test {item.lastTestedAt || 'never'}
            </small>
            {(() => {
              const disclosure = providerDisclosureForEndpoint(item.endpoint)
              return disclosure ? (
                <p className="text-xs">
                  <strong>{disclosure.provider}:</strong> {disclosure.dataTrade}
                </p>
              ) : null
            })()}
            {item.lastError && <p role="alert">{item.lastError}</p>}
            {item.status === 'disconnected' && (
              <p>Credentials removed. Save a new connection to reconnect.</p>
            )}
            {canConfigure && item.status !== 'disconnected' && (
              <div className="flex gap-2 pt-2">
                <button
                  className="rounded border px-3 py-1"
                  disabled={busy}
                  onClick={() => control(item.id, 'test')}
                >
                  Test connection
                </button>
                {item.status !== 'disabled' && (
                  <button
                    className="rounded border px-3 py-1"
                    disabled={busy}
                    onClick={() => control(item.id, 'disable')}
                  >
                    Disable
                  </button>
                )}
                <button
                  className="rounded border px-3 py-1"
                  disabled={busy}
                  onClick={() => control(item.id, 'disconnect')}
                >
                  Disconnect and remove credentials
                </button>
              </div>
            )}
          </div>
        ))}
      </section>
      <section className="space-y-4 rounded border p-5" aria-label="Request proposal">
        <h2 className="text-xl font-semibold">Request a proposal</h2>
        <label className="grid min-w-0 gap-1">
          Workflow
          <select
            className="w-full min-w-0 max-w-full rounded border p-2"
            aria-label="Workflow"
            value={task}
            onChange={(e) => {
              const next = e.target.value
              if (
                connectionId &&
                !connections.find((item) => item.id === connectionId)?.allowedTasks.includes(next)
              )
                setConnectionId('')
              setTask(next)
              setPreview(null)
            }}
          >
            {tasks.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1">
          {task === 'distribution.copy-variants'
            ? 'Social network variant ID'
            : task === 'media.alt-text'
              ? 'Media asset ID'
              : 'Content ID'}
          <input
            className="w-full min-w-0 max-w-full rounded border p-2"
            value={targetId}
            onChange={(e) => {
              setTargetId(e.target.value)
              setPreview(null)
            }}
          />
        </label>
        {task === 'editor.improve-selection' && (
          <label className="grid min-w-0 gap-1">
            Complete draft text node to revise
            <textarea
              className="w-full min-w-0 max-w-full rounded border p-2"
              value={selection}
              onChange={(e) => {
                setSelection(e.target.value)
                setPreview(null)
              }}
            />
          </label>
        )}
        <label className="grid min-w-0 gap-1">
          Provider
          <select
            className="w-full min-w-0 max-w-full rounded border p-2"
            aria-label="Provider"
            value={connectionId}
            onChange={(e) => setConnectionId(e.target.value)}
          >
            <option value="">No provider</option>
            {connections
              .filter((item) => item.status === 'active' && item.allowedTasks.includes(task))
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label} · {item.model}
                </option>
              ))}
          </select>
        </label>
        <div className="flex gap-2">
          <button
            className="rounded border px-4 py-2"
            disabled={busy || !targetId}
            onClick={inspect}
          >
            Preview source context
          </button>
          <button
            className="rounded bg-red-700 px-4 py-2 text-white disabled:opacity-50"
            disabled={
              busy || !targetId || !reviewedPreview || Boolean(connectionId && !selectedProvider)
            }
            onClick={() => setReview({ kind: 'request', provider: selectedProvider })}
          >
            Review proposal request
          </button>
          {cancel && (
            <button className="rounded border px-4 py-2" onClick={() => cancel.abort()}>
              Stop waiting
            </button>
          )}
        </div>
        {reviewedPreview && (
          <div className="space-y-2 rounded border p-3">
            <strong>Exact context to be supplied</strong>
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">
              {reviewedPreview.contextText}
            </pre>
            <details>
              <summary>Original and context IDs</summary>
              <pre className="overflow-auto text-xs">
                {JSON.stringify(
                  {
                    original: reviewedPreview.original,
                    contextPreview: reviewedPreview.contextPreview,
                  },
                  null,
                  2,
                )}
              </pre>
            </details>
          </div>
        )}
      </section>
      <section className="space-y-3 rounded border p-5" aria-label="Proposal audit">
        <h2 className="text-xl font-semibold">Usage and review audit</h2>
        <button
          type="button"
          className="rounded border px-3 py-1"
          disabled={busy || !siteId}
          onClick={() => void run(() => refresh(siteId))}
        >
          Refresh proposal history
        </button>
        {!proposals.length && <p>No proposals for this site.</p>}
        {proposals.map((proposal) => (
          <article key={proposal.id} className="space-y-2 rounded border p-3">
            <h3 className="font-semibold">
              {proposal.task} · {aiProposalStatus(proposal.status)}
            </h3>
            <p className="text-xs">
              {proposal.targetCollection} {proposal.targetId} · requested {proposal.createdAt} by{' '}
              {proposal.requestedBy} · audit {proposal.auditId}
            </p>
            <details open={proposal.status === 'ready'}>
              <summary>Preview and diff</summary>
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <strong>Original at request</strong>
                  <pre className="overflow-auto whitespace-pre-wrap text-xs">
                    {JSON.stringify(proposal.original, null, 2)}
                  </pre>
                </div>
                <div>
                  <strong>Proposed</strong>
                  <pre className="overflow-auto whitespace-pre-wrap text-xs">
                    {JSON.stringify(proposal.output, null, 2)}
                  </pre>
                </div>
              </div>
              <pre className="overflow-auto text-xs">
                {JSON.stringify(proposal.contextPreview, null, 2)}
              </pre>
            </details>
            {proposal.usage && (
              <p className="text-xs">
                Tokens: {proposal.usage.inputTokens} input / {proposal.usage.outputTokens} output ·
                estimated cost{' '}
                {proposal.usage.estimatedCostUsd === null
                  ? 'unknown'
                  : `$${proposal.usage.estimatedCostUsd.toFixed(5)}`}
              </p>
            )}
            {proposal.decidedBy && (
              <p className="text-xs">
                Decision by {proposal.decidedBy} at {proposal.decidedAt}
              </p>
            )}
            {proposal.application && (
              <p className="text-xs">
                Applied fields: {proposal.application.fields?.join(', ')} / Revision:{' '}
                {proposal.application.revisionId || 'not applicable'}
              </p>
            )}
            {proposal.failureCode && (
              <p role="alert" className="text-xs">
                {proposal.failureCode}
              </p>
            )}
            {proposal.status === 'ready' && (
              <div className="space-y-2">
                <label className="grid gap-1 text-xs">
                  Edit before applying (the edit is re-validated and recorded)
                  <textarea
                    className="rounded border p-2 font-mono text-xs"
                    rows={5}
                    value={
                      editDrafts[proposal.id] ??
                      (typeof proposal.output === 'string'
                        ? proposal.output
                        : JSON.stringify(proposal.output, null, 2))
                    }
                    onChange={(event) =>
                      setEditDrafts((current) => ({
                        ...current,
                        [proposal.id]: event.target.value,
                      }))
                    }
                  />
                </label>
                <button
                  className="rounded border px-3 py-1"
                  disabled={busy || editDrafts[proposal.id] === undefined}
                  onClick={() => setReview({ kind: 'apply', proposal, edited: true })}
                >
                  Apply edited proposal
                </button>
              </div>
            )}
            {proposal.status === 'ready' && (
              <div className="flex items-end gap-2">
                <button
                  className="rounded border px-3 py-1"
                  disabled={busy}
                  onClick={() => decide(proposal.id, 'decline')}
                >
                  Decline without changes
                </button>
                {proposal.task === 'distribution.copy-variants' &&
                Array.isArray((proposal.output as { variants?: string[] })?.variants) ? (
                  (proposal.output as { variants: string[] }).variants.map((_, index) => (
                    <button
                      key={index}
                      className="rounded bg-red-700 px-3 py-1 text-white"
                      disabled={busy}
                      onClick={() => setReview({ kind: 'apply', proposal, index })}
                    >
                      Apply variant {index + 1}
                    </button>
                  ))
                ) : (
                  <button
                    className="rounded bg-red-700 px-3 py-1 text-white"
                    disabled={busy}
                    onClick={() => setReview({ kind: 'apply', proposal })}
                  >
                    Apply proposal
                  </button>
                )}
              </div>
            )}
          </article>
        ))}
      </section>
      {review && (
        <OperatorActionReview
          title={
            review.kind === 'request' ? 'Confirm AI proposal request' : 'Apply reviewed proposal?'
          }
          confirmLabel={
            review.kind === 'request'
              ? review.provider
                ? 'Send context and request proposal'
                : 'Record without a provider'
              : 'Apply changes to target'
          }
          onCancel={() => setReview(null)}
          onConfirm={() => {
            const confirmed = review
            setReview(null)
            if (confirmed.kind === 'request') void requestProposal(confirmed.provider)
            else if (confirmed.edited) void decideEdited(confirmed.proposal)
            else void decide(confirmed.proposal.id, 'apply', confirmed.index)
          }}
        >
          <p>
            Site: <strong>{sites.find((site) => site.id === siteId)?.name}</strong>
          </p>
          {review.kind === 'request' ? (
            <>
              <p>Workflow: {tasks.find(([key]) => key === task)?.[1]}</p>
              {review.provider ? (
                <>
                  <p>
                    The previewed context will be sent to <strong>{review.provider.label}</strong> (
                    {aiDestination(review.provider.endpoint)}), using {review.provider.model}.
                  </p>
                  <p>
                    Configured limits: {review.provider.maxInputTokens} input /{' '}
                    {review.provider.maxOutputTokens} output tokens; per-task budget $
                    {review.provider.perTaskUsd} USD. Actual provider charges are not quoted.
                  </p>
                </>
              ) : (
                <p>
                  No provider is selected. No context will leave Renegade, and no suggestion will be
                  generated.
                </p>
              )}
              <p>Requesting a suggestion does not apply it, publish content, or change access.</p>
            </>
          ) : (
            <>
              <p>
                Target: {review.proposal.targetCollection} · {review.proposal.targetId}
              </p>
              <p>
                {review.edited
                  ? 'Applies your edited proposal.'
                  : review.index !== undefined
                    ? `Applies variant ${review.index + 1}.`
                    : 'Applies the reviewed proposal.'}{' '}
                This writes to the saved record and may change what readers see if it is already
                public. It does not start a publish or distribution job.
              </p>
            </>
          )}
        </OperatorActionReview>
      )}
    </main>
  )
}
