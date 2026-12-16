'use client'

import { useEffect, useState } from 'react'

/**
 * ACQ-01B — the repurpose workbench panel, mounted in the Social
 * Command Center (charter §5: the operator action that opens the
 * draft flow with a campaign and a goal). A thin client over
 * /api/admin/social/workbench: preview derives deterministic
 * per-network candidates with zero writes; prepare adopts-or-creates
 * the campaign, enqueues through the canonical service, and applies
 * the candidates to untouched variants. Review, approval and
 * scheduling stay in the existing drafts flow below — this panel
 * never approves or sends anything.
 */

type Candidate = {
  network: string
  accountId: string | null
  headline: string
  shortPost: string
  longPost: string
  quoteCard: { text: string } | null
  altText: string | null
  suggestedHashtags: string[]
  linkStrategy: {
    planned: string
    note: string
    assessed: string
    assessment: {
      placement: string
      supported: boolean
      evidenceKind: string
      basis: string[]
      reasons: string[]
      instructions: string
      assessedAt: string
    } | null
  }
  constraints: { textLimit: number | null; maxAttachments: number | null }
  issues: string[]
  fits: boolean
  clip: { status: string; reason: string; assistedPath: string } | null
}

type Prepared = {
  campaignId: string
  acquisitionKey: string
  campaignCreated: boolean
  draftId: string
  draftCreated: boolean
  variants: Array<{ variantId: string; network: string; candidateApplied: boolean }>
  specValidation: { complete: boolean; missing: string[] }
}

const SOURCE_TYPES = [
  'article',
  'community-announcement',
  'podcast-episode',
  'video',
  'community-digest',
] as const

const GOAL_KINDS = [
  '',
  'member-signup',
  'newsletter-confirmation',
  'qualified-participation',
  'event-registration',
  'lead-submission',
  'commerce-completion',
] as const

const inputStyle: React.CSSProperties = {
  padding: '7px 10px',
  border: '1px solid #d1d5db',
  borderRadius: '6px',
  fontSize: '13px',
  backgroundColor: '#fff',
}

export default function RepurposeWorkbenchPanel() {
  const [siteId, setSiteId] = useState('')
  const [sourceType, setSourceType] = useState<string>('article')
  const [sourceId, setSourceId] = useState('')
  const [goalKind, setGoalKind] = useState('')
  const [candidates, setCandidates] = useState<Candidate[] | null>(null)
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const match = document.cookie.match(/renegade-active-site=([^;]+)/)
    if (match) setSiteId(match[1].trim())
  }, [])

  const call = async (action: 'preview' | 'prepare') => {
    if (!siteId || !sourceId) {
      setMessage('A site and a source id are required.')
      return
    }
    setBusy(true)
    setMessage(null)
    try {
      const response = await fetch('/api/admin/social/workbench', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          siteId,
          sourceType,
          sourceId,
          ...(goalKind ? { goalKind } : {}),
        }),
      })
      const data = await response.json()
      if (!response.ok) {
        setMessage(data?.error ?? `The workbench request failed (${response.status}).`)
        return
      }
      if (action === 'preview') {
        setCandidates(data.candidates ?? [])
        setPrepared(null)
      } else {
        setPrepared(data)
        setCandidates((data.variants ?? []).map((v: any) => v.candidate).filter(Boolean))
        setMessage(
          `Campaign ${data.campaignCreated ? 'created' : 'adopted'}; draft ${data.draftCreated ? 'created' : 'already existed'}. Review and approve it in the drafts flow — nothing was sent.`,
        )
      }
    } catch {
      setMessage('The workbench request failed — check the connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      data-testid="repurpose-workbench-panel"
      style={{
        marginBottom: '24px',
        border: '1px solid #e5e7eb',
        borderRadius: '8px',
        padding: '16px',
        backgroundColor: '#fbfcfe',
      }}
    >
      <h2
        style={{
          fontSize: '14px',
          fontWeight: 600,
          color: '#374151',
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
          margin: '0 0 4px 0',
        }}
      >
        Repurpose Workbench
      </h2>
      <p style={{ margin: '0 0 12px 0', color: '#6b7280', fontSize: '13px' }}>
        Turn a published source into reviewable per-network drafts under a campaign. Candidates are
        deterministic — exact source text only, nothing invented — and are applied only to variants
        nobody has edited yet.
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
        <label style={{ fontSize: '13px', color: '#374151' }}>
          Source type{' '}
          <select
            aria-label="Source type"
            value={sourceType}
            onChange={(event) => setSourceType(event.target.value)}
            style={inputStyle}
          >
            {SOURCE_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: '13px', color: '#374151' }}>
          Source id{' '}
          <input
            aria-label="Source id"
            value={sourceId}
            onChange={(event) => setSourceId(event.target.value)}
            placeholder="canonical record id"
            style={{ ...inputStyle, minWidth: '220px' }}
          />
        </label>
        <label style={{ fontSize: '13px', color: '#374151' }}>
          Goal{' '}
          <select
            aria-label="Campaign goal"
            value={goalKind}
            onChange={(event) => setGoalKind(event.target.value)}
            style={inputStyle}
          >
            {GOAL_KINDS.map((goal) => (
              <option key={goal || 'none'} value={goal}>
                {goal || 'No goal yet'}
              </option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: '13px', color: '#374151' }}>
          Site id{' '}
          <input
            aria-label="Site id"
            value={siteId}
            onChange={(event) => setSiteId(event.target.value)}
            style={{ ...inputStyle, minWidth: '180px' }}
          />
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={() => void call('preview')}
          style={{
            padding: '8px 14px',
            backgroundColor: '#475569',
            color: '#fff',
            border: 'none',
            borderRadius: '6px',
            fontWeight: 600,
            cursor: busy ? 'wait' : 'pointer',
            fontSize: '13px',
          }}
        >
          Preview candidates
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void call('prepare')}
          style={{
            padding: '8px 14px',
            backgroundColor: '#2563eb',
            color: '#fff',
            border: 'none',
            borderRadius: '6px',
            fontWeight: 600,
            cursor: busy ? 'wait' : 'pointer',
            fontSize: '13px',
          }}
        >
          Prepare campaign + drafts
        </button>
      </div>

      {message && (
        <p style={{ margin: '12px 0 0 0', fontSize: '13px', color: '#1e40af' }}>{message}</p>
      )}

      {prepared && (
        <p style={{ margin: '8px 0 0 0', fontSize: '13px', color: '#374151' }}>
          Campaign <code>{prepared.campaignId}</code> · key <code>{prepared.acquisitionKey}</code> ·
          draft <code>{prepared.draftId}</code>
          {!prepared.specValidation.complete &&
            ` · Spec still missing: ${prepared.specValidation.missing.join(', ')} (placement was assessed per account in ACQ-01D; an unsupported assessment stays a gap until the account proves a route).`}
        </p>
      )}

      {candidates && candidates.length > 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: '12px',
            marginTop: '12px',
          }}
        >
          {candidates.map((candidate) => (
            <article
              key={`${candidate.network}-${candidate.accountId ?? 'preview'}`}
              style={{
                border: '1px solid #e5e7eb',
                borderRadius: '8px',
                padding: '12px',
                backgroundColor: '#fff',
              }}
            >
              <h3 style={{ margin: '0 0 6px 0', fontSize: '13px', color: '#111827' }}>
                {candidate.network}
                {candidate.constraints.textLimit
                  ? ` · limit ${candidate.constraints.textLimit}`
                  : ''}
                {candidate.fits ? ' · fits' : ' · needs attention'}
              </h3>
              <p style={{ margin: '0 0 6px 0', fontSize: '13px', whiteSpace: 'pre-wrap' }}>
                {candidate.shortPost}
              </p>
              {candidate.quoteCard && (
                <blockquote
                  style={{
                    margin: '0 0 6px 0',
                    padding: '6px 10px',
                    borderLeft: '3px solid #2563eb',
                    fontSize: '13px',
                    color: '#374151',
                  }}
                >
                  “{candidate.quoteCard.text}”
                </blockquote>
              )}
              <p style={{ margin: '0 0 6px 0', fontSize: '12px', color: '#6b7280' }}>
                Link strategy: {candidate.linkStrategy.planned} — {candidate.linkStrategy.note}
              </p>
              {candidate.linkStrategy.assessment && (
                <p style={{ margin: '0 0 6px 0', fontSize: '12px', color: '#374151' }}>
                  Assessed placement: {candidate.linkStrategy.assessment.placement} (
                  {candidate.linkStrategy.assessment.evidenceKind}) —{' '}
                  {candidate.linkStrategy.assessment.instructions}
                  {candidate.linkStrategy.assessment.reasons.length > 0 &&
                    ` Downgraded because: ${candidate.linkStrategy.assessment.reasons.join(' ')}`}
                </p>
              )}
              {candidate.suggestedHashtags.length > 0 && (
                <p style={{ margin: '0 0 6px 0', fontSize: '12px', color: '#6b7280' }}>
                  Suggested hashtags: {candidate.suggestedHashtags.join(' ')} (suggestions, not a
                  reach promise)
                </p>
              )}
              {candidate.clip && (
                <p style={{ margin: '0 0 6px 0', fontSize: '12px', color: '#92400e' }}>
                  Clip: blocked — {candidate.clip.reason} {candidate.clip.assistedPath}
                </p>
              )}
              {candidate.issues.map((issue) => (
                <p key={issue} style={{ margin: '0 0 4px 0', fontSize: '12px', color: '#b91c1c' }}>
                  {issue}
                </p>
              ))}
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
