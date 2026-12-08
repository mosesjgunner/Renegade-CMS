'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { CommunityActionReview } from '../community/components/CommunityActionReview'
import {
  actionsForTarget,
  moderationActionLabel,
  moderationTargetLabel,
  reviewActions,
  type ReviewAction,
} from '../community/moderation-review'

function csrfHeader(): Record<string, string> {
  const token = document.cookie.match(/(?:^|;\s*)renegade-member-csrf=([^;]+)/)?.[1]
  return token ? { 'x-member-csrf': decodeURIComponent(token) } : {}
}

type Site = { siteId: string; siteName?: string | null; standingEnforced?: boolean }
type Report = {
  id: string
  parentCaseId: string
  targetType: string
  targetId: string
  reason: string
  details?: string | null
  evidence?: { title: string; excerpt: string; withheld: boolean }
  createdAt: string
}
type CaseQueue = {
  reports: Report[]
  actions: Array<{
    id: string
    targetType: string
    action: string
    reason: string
    createdAt: string
  }>
  auditLog: Array<{ id: string; eventType: string; hash: string; createdAt: string }>
  auditValid: boolean | null
}
type Decision = {
  siteId: string
  caseId: string
  targetType: string
  targetId: string
  action: ReviewAction
  scope: 'object' | 'site_global'
  reason: string
}

export default function CommunityModerationCenter() {
  const [site, setSite] = useState<Site | null>(null)
  const [queue, setQueue] = useState<CaseQueue | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [stage, setStage] = useState<'reports' | 'audit'>('reports')
  const [selected, setSelected] = useState<Report | null>(null)
  const [action, setAction] = useState<ReviewAction | ''>('')
  const [reason, setReason] = useState('')
  const [decision, setDecision] = useState<Decision | null>(null)
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const locked = useRef(false)
  const loadVersion = useRef(0)

  const loadData = useCallback(async (signal?: AbortSignal) => {
    const version = ++loadVersion.current
    try {
      const access = await fetch('/api/community/moderation-sites', { cache: 'no-store', signal })
      if (!access.ok) throw new Error('Your sign-in needs a moderation grant for this site.')
      const scope: Site = await access.json()
      if (!scope.siteId) throw new Error('The publication site could not be determined.')
      const query = new URLSearchParams({ siteId: scope.siteId, view: 'center' })
      const [reportsResponse, historyResponse] = await Promise.all([
        fetch(`/api/community/reports?${query}`, { cache: 'no-store', signal }),
        fetch(`/api/community/moderation?${query}`, { cache: 'no-store', signal }),
      ])
      if (!reportsResponse.ok || !historyResponse.ok)
        throw new Error('Moderation data is unavailable. Refresh after checking your site access.')
      const [{ reports }, history] = await Promise.all([
        reportsResponse.json(),
        historyResponse.json(),
      ])
      if (signal?.aborted || loadVersion.current !== version) return
      setSite(scope)
      setQueue({ ...history, reports })
      setError('')
      setUncertain(false)
      setSelected((old) =>
        old ? (reports.find((item: Report) => item.id === old.id) ?? null) : null,
      )
    } catch (problem) {
      if (signal?.aborted || loadVersion.current !== version) return
      setQueue(null)
      setSite(null)
      setSelected(null)
      setDecision(null)
      setError(problem instanceof Error ? problem.message : 'Could not load the moderation queue.')
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void loadData(controller.signal)
    return () => controller.abort()
  }, [loadData])

  function openReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      !selected ||
      !site ||
      !action ||
      !actionsForTarget(selected.targetType).includes(action) ||
      locked.current ||
      uncertain
    )
      return
    if (!reason.trim()) {
      setError('Enter a reason before reviewing the decision.')
      return
    }
    setDecision({
      siteId: site.siteId,
      caseId: selected.parentCaseId,
      targetType: selected.targetType,
      targetId: selected.targetId,
      action,
      scope: reviewActions[action].scope,
      reason: reason.trim(),
    })
  }

  async function apply(confirmed: Decision) {
    if (locked.current || uncertain) return
    locked.current = true
    setDecision(null)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/community/moderation', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...csrfHeader() },
        credentials: 'same-origin',
        body: JSON.stringify({
          ...confirmed,
          reviewed: true,
          scopeId: confirmed.scope === 'object' ? confirmed.targetId : null,
        }),
      })
      const receipt = await response.json()
      if (response.status >= 500) throw new Error()
      if (!response.ok) {
        setError(receipt.error ?? 'No action was confirmed.')
        if ([403, 404, 409].includes(response.status)) setUncertain(true)
        return
      }
      if (
        !receipt.success ||
        !receipt.actionId ||
        receipt.action !== confirmed.action ||
        receipt.scope !== confirmed.scope
      )
        throw new Error()
      setNotice(
        `${moderationActionLabel(receipt.action)} recorded for ${site?.siteName ?? 'this site'}. This case is closed.`,
      )
      setSelected(null)
      setAction('')
      setReason('')
      await loadData()
    } catch {
      setError(
        'The result could not be confirmed. Refresh the queue and audit trail before taking another action.',
      )
      setUncertain(true)
    } finally {
      setBusy(false)
      locked.current = false
    }
  }

  const options = selected ? actionsForTarget(selected.targetType) : []
  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-8">
      <header className="space-y-3">
        <h1 className="text-2xl font-bold">Community Moderation Center</h1>
        {site && (
          <>
            <p>
              Moderating <strong>{site.siteName ?? 'the current publication site'}</strong>. This
              console cannot act on another site.
            </p>
            <p>
              {site.standingEnforced === false
                ? 'Site-joining requirement: preview only. It does not block posting. Confirmed moderator sanctions are separate.'
                : site.standingEnforced === true
                  ? 'Site-joining requirement is enforced.'
                  : 'Site-joining enforcement status is unavailable.'}
            </p>
          </>
        )}
        <button className="btn" type="button" disabled={busy} onClick={() => void loadData()}>
          Refresh moderation records
        </button>
        {!site && error && (
          <p>
            <Link href="/login">Staff sign-in</Link>
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </header>
      {!queue && !error && <p role="status">Loading moderation records…</p>}
      {queue && (
        <>
          <nav aria-label="Moderation work areas" className="flex flex-wrap gap-3">
            <button
              className="btn"
              type="button"
              aria-pressed={stage === 'reports'}
              onClick={() => setStage('reports')}
            >
              Open reports ({queue.reports.length})
            </button>
            <button
              className="btn"
              type="button"
              aria-pressed={stage === 'audit'}
              onClick={() => setStage('audit')}
            >
              Audit trail
            </button>
          </nav>
          {stage === 'reports' ? (
            <div className="grid gap-6 lg:grid-cols-2">
              <section aria-labelledby="mod-queue">
                <h2 id="mod-queue" className="text-lg font-semibold">
                  Open report queue
                </h2>
                <p>Shows up to 100 recent open reports.</p>
                {!queue.reports.length ? (
                  <p>No open reports for this site.</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {queue.reports.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          className="w-full rounded-lg border p-3 text-left"
                          aria-pressed={selected?.id === item.id}
                          disabled={busy}
                          onClick={() => {
                            setSelected(item)
                            setAction('')
                            setReason('')
                          }}
                        >
                          <strong>
                            {item.evidence?.title ?? moderationTargetLabel(item.targetType)}
                          </strong>
                          <span className="block">{item.reason}</span>
                          <time className="block text-sm" dateTime={item.createdAt}>
                            {new Date(item.createdAt).toLocaleString()}
                          </time>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section aria-labelledby="mod-decision" className="space-y-3">
                <h2 id="mod-decision" className="text-lg font-semibold">
                  Review a decision
                </h2>
                {selected ? (
                  <>
                    <h3 className="font-semibold">
                      {selected.evidence?.title ?? moderationTargetLabel(selected.targetType)}
                    </h3>
                    <p>
                      <strong>Reported reason:</strong> {selected.reason}
                    </p>
                    {selected.details && (
                      <p>
                        <strong>Report notes:</strong> {selected.details}
                      </p>
                    )}
                    {selected.evidence?.excerpt && (
                      <blockquote className="border-l-2 pl-3">
                        {selected.evidence.excerpt}
                      </blockquote>
                    )}
                    {selected.evidence?.withheld && (
                      <p>Private or unclassified source content is not shown in this queue.</p>
                    )}
                    {!options.length ? (
                      <p>
                        No decision is supported for this target in this console. The report remains
                        open.
                      </p>
                    ) : (
                      <form onSubmit={openReview} className="space-y-3">
                        <fieldset disabled={busy || uncertain} className="space-y-3">
                          <legend className="sr-only">Moderation decision</legend>
                          <label className="block">
                            Action
                            <select
                              className="form-input block w-full"
                              required
                              value={action}
                              onChange={(event) =>
                                setAction(event.target.value as ReviewAction | '')
                              }
                            >
                              <option value="">Choose an action</option>
                              {options.map((option) => (
                                <option key={option} value={option}>
                                  {reviewActions[option].label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block">
                            Audit reason
                            <textarea
                              className="form-input block w-full"
                              required
                              rows={3}
                              maxLength={500}
                              value={reason}
                              onChange={(event) => setReason(event.target.value)}
                            />
                          </label>
                          <button className="btn btn-primary" type="submit" disabled={!action}>
                            Review decision
                          </button>
                        </fieldset>
                      </form>
                    )}
                  </>
                ) : (
                  <p>Choose an open report to see its evidence and available actions.</p>
                )}
                <p>
                  Appeals should refer to the recorded action and be reviewed through the existing
                  moderation appeal process. This view does not confirm delivery of a notice or
                  submit an appeal.
                </p>
              </section>
            </div>
          ) : (
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Audit trail</h2>
              <p>
                {queue.auditValid === null
                  ? 'Audit verification unavailable.'
                  : queue.auditValid
                    ? 'Audit chain verified.'
                    : 'Audit chain verification found a mismatch.'}
              </p>
              <h3 className="font-semibold">Recent decisions</h3>
              {!queue.actions.length && <p>No decisions recorded yet.</p>}
              <ul className="space-y-2">
                {queue.actions.map((item) => (
                  <li key={item.id}>
                    <strong>{moderationActionLabel(item.action)}</strong> ·{' '}
                    {moderationTargetLabel(item.targetType)} · {item.reason}{' '}
                    <time dateTime={item.createdAt}>
                      {new Date(item.createdAt).toLocaleString()}
                    </time>
                  </li>
                ))}
              </ul>
              <details>
                <summary>Recent audit records ({queue.auditLog.length})</summary>
                <ul className="break-all">
                  {queue.auditLog.map((item) => (
                    <li key={item.id}>
                      {item.eventType} · {item.hash}
                    </li>
                  ))}
                </ul>
              </details>
            </section>
          )}
        </>
      )}
      {decision && (
        <CommunityActionReview
          title="Confirm moderation decision"
          confirmLabel="Apply decision"
          onCancel={() => setDecision(null)}
          onConfirm={() => void apply(decision)}
        >
          <dl>
            <dt>Action</dt>
            <dd>{reviewActions[decision.action].label}</dd>
            <dt>Site</dt>
            <dd>{site?.siteName ?? 'Current publication site'}</dd>
            <dt>Scope</dt>
            <dd>
              {decision.scope === 'site_global'
                ? 'Affected member on this site'
                : decision.action === 'lock_thread'
                  ? 'Entire discussion'
                  : 'Reported item and its case'}
            </dd>
            <dt>Audit reason</dt>
            <dd>{decision.reason}</dd>
          </dl>
          <p>{reviewActions[decision.action].consequence}</p>
        </CommunityActionReview>
      )}
    </div>
  )
}
