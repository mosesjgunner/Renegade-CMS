'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { OperatorActionReview } from '../admin/OperatorActionReview'
import { aiDestination, aiProposalStatus } from '../admin/ai-review-copy'
import { providerDisclosureForEndpoint } from '../ai/provider-disclosure'
import { renderLayout, type PageLayout } from '../public/page-builder'
import { compileAiDesignDrafts, compileAiSectionImprovement } from './ai-design-compiler'
import { themeStyleSuggestions } from './theme-style-suggestions'
import { validateAiDesignPlan, validateAiDesignSection } from './ai-design-plan'

type Task = 'site.design-draft' | 'site.improve-section'
type Connection = {
  id: string
  label: string
  endpoint: string
  model: string
  status: string
  capabilities: string[]
  allowedTasks: string[]
  maxInputTokens: number
  maxOutputTokens: number
  perTaskUsd: number
}
type Preview = { key: string; reviewKey: string; contextText: string }
type Proposal = {
  id: string
  status: string
  output: unknown
  usage?: { estimatedCostUsd?: number | null }
}
type AppliedDraft = {
  id: string
  path: string
  revision: number
  assetSuggestions: { blockId: string; query: string }[]
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const value = await response.json()
  if (!response.ok) throw new Error(value.error || 'Request failed.')
  return value as T
}
const post = (data: unknown, method = 'POST', signal?: AbortSignal): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
  signal,
})

export function AiDesignPanel({
  layout,
  disabled,
  onApplied,
  onApplying,
}: {
  layout: PageLayout
  disabled: boolean
  onApplied: () => Promise<void>
  onApplying: (applying: boolean) => void
}) {
  const blank =
    layout.path === '/' &&
    layout.status === 'draft' &&
    !layout.publishedRevision &&
    !layout.blocks.length &&
    !layout.unknownBlocks?.length
  const [task, setTask] = useState<Task>(blank ? 'site.design-draft' : 'site.improve-section')
  const [brief, setBrief] = useState('')
  const [blockId, setBlockId] = useState('')
  const [connections, setConnections] = useState<Connection[] | null>(null)
  const [connectionId, setConnectionId] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [proposal, setProposal] = useState<{ key: string; result: Proposal } | null>(null)
  const [edited, setEdited] = useState('')
  const [review, setReview] = useState<'request' | 'apply' | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [applied, setApplied] = useState<AppliedDraft[]>([])
  const active = useRef<AbortController | null>(null)
  const inFlight = useRef(false)
  const eligible =
    connections?.filter(
      (c) =>
        c.status === 'active' &&
        c.capabilities.includes('ai.text.structured') &&
        c.allowedTasks.includes(task),
    ) ?? []
  const provider = eligible.find((c) => c.id === connectionId)
  const request = { task, siteId: layout.siteId, targetId: layout.id, design: { brief, blockId } }
  const key = JSON.stringify([request, layout.revision])
  const inspected = preview?.key === key ? preview : null
  const current = proposal?.key === key ? proposal.result : null
  const sections = layout.blocks.filter(
    (block) =>
      ['publisher.hero', 'publisher.rich-content', 'publisher.cta'].includes(block.component) &&
      typeof block.props.title === 'string' &&
      typeof block.props.body === 'string' &&
      !!block.props.body.trim(),
  )
  const canInspect =
    !disabled && !busy && !!brief.trim() && (task === 'site.design-draft' ? blank : !!blockId)
  const disconnect = () => {
    setPreview(null)
    setProposal(null)
    setEdited('')
    setMessage('')
  }

  useEffect(() => () => active.current?.abort(), [])

  async function run(fn: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setMessage('')
    try {
      await fn()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Design request failed.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  async function loadConnections() {
    await run(async () => {
      const value = await getJson<{ connections: Connection[] }>(
        '/api/admin/ai/connections?siteId=' + encodeURIComponent(layout.siteId),
      )
      setConnections(value.connections)
      setConnectionId('')
    })
  }
  async function inspect() {
    await run(async () => {
      setProposal(null)
      const value = await getJson<{ reviewKey: string; contextText: string }>(
        '/api/admin/ai/preview',
        post(request),
      )
      setPreview({ ...value, key })
    })
  }
  async function generate() {
    if (!inspected || !provider || disabled) return
    await run(async () => {
      const controller = new AbortController()
      active.current = controller
      setGenerating(true)
      try {
        const response = await getJson<{ proposal: Proposal }>(
          '/api/admin/ai/proposals',
          post(
            {
              ...request,
              connectionId: provider.id,
              contextReviewKey: inspected.reviewKey,
              reviewedProvider: { endpoint: provider.endpoint, model: provider.model },
            },
            'POST',
            controller.signal,
          ),
        )
        setProposal({ key, result: response.proposal })
        setEdited(JSON.stringify(response.proposal.output, null, 2) || '')
        setMessage(aiProposalStatus(response.proposal.status))
      } catch (error) {
        if (!controller.signal.aborted) throw error
        setMessage(
          'Stopped waiting. The provider may still record usage. Check AI Studio proposal history before retrying.',
        )
      } finally {
        active.current = null
        setGenerating(false)
      }
    })
  }
  async function decide(decision: 'apply' | 'decline') {
    if (!current || disabled) return
    await run(async () => {
      let output: unknown
      if (decision === 'apply') {
        output = JSON.parse(edited)
        if (task === 'site.design-draft')
          compileAiDesignDrafts(layout, output, (path) => 'preview-' + path)
        else compileAiSectionImprovement(layout, blockId, output)
      }
      const hasEdit =
        decision === 'apply' && JSON.stringify(output) !== JSON.stringify(current.output)
      if (decision === 'apply') onApplying(true)
      try {
        const result = await getJson<{
          proposal: { status: string; application?: { drafts: AppliedDraft[] } }
        }>(
          '/api/admin/ai/proposals/' + encodeURIComponent(current.id),
          post(
            {
              siteId: layout.siteId,
              decision: hasEdit ? 'edit-apply' : decision,
              ...(hasEdit ? { editedOutput: output } : {}),
            },
            'PATCH',
          ),
        )
        setProposal(null)
        setPreview(null)
        setEdited('')
        if (decision === 'apply') {
          setApplied(result.proposal.application?.drafts ?? [])
          setMessage(
            'Drafts saved. Nothing was published. Reopen the saved draft before continuing.',
          )
          await onApplied()
        } else setMessage('Proposal declined. Nothing changed.')
      } finally {
        if (decision === 'apply') onApplying(false)
      }
    })
  }

  let designPreview: ReturnType<typeof validateAiDesignPlan> | null = null
  let sectionPreview: ReturnType<typeof validateAiDesignSection> | null = null
  let nativePreviews: PageLayout[] = []
  if (current?.status === 'ready') {
    try {
      const output: unknown = JSON.parse(edited)
      if (task === 'site.design-draft') {
        designPreview = validateAiDesignPlan(output)
        nativePreviews = compileAiDesignDrafts(layout, output, (path) => 'preview-' + path).map(
          (item) => item.layout,
        )
      } else {
        sectionPreview = validateAiDesignSection(output)
        const compiled = compileAiSectionImprovement(layout, blockId, output)
        nativePreviews = [
          {
            ...compiled,
            blocks: compiled.blocks
              .filter((block) => block.id === blockId)
              .map((block) => ({
                ...block,
                interactions: [],
                props: { ...block.props, media: undefined, link: undefined },
              })),
            unknownBlocks: [],
          },
        ]
      }
    } catch {
      designPreview = null
      sectionPreview = null
      nativePreviews = []
    }
  }
  return (
    <details className="my-3 rounded border border-stone-300 p-3">
      <summary className="font-semibold cursor-pointer">Design with optional AI</summary>
      <p className="mt-2 text-sm">
        Use your configured AI connection to propose original editable pages or improve one section.
        Review the exact source and destination before sending; publish only from the ordinary
        builder.
      </p>
      {disabled ? (
        <p role="status">Save the current draft and resolve editing conflicts first.</p>
      ) : null}
      <label className="block mt-2">
        AI design task
        <select
          className="block"
          value={task}
          disabled={disabled || busy || !!current}
          onChange={(e) => {
            setTask(e.target.value as Task)
            disconnect()
          }}
        >
          <option value="site.design-draft" disabled={!blank}>
            Design a new site from a blank home page
          </option>
          <option value="site.improve-section" disabled={!sections.length}>
            Improve an existing section
          </option>
        </select>
      </label>
      {task === 'site.improve-section' ? (
        <label className="block mt-2">
          Section to improve
          <select
            className="block"
            value={blockId}
            disabled={disabled || busy || !!current}
            onChange={(e) => {
              setBlockId(e.target.value)
              disconnect()
            }}
          >
            <option value="">Choose a text section</option>
            {sections.map((block) => (
              <option key={block.id} value={block.id}>
                {String(block.props.title)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="block mt-2">
        Design brief or requested change
        <textarea
          className="block w-full rounded border p-2"
          rows={4}
          maxLength={4000}
          value={brief}
          disabled={disabled || busy || !!current}
          onChange={(e) => {
            setBrief(e.target.value)
            disconnect()
          }}
        />
      </label>
      <div className="flex flex-wrap gap-2 mt-3">
        <button
          type="button"
          className="btn"
          disabled={disabled || busy || !!current}
          onClick={loadConnections}
        >
          Load AI connections
        </button>
        <button type="button" className="btn" disabled={!canInspect || !!current} onClick={inspect}>
          Preview source context
        </button>
        <Link href="/admin/ai" className="text-sm underline">
          Manage AI connections
        </Link>
      </div>
      {connections ? (
        <label className="block mt-2">
          AI connection
          <select
            className="block"
            aria-label="AI connection"
            value={connectionId}
            disabled={disabled || busy || !!current}
            onChange={(e) => setConnectionId(e.target.value)}
          >
            <option value="">Choose an enabled connection</option>
            {eligible.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label} · {item.model}
              </option>
            ))}
          </select>
          {!eligible.length ? (
            <span className="block text-sm">
              No active connection allows this task. Configure a structured-text connection in AI
              Studio.
            </span>
          ) : null}
        </label>
      ) : null}
      {inspected && !current ? (
        <div className="mt-3">
          <p className="text-sm font-semibold">Exact source context (nothing sent yet)</p>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-xs">
            {inspected.contextText}
          </pre>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!provider || disabled || busy}
            onClick={() => setReview('request')}
          >
            Review provider and request design
          </button>
        </div>
      ) : null}
      {generating ? (
        <button type="button" className="btn" onClick={() => active.current?.abort()}>
          Stop waiting
        </button>
      ) : null}
      {current?.status === 'ready' ? (
        <div className="mt-3">
          <h3 className="font-semibold">Review generated proposal</h3>
          {designPreview?.styleSuggestion ? (
            <p>
              Suggested brand style:{' '}
              <strong>
                {
                  themeStyleSuggestions.find((style) => style.id === designPreview?.styleSuggestion)
                    ?.label
                }
              </strong>
              . Native page variations are proposed; use{' '}
              <Link href="/admin/capabilities">Theme Studio</Link> to review and apply the
              color/font preset separately. Nothing activates automatically.
            </p>
          ) : null}
          {designPreview?.pages.map((page) => (
            <section key={page.path} className="border rounded p-2 my-2">
              <p className="text-xs">
                {page.path} · {page.title}
              </p>
              {page.sections.map((section, index) => (
                <div key={index} className="my-2">
                  <p className="font-semibold">{section.heading}</p>
                  <p>{section.body}</p>
                  {section.assetSearch ? (
                    <p className="text-xs">Optional media search: {section.assetSearch}</p>
                  ) : null}
                </div>
              ))}
            </section>
          ))}
          {sectionPreview ? (
            <section className="my-2">
              <p className="font-semibold">{sectionPreview.heading}</p>
              <p>{sectionPreview.body}</p>
            </section>
          ) : null}
          {nativePreviews.map((item) => (
            <details key={item.id} className="my-2 border rounded p-2">
              <summary>Native preview: {item.path}</summary>
              <div inert style={{ width: 390, maxWidth: '100%' }}>
                {renderLayout(item, 'mobile')}
              </div>
            </details>
          ))}
          <details>
            <summary>Edit structured proposal before applying</summary>
            <textarea
              aria-label="Edit design proposal"
              className="w-full rounded border p-2 font-mono text-xs"
              rows={10}
              value={edited}
              disabled={disabled || busy}
              onChange={(e) => setEdited(e.target.value)}
            />
          </details>
          <p className="text-xs">
            Estimated usage cost: {current.usage?.estimatedCostUsd ?? 'Unreported'}. No external
            asset is downloaded.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            disabled={disabled || busy || (!designPreview && !sectionPreview)}
            onClick={() => setReview('apply')}
          >
            Save reviewed design as draft
          </button>{' '}
          <button
            type="button"
            className="btn"
            disabled={disabled || busy}
            onClick={() => decide('decline')}
          >
            Decline proposal
          </button>
        </div>
      ) : current ? (
        <button type="button" className="btn" disabled={busy} onClick={disconnect}>
          Clear unavailable result
        </button>
      ) : null}
      {message ? (
        <p role="status" className="text-sm mt-2">
          {message}
        </p>
      ) : null}
      {applied.map((draft) => (
        <p key={draft.id}>
          <Link className="underline" href={'/builder/' + encodeURIComponent(draft.id)}>
            Open saved draft: {draft.path}
          </Link>
        </p>
      ))}
      {review === 'request' && provider && inspected ? (
        <OperatorActionReview
          title="Confirm AI design request"
          confirmLabel="Send reviewed context"
          onCancel={() => setReview(null)}
          onConfirm={() => {
            setReview(null)
            void generate()
          }}
        >
          <p>
            Destination: {provider.label} ({aiDestination(provider.endpoint)}), model{' '}
            {provider.model}.
          </p>
          <p>{providerDisclosureForEndpoint(provider.endpoint)?.dataTrade}</p>
          <p>
            Limits: {provider.maxInputTokens} input / {provider.maxOutputTokens} output tokens.
            Per-task budget: ${provider.perTaskUsd} USD. Actual charges are not quoted.
          </p>
          <p>No draft is saved, published, or distributed by requesting a proposal.</p>
        </OperatorActionReview>
      ) : null}
      {review === 'apply' ? (
        <OperatorActionReview
          title="Save reviewed design to draft?"
          confirmLabel="Save draft only"
          onCancel={() => setReview(null)}
          onConfirm={() => {
            setReview(null)
            void decide('apply')
          }}
        >
          <p>
            Save this reviewed proposal to the current site. Existing published content will not
            change. A new site plan refuses occupied paths rather than overwriting them.
          </p>
        </OperatorActionReview>
      ) : null}
    </details>
  )
}
