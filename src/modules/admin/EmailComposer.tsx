'use client'

import { operatorPalette } from './operator-palette'
import Link from 'next/link'
import React, { useEffect, useRef, useState } from 'react'
import { CommunicationsReviewDialog } from './CommunicationsReviewDialog'
import {
  audienceTransportLabel,
  formatUtcSchedule,
  parseUtcSchedule,
  type AudienceTransport,
} from './communications-review'
import type { MessageDesign } from '../audience/email-composer'
import {
  DisabledWithReason,
  FieldError,
  fieldAriaProps,
  FormField,
  FormStatusSummary,
  SaveStateIndicator,
  type FormProblem,
} from './forms'
import { saveHttpError, useSaveState } from './forms/useSaveState'

type ArticleItem = {
  id: string
  title: string
  summary: string
  canonicalPath: string
  publishedAt?: string
}

type SegmentItem = {
  id: string
  name: string
  version: string
  status: string
}

type TemplateItem = {
  id: string
  name: string
  version: string
  brandTokens?: { background?: string; foreground?: string; accent?: string }
}

type CampaignItem = {
  id: string
  subject: string
  status: string
  kind?: string
  scheduledFor?: string
  reviewedAt?: string
  recipientSnapshot?: unknown
  createdAt: string
}

type EvaluationCounts = {
  totalSubscribers: number
  matchedSubscribers: number
  eligibleConsented: number
  unconsentedOrPending: number
  suppressed: number
  duplicates: number
  isEmpty: boolean
}

type Review = {
  kind: 'test' | 'campaign'
  endpoint: string
  frozen: Record<string, unknown>
  reviewKey: string
  transport: AudienceTransport
  paused: boolean
  counts?: EvaluationCounts
  segmentName?: string
  scheduledFor?: string
}

export default function EmailComposer() {
  const [site, setSite] = useState<{
    id: string
    name: string
    slug: string
    canonicalOrigin?: string
  } | null>(null)
  const [articles, setArticles] = useState<ArticleItem[]>([])
  const [templates, setTemplates] = useState<TemplateItem[]>([])
  const [segments, setSegments] = useState<SegmentItem[]>([])
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  // Step 1: Article derivation & copy
  const [selectedArticleId, setSelectedArticleId] = useState<string>('')
  const [subject, setSubject] = useState<string>('Freedom Act Update: Key Developments')
  const [preheader, setPreheader] = useState<string>(
    'Essential updates from the Renegade movement.',
  )
  const [headingText, setHeadingText] = useState<string>('Freedom Act Update')
  const [bodyText, setBodyText] = useState<string>(
    'We are excited to share key updates on our ongoing legislative initiatives and grassroots campaigns.',
  )
  const [buttonLabel, setButtonLabel] = useState<string>('Read Full Story')
  const [buttonHref, setButtonHref] = useState<string>('https://renegadeparty.org/news/freedom-act')
  const [pinnedCard, setPinnedCard] = useState<{
    contentId: string
    revisionId: string
    url: string
    title: string
    summary: string
  } | null>(null)

  // Step 2: Template & Brand Tokens
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('standard')
  const [bgColor, setBgColor] = useState<string>('#ffffff')
  const [fgColor, setFgColor] = useState<string>('#172033')
  const [accentColor, setAccentColor] = useState<string>('#164e9b')

  // Legal block (mandatory) — UXI-D12 repair (UXI-09): no fabricated
  // defaults. The postal address starts empty until the operator sets
  // their own (a placeholder address must never ship in a real
  // campaign footer), and the preference/unsubscribe URLs start at
  // this app's real routes (/subscribe/preferences and /unsubscribe —
  // the paths the audience tasks generate tokenised links for). When
  // the site's canonical origin loads, the URLs are upgraded to
  // absolute URLs on that origin.
  const [legalAddress, setLegalAddress] = useState<string>('')
  const [preferenceUrl, setPreferenceUrl] = useState<string>('/subscribe/preferences')
  const [unsubscribeUrl, setUnsubscribeUrl] = useState<string>('/unsubscribe')

  // Step 3: Audience Segment & Targeting
  const [selectedSegmentId, setSelectedSegmentId] = useState<string>('')
  const [evaluation, setEvaluation] = useState<{
    segmentId: string
    counts: EvaluationCounts
  } | null>(null)
  const evaluationCounts = evaluation?.segmentId === selectedSegmentId ? evaluation.counts : null
  const evaluationRequest = useRef(0)
  const [evaluatingSegment, setEvaluatingSegment] = useState(false)

  // Step 4: Preview & Test Send
  const [previewTab, setPreviewTab] = useState<'html' | 'text'>('html')
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')
  const [previewHtml, setPreviewHtml] = useState<string>('')
  const [previewText, setPreviewText] = useState<string>('')
  const [previewHash, setPreviewHash] = useState<string>('')
  const [previewWarnings, setPreviewWarnings] = useState<string[]>([])
  const [testEmail, setTestEmail] = useState('')
  const [testSendStatus, setTestSendStatus] = useState<string>('')
  const [isTestSending, setIsTestSending] = useState(false)

  // Step 5: Scheduling & Status
  const [scheduledFor, setScheduledFor] = useState('')
  const [transport, setTransport] = useState<AudienceTransport | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const reviewBusy = useRef(false)
  const [campaignStatus, setCampaignStatus] = useState<'draft' | 'review' | 'scheduled'>('draft')
  const [createdMessageId, setCreatedMessageId] = useState<string | null>(null)
  const [snapshotHash, setSnapshotHash] = useState<string | null>(null)
  const [frozenRecipients, setFrozenRecipients] = useState<number | null>(null)
  // UXI-08: campaign saves run through the shared save-state machine —
  // the success copy below is set only from a server acknowledgment —
  // and validation problems are field-linked input problems, kept
  // distinct from service failures (the `error` state).
  const { state: saveState, save: runSave, isSaving } = useSaveState()
  const isPending = isSaving
  const [lastSaveTarget, setLastSaveTarget] = useState<'draft' | 'review' | 'schedule'>('draft')
  const [inputProblems, setInputProblems] = useState<
    Array<Extract<FormProblem, { kind: 'input' }>>
  >([])
  const problemFor = (fieldId: string) =>
    inputProblems.find((problem) => problem.fieldId === fieldId)?.message ?? null
  const clearProblem = (fieldId: string) =>
    setInputProblems((current) => current.filter((problem) => problem.fieldId !== fieldId))

  // Delivery Retry (Legacy maintenance action)
  const [retryDeliveryId, setRetryDeliveryId] = useState('')
  const [retryStatus, setRetryStatus] = useState('')

  // Load initial data
  useEffect(() => {
    let active = true
    async function loadData() {
      try {
        setLoading(true)
        const res = await fetch('/api/admin/audience/campaign')
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}))
          throw new Error(errData.error || `HTTP ${res.status}`)
        }
        const data = await res.json()
        if (active) {
          setSite(data.site)
          setTransport(data.transport ?? null)
          // UXI-D12: point the legal footer at this site's real
          // preference/unsubscribe routes on its own canonical origin.
          if (data.site?.canonicalOrigin) {
            const origin = String(data.site.canonicalOrigin).replace(/\/$/, '')
            setPreferenceUrl(`${origin}/subscribe/preferences`)
            setUnsubscribeUrl(`${origin}/unsubscribe`)
          }
          setArticles(data.articles || [])
          setTemplates(data.templates || [])
          setSegments(data.segments || [])
          setCampaigns(data.campaigns || [])
          if (data.segments?.length > 0) {
            setSelectedSegmentId(data.segments[0].id)
          }
          if (data.articles?.length > 0) {
            setSelectedArticleId(data.articles[0].id)
          }
        }
      } catch (err: unknown) {
        if (active) setError(String(err))
      } finally {
        if (active) setLoading(false)
      }
    }
    loadData()
    return () => {
      active = false
    }
  }, [])

  // Build current MessageDesign object
  const buildDesign = (overrides?: {
    heading?: string
    body?: string
    buttonLabel?: string
    buttonHref?: string
    pinnedCard?: {
      contentId: string
      revisionId: string
      url: string
      title: string
      summary: string
    } | null
  }): MessageDesign => {
    const heading = overrides?.heading ?? headingText
    const body = overrides?.body ?? bodyText
    const btnLabel = overrides?.buttonLabel ?? buttonLabel
    const btnHref = overrides?.buttonHref ?? buttonHref
    const card = overrides ? overrides.pinnedCard : pinnedCard

    const blocks: MessageDesign['blocks'] = [
      { type: 'heading', text: heading },
      { type: 'text', text: body },
    ]

    if (card) {
      blocks.push({
        type: 'content-card',
        source: {
          contentId: card.contentId,
          revisionId: card.revisionId,
          url: card.url,
          title: card.title,
          summary: card.summary,
        },
      })
    }

    blocks.push({
      type: 'button',
      label: btnLabel,
      href: btnHref,
    })

    blocks.push({ type: 'divider' })

    blocks.push({
      type: 'legal',
      address: legalAddress,
      preferenceUrl,
      unsubscribeUrl,
    })

    return {
      version: 1,
      templateVersion: '1.0.0',
      locale: 'en',
      tokens: {
        background: bgColor,
        foreground: fgColor,
        accent: accentColor,
        fontFamily: 'Arial, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      },
      blocks,
      plainTextStrategy: 'generated',
      personalization: {
        missingValue: 'fallback',
        fallbacks: {
          'recipient.firstName': 'Friend',
          'recipient.lastName': 'Supporter',
          'recipient.email': 'reader@renegadeparty.org',
          'site.name': site?.name || 'Renegade Party',
        },
      },
    }
  }

  // Derive newsletter from selected article
  const handleDeriveArticle = () => {
    const article = articles.find((a) => a.id === selectedArticleId)
    if (!article) return

    setSubject(article.title)
    setHeadingText(article.title)
    setPreheader(
      article.summary ? article.summary.slice(0, 140) : `Read our latest story: ${article.title}`,
    )
    const derivedBody =
      article.summary ||
      'We are pleased to share our newest report with you. Read key takeaways and explore our interactive resources below.'
    setBodyText(derivedBody)
    // GUI-07C: resolve against the SITE's canonical origin (returned
    // by the campaign API from site settings). No hardcoded host: if
    // no origin is configured, the relative path is kept as-is rather
    // than minting a link to someone else's domain.
    const origin = site?.canonicalOrigin?.replace(/\/$/, '')
    const resolvedUrl = article.canonicalPath.startsWith('http')
      ? article.canonicalPath
      : origin
        ? `${origin}${article.canonicalPath.startsWith('/') ? '' : '/'}${article.canonicalPath}`
        : article.canonicalPath
    setButtonLabel('Read Story')
    setButtonHref(resolvedUrl)

    const derivedCard = {
      contentId: article.id,
      revisionId: `rev-${article.id.slice(0, 8)}`,
      url: resolvedUrl,
      title: article.title,
      summary: article.summary,
    }
    setPinnedCard(derivedCard)

    setSuccess(`Newsletter content derived from article: "${article.title}".`)
    const derivedDesign = buildDesign({
      heading: article.title,
      body: derivedBody,
      buttonLabel: 'Read Story',
      buttonHref: resolvedUrl,
      pinnedCard: derivedCard,
    })
    handlePreview(derivedDesign, article.title)
  }

  // Evaluate selected segment
  const handleEvaluateSegment = async (segId?: string) => {
    const idToEvaluate = segId || selectedSegmentId
    if (!idToEvaluate) return
    const request = ++evaluationRequest.current

    try {
      setEvaluatingSegment(true)
      const res = await fetch('/api/admin/audience/campaign', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'evaluate-segment',
          segmentId: idToEvaluate,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to evaluate segment.')
      if (request === evaluationRequest.current)
        setEvaluation({ segmentId: idToEvaluate, counts: data.counts })
    } catch (err: unknown) {
      if (request === evaluationRequest.current) setError(String(err))
    } finally {
      if (request === evaluationRequest.current) setEvaluatingSegment(false)
    }
  }

  // Auto-evaluate when segment selection changes
  useEffect(() => {
    if (selectedSegmentId) {
      handleEvaluateSegment(selectedSegmentId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSegmentId])

  // Live preview generator
  const handlePreview = async (overrideDesign?: MessageDesign, overrideSubject?: string) => {
    try {
      const design = overrideDesign || buildDesign()
      const subj = overrideSubject ?? subject
      const res = await fetch('/api/admin/audience/campaign', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'preview',
          subject: subj,
          messageDesign: design,
          recipientPreview: {
            'recipient.firstName': 'Alex',
            'recipient.lastName': 'Rivera',
            'recipient.email': 'alex.rivera@renegadeparty.org',
          },
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.errors?.join(' ') || data.error || 'Preview failed.')
      }
      setPreviewHtml(data.html)
      setPreviewText(data.text)
      setPreviewHash(data.hash)
      setPreviewWarnings(data.warnings || [])
    } catch (err: unknown) {
      setError(String(err))
    }
  }

  // Run preview on initial mount once loaded
  useEffect(() => {
    if (!loading && articles.length > 0) {
      handlePreview()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading])

  const campaignEndpoint = (siteId: string) =>
    `/api/admin/audience/campaign?siteId=${encodeURIComponent(siteId)}`

  const requestReview = async (kind: Review['kind'], data: Record<string, unknown>) => {
    if (!site || reviewBusy.current) return
    reviewBusy.current = true
    const endpoint = campaignEndpoint(site.id)
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...data, prepare: true }),
      })
      const result = await res.json()
      if (!res.ok) throw new Error(result.error || 'Could not prepare a review.')
      setTransport(result.transport)
      setReview({ ...result, kind, endpoint, frozen: { ...data, requestId: crypto.randomUUID() } })
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not prepare a review.')
    } finally {
      reviewBusy.current = false
    }
  }

  const handleTestSend = () => {
    setError(null)
    setTestSendStatus('')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail.trim())) {
      setInputProblems([
        {
          kind: 'input',
          fieldId: 'test-send-email',
          label: 'Test recipient email',
          message: 'Enter a valid email address before reviewing the test.',
        },
      ])
      return
    }
    clearProblem('test-send-email')
    void requestReview('test', {
      action: 'test-send',
      subject: `[TEST] ${subject}`,
      recipientEmail: testEmail.trim(),
      messageDesign: buildDesign(),
    })
  }

  const confirmReview = async (confirmed: Review) => {
    if (reviewBusy.current) return
    reviewBusy.current = true
    setReview(null)
    setError(null)
    const submit = async () => {
      const response = await fetch(confirmed.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...confirmed.frozen, reviewKey: confirmed.reviewKey }),
      })
      const receipt = await response.json()
      if (!response.ok)
        throw saveHttpError(response.status, receipt.error || 'Could not confirm the request.')
      return receipt
    }
    try {
      if (confirmed.kind === 'test') {
        setIsTestSending(true)
        setTestSendStatus('Queuing test email…')
        await submit()
        setTestSendStatus(
          confirmed.transport.mode === 'sink'
            ? 'Test queued for the local sink. Capture is not confirmed yet.'
            : 'Test queued for the live provider. Provider acceptance and delivery are not confirmed.',
        )
        return
      }
      const outcome = await runSave(submit)
      if (!outcome.ok) return
      const receipt = outcome.value
      setCampaignStatus('scheduled')
      setCreatedMessageId(receipt.messageId)
      setSnapshotHash(receipt.snapshotHash)
      setFrozenRecipients(receipt.recipientCount)
      setSuccess(
        `Campaign scheduled for ${formatUtcSchedule(receipt.scheduledFor)}. ${receipt.recipientCount} consented recipients in the snapshot; no delivery confirmed.`,
      )
      const refresh = await fetch(confirmed.endpoint).catch(() => null)
      if (refresh?.ok) setCampaigns((await refresh.json()).campaigns || [])
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not confirm the request.'
      if (confirmed.kind === 'test') setTestSendStatus(`Test not confirmed: ${message}`)
      else setError(message)
    } finally {
      setIsTestSending(false)
      reviewBusy.current = false
    }
  }

  // Save draft, review, or schedule
  const handleSaveAndSchedule = async (targetStatus: 'draft' | 'review' | 'schedule') => {
    setError(null)
    setSuccess(null)
    setLastSaveTarget(targetStatus)
    // Validation problems are input problems (UXI-08): field-linked in
    // the summary and under each field, never a bare global error.
    const problems: Array<Extract<FormProblem, { kind: 'input' }>> = []
    if (!subject.trim()) {
      problems.push({
        kind: 'input',
        fieldId: 'campaign-subject',
        label: 'Subject Line',
        message: 'Subject is empty — add a subject line, then save again.',
      })
    }
    if (!selectedSegmentId) {
      problems.push({
        kind: 'input',
        fieldId: 'campaign-segment',
        label: 'Target Audience Segment',
        message: 'No segment is chosen — choose a segment in step 3, then save again.',
      })
    }
    if (!legalAddress.trim()) {
      problems.push({
        kind: 'input',
        fieldId: 'legal-address',
        label: 'Physical Mailing Address',
        message:
          'No postal address is set — add your own postal address in the legal footer (step 2), then save again. Campaigns are never sent with a placeholder address.',
      })
    }
    const deliveryTime = parseUtcSchedule(scheduledFor)
    if (targetStatus === 'schedule' && (!deliveryTime || Date.parse(deliveryTime) <= Date.now())) {
      problems.push({
        kind: 'input',
        fieldId: 'campaign-schedule-time',
        label: 'Delivery date and time (UTC)',
        message: 'Choose a future date and time in UTC.',
      })
    }
    setInputProblems(problems)
    if (problems.length || !site) return
    if (targetStatus === 'schedule') {
      return requestReview('campaign', {
        action: 'save-and-schedule',
        targetStatus,
        subject,
        preheader,
        messageDesign: buildDesign(),
        segmentId: selectedSegmentId,
        scheduledFor: deliveryTime,
      })
    }

    const outcome = await runSave(async () => {
      const design = buildDesign()
      const res = await fetch(campaignEndpoint(site.id), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'save-and-schedule',
          targetStatus,
          subject,
          preheader,
          messageDesign: design,
          segmentId: selectedSegmentId,
          allowEmptyAudience: false,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        throw saveHttpError(res.status, data.error || 'Operation failed.')
      }
      return data as {
        status: 'draft' | 'review' | 'scheduled'
        messageId: string
        snapshotHash?: string
        recipientCount?: number
      }
    })
    if (!outcome.ok) {
      // The SaveStateIndicator renders the failure (error / offline /
      // conflict) with the work preserved; success copy is never set.
      return
    }
    const data = outcome.value
    setCampaignStatus(data.status)
    setCreatedMessageId(data.messageId)
    if (data.snapshotHash) setSnapshotHash(data.snapshotHash)
    if (data.recipientCount !== undefined) setFrozenRecipients(data.recipientCount)

    if (targetStatus === 'review') {
      setSuccess('Campaign saved and submitted for review.')
    } else {
      setSuccess('Draft campaign saved.')
    }

    // Refresh campaigns
    const refRes = await fetch('/api/admin/audience/campaign')
    if (refRes.ok) {
      const refData = await refRes.json()
      setCampaigns(refData.campaigns || [])
    }
  }

  // Delivery Retry
  const handleRetryDelivery = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!retryDeliveryId) return
    try {
      const response = await fetch('/api/admin/audience/retry', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deliveryId: retryDeliveryId }),
      })
      const body = await response.json()
      setRetryStatus(
        response.ok
          ? 'Retry queued. Inspect the delivery for the resulting provider outcome.'
          : body.error || 'Retry failed',
      )
    } catch (err: unknown) {
      setRetryStatus(String(err))
    }
  }

  return (
    <main
      data-testid="email-composer-view"
      style={{
        maxWidth: 1200,
        margin: '0 auto',
        padding: '24px 20px 80px',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        color: '#1e293b',
      }}
    >
      {/* Top Banner / Navigation */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 12,
          justifyContent: 'space-between',
          alignItems: 'center',
          borderBottom: '1px solid #e2e8f0',
          paddingBottom: 16,
          marginBottom: 24,
        }}
      >
        <div>
          <h1 style={{ margin: '0 0 6px', fontSize: 26, fontWeight: 700, color: '#0f172a' }}>
            Newsletter & Campaign Composer
          </h1>
          <p style={{ margin: 0, fontSize: 14, color: operatorPalette.light.muted }}>
            Site: <strong>{site?.name || 'Loading...'}</strong> ({site?.slug || '...'}) · AUD-03
            deterministic MIME projection
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
          <span
            data-testid="campaign-status-badge"
            style={{
              padding: '6px 14px',
              borderRadius: 20,
              fontSize: 13,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: 0.5,
              background:
                campaignStatus === 'scheduled'
                  ? '#dcfce7'
                  : campaignStatus === 'review'
                    ? '#fef3c7'
                    : '#f1f5f9',
              color:
                campaignStatus === 'scheduled'
                  ? '#166534'
                  : campaignStatus === 'review'
                    ? '#92400e'
                    : '#475569',
              border: '1px solid currentColor',
            }}
          >
            {campaignStatus}
          </span>
          <Link
            href="/admin/collections/email-messages"
            style={{
              fontSize: 13,
              color: '#2563eb',
              textDecoration: 'none',
              padding: '6px 12px',
              border: '1px solid #cbd5e1',
              borderRadius: 6,
            }}
          >
            All Messages
          </Link>
          <Link
            href="/admin/audience"
            style={{
              fontSize: 13,
              color: '#2563eb',
              textDecoration: 'none',
              padding: '6px 12px',
              border: '1px solid #cbd5e1',
              borderRadius: 6,
            }}
          >
            Audience Center
          </Link>
        </div>
      </div>

      {/* Global Alerts — UXI-08 summary: field-linked input problems
          are listed separately from service failures. */}
      <FormStatusSummary
        testId="composer-error-alert"
        problems={[
          ...inputProblems,
          ...(error
            ? [
                {
                  kind: 'service' as const,
                  message: `${error} Your work in this form is unchanged — fix the problem above or try again.`,
                },
              ]
            : []),
        ]}
      />
      {success && (
        <div
          data-testid="composer-success-alert"
          style={{
            background: '#f0fdf4',
            border: '1px solid #86efac',
            color: '#15803d',
            padding: '12px 16px',
            borderRadius: 8,
            marginBottom: 20,
            fontSize: 14,
          }}
        >
          <strong>Success:</strong> {success}
        </div>
      )}

      {/* Main Grid: Form on Left, Preview on Right */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)',
          gap: 28,
          alignItems: 'start',
        }}
      >
        {/* Left Column: Form Controls */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24, minWidth: 0 }}>
          {/* Section 1: Article Source Derivation */}
          <section
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: 10,
              padding: 20,
              boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
            }}
          >
            <h2 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 600, color: '#1e293b' }}>
              1. Article Source & Derivation
            </h2>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: operatorPalette.light.muted }}>
              Select a published canonical article to populate newsletter title, summary, and pinned
              content card.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <select
                data-testid="article-select"
                aria-label="Select Published Article"
                value={selectedArticleId}
                onChange={(e) => setSelectedArticleId(e.target.value)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  boxSizing: 'border-box',
                  padding: '9px 12px',
                  borderRadius: 6,
                  border: '1px solid #cbd5e1',
                  fontSize: 14,
                  background: '#f8fafc',
                }}
              >
                {articles.length === 0 ? (
                  <option value="">No published articles found</option>
                ) : (
                  articles.map((art) => (
                    <option key={art.id} value={art.id}>
                      {art.title} ({art.canonicalPath})
                    </option>
                  ))
                )}
              </select>
              <DisabledWithReason
                disabled={articles.length === 0}
                reason="No published articles yet — publish an article first, then derive a newsletter from it."
              >
                <button
                  type="button"
                  data-testid="derive-article-btn"
                  onClick={handleDeriveArticle}
                  disabled={articles.length === 0}
                  style={{
                    padding: '9px 16px',
                    background: '#0f172a',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: 6,
                    fontWeight: 600,
                    fontSize: 13,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Derive from Article
                </button>
              </DisabledWithReason>
            </div>
          </section>

          {/* Section 2: Copy, Subject & Blocks */}
          <section
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: 10,
              padding: 20,
              boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
            }}
          >
            <h2 style={{ margin: '0 0 14px', fontSize: 16, fontWeight: 600, color: '#1e293b' }}>
              2. Design, Subject & MIME Blocks
            </h2>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <FormField
                fieldId="campaign-subject"
                label="Subject Line"
                error={problemFor('campaign-subject')}
              >
                {(ariaProps) => (
                  <input
                    {...ariaProps}
                    type="text"
                    data-testid="campaign-subject-input"
                    aria-label="Campaign subject"
                    value={subject}
                    onChange={(e) => {
                      setSubject(e.target.value)
                      clearProblem('campaign-subject')
                    }}
                    placeholder="e.g. Weekly Political Dispatch #42"
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      borderRadius: 6,
                      border: '1px solid #cbd5e1',
                      fontSize: 14,
                    }}
                  />
                )}
              </FormField>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                  Preheader Text
                </label>
                <input
                  type="text"
                  data-testid="campaign-preheader-input"
                  aria-label="Preheader text"
                  value={preheader}
                  onChange={(e) => setPreheader(e.target.value)}
                  placeholder="Brief preview line appearing in recipient inboxes"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 6,
                    border: '1px solid #cbd5e1',
                    fontSize: 14,
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                  Heading Block
                </label>
                <input
                  type="text"
                  data-testid="block-heading-input"
                  aria-label="Heading block"
                  value={headingText}
                  onChange={(e) => setHeadingText(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 6,
                    border: '1px solid #cbd5e1',
                    fontSize: 14,
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                  Body Text
                </label>
                <textarea
                  data-testid="block-text-input"
                  aria-label="Body text"
                  rows={3}
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 6,
                    border: '1px solid #cbd5e1',
                    fontSize: 14,
                  }}
                />
              </div>

              {pinnedCard && (
                <div
                  data-testid="pinned-content-card"
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: 6,
                    padding: 12,
                  }}
                >
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: '#0369a1',
                      textTransform: 'uppercase',
                    }}
                  >
                    Pinned Content Card
                  </span>
                  <p style={{ margin: '4px 0 2px', fontWeight: 600, fontSize: 14 }}>
                    {pinnedCard.title}
                  </p>
                  <p
                    style={{ margin: '0 0 6px', fontSize: 12, color: operatorPalette.light.muted }}
                  >
                    {pinnedCard.summary}
                  </p>
                  <span style={{ fontSize: 12, color: '#2563eb' }}>{pinnedCard.url}</span>
                </div>
              )}

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.5fr)',
                  gap: 10,
                }}
              >
                <div>
                  <label
                    style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                  >
                    Button Label
                  </label>
                  <input
                    type="text"
                    data-testid="block-button-label"
                    aria-label="Button label"
                    value={buttonLabel}
                    onChange={(e) => setButtonLabel(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '7px 10px',
                      borderRadius: 6,
                      border: '1px solid #cbd5e1',
                      fontSize: 13,
                    }}
                  />
                </div>
                <div>
                  <label
                    style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
                  >
                    Button Link (Absolute URL)
                  </label>
                  <input
                    type="url"
                    data-testid="block-button-href"
                    aria-label="Button link (absolute URL)"
                    value={buttonHref}
                    onChange={(e) => setButtonHref(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '7px 10px',
                      borderRadius: 6,
                      border: '1px solid #cbd5e1',
                      fontSize: 13,
                    }}
                  />
                </div>
              </div>

              {/* Template Brand Tokens */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                  gap: 10,
                  borderTop: '1px solid #f1f5f9',
                  paddingTop: 12,
                }}
              >
                <div>
                  <label
                    style={{
                      display: 'block',
                      fontSize: 11,
                      fontWeight: 600,
                      color: operatorPalette.light.muted,
                    }}
                  >
                    Background
                  </label>
                  <input
                    type="color"
                    data-testid="token-bg"
                    aria-label="Background color"
                    value={bgColor}
                    onChange={(e) => setBgColor(e.target.value)}
                    style={{
                      width: '100%',
                      height: 32,
                      cursor: 'pointer',
                      border: 'none',
                      background: 'none',
                    }}
                  />
                </div>
                <div>
                  <label
                    style={{
                      display: 'block',
                      fontSize: 11,
                      fontWeight: 600,
                      color: operatorPalette.light.muted,
                    }}
                  >
                    Foreground
                  </label>
                  <input
                    type="color"
                    data-testid="token-fg"
                    aria-label="Foreground color"
                    value={fgColor}
                    onChange={(e) => setFgColor(e.target.value)}
                    style={{
                      width: '100%',
                      height: 32,
                      cursor: 'pointer',
                      border: 'none',
                      background: 'none',
                    }}
                  />
                </div>
                <div>
                  <label
                    style={{
                      display: 'block',
                      fontSize: 11,
                      fontWeight: 600,
                      color: operatorPalette.light.muted,
                    }}
                  >
                    Accent
                  </label>
                  <input
                    type="color"
                    data-testid="token-accent"
                    aria-label="Accent color"
                    value={accentColor}
                    onChange={(e) => setAccentColor(e.target.value)}
                    style={{
                      width: '100%',
                      height: 32,
                      cursor: 'pointer',
                      border: 'none',
                      background: 'none',
                    }}
                  />
                </div>
              </div>

              {/* Mandatory Legal Footer */}
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  borderRadius: 6,
                  padding: 12,
                  marginTop: 4,
                }}
              >
                <div
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                >
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                    Mandatory Legal Preference & Unsubscribe Footer
                  </span>
                  <span style={{ fontSize: 11, color: '#16a34a', fontWeight: 600 }}>
                    CAN-SPAM / GDPR Invariant
                  </span>
                </div>
                <div style={{ marginTop: 8 }}>
                  <label
                    style={{ display: 'block', fontSize: 11, color: operatorPalette.light.muted }}
                  >
                    Physical Mailing Address
                  </label>
                  <input
                    type="text"
                    data-testid="block-legal-address"
                    aria-label="Physical mailing address"
                    placeholder="Your organisation's postal address"
                    {...fieldAriaProps('legal-address', {
                      error: problemFor('legal-address'),
                    })}
                    value={legalAddress}
                    onChange={(e) => {
                      setLegalAddress(e.target.value)
                      clearProblem('legal-address')
                    }}
                    style={{
                      width: '100%',
                      padding: '6px 8px',
                      borderRadius: 4,
                      border: '1px solid #cbd5e1',
                      fontSize: 12,
                    }}
                  />
                  {!legalAddress.trim() ? (
                    <p
                      data-testid="legal-address-unconfigured"
                      style={{ fontSize: 11, marginTop: 4 }}
                    >
                      Set your postal address — this is shown in every campaign footer, and a
                      campaign cannot be saved until it is set. No address is pre-filled.
                    </p>
                  ) : null}
                  {problemFor('legal-address') ? (
                    <FieldError fieldId="legal-address" message={problemFor('legal-address')!} />
                  ) : null}
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                    gap: 8,
                    marginTop: 6,
                  }}
                >
                  <div>
                    <label
                      style={{ display: 'block', fontSize: 11, color: operatorPalette.light.muted }}
                    >
                      Preferences URL
                    </label>
                    <input
                      type="url"
                      data-testid="block-legal-pref"
                      aria-label="Preferences URL"
                      value={preferenceUrl}
                      onChange={(e) => setPreferenceUrl(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '6px 8px',
                        borderRadius: 4,
                        border: '1px solid #cbd5e1',
                        fontSize: 12,
                      }}
                    />
                  </div>
                  <div>
                    <label
                      style={{ display: 'block', fontSize: 11, color: operatorPalette.light.muted }}
                    >
                      Unsubscribe URL
                    </label>
                    <input
                      type="url"
                      data-testid="block-legal-unsub"
                      aria-label="Unsubscribe URL"
                      value={unsubscribeUrl}
                      onChange={(e) => setUnsubscribeUrl(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '6px 8px',
                        borderRadius: 4,
                        border: '1px solid #cbd5e1',
                        fontSize: 12,
                      }}
                    />
                  </div>
                </div>
              </div>

              <button
                type="button"
                data-testid="update-preview-btn"
                onClick={() => {
                  void handlePreview()
                }}
                style={{
                  padding: '8px 14px',
                  background: '#f1f5f9',
                  color: '#334155',
                  border: '1px solid #cbd5e1',
                  borderRadius: 6,
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                  alignSelf: 'flex-start',
                }}
              >
                Refresh Preview
              </button>
            </div>
          </section>

          {/* Section 3: Audience Segment & Recipient Targeting */}
          <section
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: 10,
              padding: 20,
              boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
            }}
          >
            <h2 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 600, color: '#1e293b' }}>
              3. Target Audience Segment
            </h2>
            <p style={{ margin: '0 0 12px', fontSize: 13, color: operatorPalette.light.muted }}>
              Choose an approved segment. The system evaluates active consent, excludes
              suppressions, and deduplicates recipients.
            </p>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <select
                {...fieldAriaProps('campaign-segment', {
                  error: problemFor('campaign-segment'),
                })}
                data-testid="segment-select"
                aria-label="Select Target Segment"
                value={selectedSegmentId}
                onChange={(e) => {
                  setSelectedSegmentId(e.target.value)
                  clearProblem('campaign-segment')
                }}
                style={{
                  flex: 1,
                  minWidth: 0,
                  boxSizing: 'border-box',
                  padding: '9px 12px',
                  borderRadius: 6,
                  border: '1px solid #cbd5e1',
                  fontSize: 14,
                  background: '#f8fafc',
                }}
              >
                {segments.length === 0 ? (
                  <option value="">No segments available</option>
                ) : (
                  segments.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} (v{s.version.slice(0, 8)})
                    </option>
                  ))
                )}
              </select>
              <DisabledWithReason
                disabled={evaluatingSegment || !selectedSegmentId}
                reason={
                  !selectedSegmentId
                    ? 'Choose a segment first — evaluation counts who in that segment can receive this campaign.'
                    : undefined
                }
              >
                <button
                  type="button"
                  data-testid="evaluate-segment-btn"
                  onClick={() => handleEvaluateSegment()}
                  disabled={evaluatingSegment || !selectedSegmentId}
                  style={{
                    padding: '9px 14px',
                    background: '#334155',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: 6,
                    fontWeight: 600,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  {evaluatingSegment ? 'Evaluating...' : 'Evaluate'}
                </button>
              </DisabledWithReason>
            </div>
            {problemFor('campaign-segment') ? (
              <FieldError fieldId="campaign-segment" message={problemFor('campaign-segment')!} />
            ) : null}

            {/* Live Evaluation Analysis Results */}
            {evaluationCounts && (
              <div
                data-testid="segment-evaluation-card"
                style={{
                  marginTop: 16,
                  padding: 14,
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>
                    Live Audience Projection
                  </span>
                  <span
                    data-testid="count-eligible-consented"
                    style={{
                      padding: '2px 8px',
                      borderRadius: 12,
                      fontSize: 12,
                      fontWeight: 700,
                      background: evaluationCounts.eligibleConsented > 0 ? '#dcfce7' : '#fee2e2',
                      color: evaluationCounts.eligibleConsented > 0 ? '#166534' : '#991b1b',
                    }}
                  >
                    {evaluationCounts.eligibleConsented} Consented Recipients
                  </span>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
                    gap: 8,
                    textAlign: 'center',
                    fontSize: 12,
                  }}
                >
                  <div
                    style={{
                      background: '#ffffff',
                      padding: 8,
                      borderRadius: 6,
                      border: '1px solid #e2e8f0',
                    }}
                  >
                    <div style={{ color: operatorPalette.light.muted }}>Total</div>
                    <strong
                      data-testid="count-total-matched"
                      style={{ fontSize: 16, color: '#0f172a' }}
                    >
                      {evaluationCounts.totalSubscribers}
                    </strong>
                  </div>
                  <div
                    style={{
                      background: '#ffffff',
                      padding: 8,
                      borderRadius: 6,
                      border: '1px solid #e2e8f0',
                    }}
                  >
                    <div style={{ color: operatorPalette.light.muted }}>Matched</div>
                    <strong style={{ fontSize: 16, color: '#0f172a' }}>
                      {evaluationCounts.matchedSubscribers}
                    </strong>
                  </div>
                  <div
                    style={{
                      background: '#ffffff',
                      padding: 8,
                      borderRadius: 6,
                      border: '1px solid #e2e8f0',
                    }}
                  >
                    <div style={{ color: operatorPalette.light.muted }}>Pending</div>
                    <strong
                      data-testid="count-unconsented"
                      style={{ fontSize: 16, color: '#d97706' }}
                    >
                      {evaluationCounts.unconsentedOrPending}
                    </strong>
                  </div>
                  <div
                    style={{
                      background: '#ffffff',
                      padding: 8,
                      borderRadius: 6,
                      border: '1px solid #e2e8f0',
                    }}
                  >
                    <div style={{ color: operatorPalette.light.muted }}>Suppressed</div>
                    <strong
                      data-testid="count-suppressed"
                      style={{ fontSize: 16, color: '#ef4444' }}
                    >
                      {evaluationCounts.suppressed}
                    </strong>
                  </div>
                  <div
                    style={{
                      background: '#ffffff',
                      padding: 8,
                      borderRadius: 6,
                      border: '1px solid #e2e8f0',
                    }}
                  >
                    <div style={{ color: operatorPalette.light.muted }}>Deduplicated</div>
                    <strong
                      data-testid="count-duplicates"
                      style={{ fontSize: 16, color: '#2563eb' }}
                    >
                      {evaluationCounts.duplicates}
                    </strong>
                  </div>
                </div>

                {evaluationCounts.isEmpty && (
                  <div
                    data-testid="empty-audience-warning"
                    style={{
                      marginTop: 12,
                      padding: '10px 12px',
                      background: '#fffbeb',
                      border: '1px solid #fde68a',
                      borderRadius: 6,
                      fontSize: 13,
                      color: '#92400e',
                    }}
                  >
                    ⚠️ <strong>Empty audience:</strong> 0 eligible consented recipients found.
                    Messages cannot be delivered to an empty audience.
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Section 4: Schedule & Launch */}
          <section
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: 10,
              padding: 20,
              boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
            }}
          >
            <h2 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 600, color: '#1e293b' }}>
              4. Review, Approval & Scheduling
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label
                  htmlFor="campaign-schedule-time"
                  style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}
                >
                  Scheduled delivery date and time (UTC)
                </label>
                <input
                  type="datetime-local"
                  data-testid="schedule-time-input"
                  {...fieldAriaProps('campaign-schedule-time', {
                    error: problemFor('campaign-schedule-time'),
                  })}
                  value={scheduledFor}
                  onChange={(e) => {
                    setScheduledFor(e.target.value)
                    clearProblem('campaign-schedule-time')
                  }}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 6,
                    border: '1px solid #cbd5e1',
                    fontSize: 14,
                    width: '100%',
                    maxWidth: 320,
                  }}
                />
              </div>

              {problemFor('campaign-schedule-time') && (
                <FieldError
                  fieldId="campaign-schedule-time"
                  message={problemFor('campaign-schedule-time')!}
                />
              )}
              <p>
                {audienceTransportLabel(transport)}. This is campaign email, not sign-in or account
                mail.
              </p>
              {snapshotHash && (
                <div
                  style={{
                    fontSize: 12,
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: 6,
                    padding: 10,
                  }}
                >
                  <p style={{ margin: '0 0 4px', fontWeight: 600, color: '#334155' }}>
                    Immutable Recipient Snapshot:
                  </p>
                  <code
                    data-testid="snapshot-hash"
                    style={{ color: '#0369a1', wordBreak: 'break-all' }}
                  >
                    {snapshotHash}
                  </code>
                  {frozenRecipients !== null && (
                    <p
                      data-testid="frozen-recipients"
                      style={{ margin: '4px 0 0', color: '#166534', fontWeight: 600 }}
                    >
                      Frozen Recipients: {frozenRecipients}
                    </p>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
                <button
                  type="button"
                  data-testid="save-draft-btn"
                  onClick={() => handleSaveAndSchedule('draft')}
                  disabled={isPending}
                  style={{
                    padding: '10px 18px',
                    background: '#f1f5f9',
                    color: '#334155',
                    border: '1px solid #cbd5e1',
                    borderRadius: 6,
                    fontWeight: 600,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  Save Draft
                </button>

                <button
                  type="button"
                  data-testid="submit-review-btn"
                  onClick={() => handleSaveAndSchedule('review')}
                  disabled={isPending}
                  style={{
                    padding: '10px 18px',
                    background: '#fef3c7',
                    color: '#92400e',
                    border: '1px solid #fde68a',
                    borderRadius: 6,
                    fontWeight: 600,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  Submit for Review
                </button>

                <DisabledWithReason
                  disabled={isPending || Boolean(evaluationCounts?.isEmpty)}
                  reason={
                    evaluationCounts?.isEmpty
                      ? 'The selected segment has no eligible recipients — choose a different segment in step 3, or check consent and suppressions in the Audience Center.'
                      : undefined
                  }
                >
                  <button
                    type="button"
                    data-testid="schedule-campaign-btn"
                    onClick={() => handleSaveAndSchedule('schedule')}
                    disabled={isPending || evaluationCounts?.isEmpty}
                    style={{
                      padding: '10px 22px',
                      background: evaluationCounts?.isEmpty ? '#94a3b8' : '#16a34a',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: 6,
                      fontWeight: 700,
                      fontSize: 14,
                      cursor: evaluationCounts?.isEmpty ? 'not-allowed' : 'pointer',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.1)',
                    }}
                  >
                    {isPending ? 'Saving…' : 'Review Schedule'}
                  </button>
                </DisabledWithReason>
              </div>
              {saveState.status !== 'idle' ? (
                <SaveStateIndicator
                  state={saveState}
                  onRetry={() => void handleSaveAndSchedule(lastSaveTarget)}
                  onResolveConflict={() => window.location.reload()}
                />
              ) : null}
            </div>
          </section>
        </div>

        {/* Right Column: Live Responsive Preview & Test Send */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {/* Preview Controls Card */}
          <div
            data-testid="preview-pane"
            style={{
              minWidth: 0,
              overflowWrap: 'anywhere',
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: 10,
              padding: 20,
              boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 8,
                justifyContent: 'space-between',
                alignItems: 'center',
                borderBottom: '1px solid #f1f5f9',
                paddingBottom: 12,
                marginBottom: 14,
              }}
            >
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  data-testid="preview-tab-html"
                  onClick={() => setPreviewTab('html')}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 4,
                    fontSize: 12,
                    fontWeight: 600,
                    border: '1px solid #cbd5e1',
                    background: previewTab === 'html' ? '#0f172a' : '#f8fafc',
                    color: previewTab === 'html' ? '#ffffff' : '#475569',
                    cursor: 'pointer',
                  }}
                >
                  HTML View
                </button>
                <button
                  type="button"
                  data-testid="preview-tab-text"
                  onClick={() => setPreviewTab('text')}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 4,
                    fontSize: 12,
                    fontWeight: 600,
                    border: '1px solid #cbd5e1',
                    background: previewTab === 'text' ? '#0f172a' : '#f8fafc',
                    color: previewTab === 'text' ? '#ffffff' : '#475569',
                    cursor: 'pointer',
                  }}
                >
                  Plain Text Companion
                </button>
              </div>

              {previewTab === 'html' && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  <button
                    type="button"
                    data-testid="preview-toggle-desktop"
                    onClick={() => setViewport('desktop')}
                    style={{
                      padding: '4px 8px',
                      borderRadius: 4,
                      fontSize: 11,
                      fontWeight: 600,
                      border: '1px solid #cbd5e1',
                      background: viewport === 'desktop' ? '#e2e8f0' : '#ffffff',
                      cursor: 'pointer',
                    }}
                  >
                    Desktop (600px)
                  </button>
                  <button
                    type="button"
                    data-testid="preview-toggle-mobile"
                    onClick={() => setViewport('mobile')}
                    style={{
                      padding: '4px 8px',
                      borderRadius: 4,
                      fontSize: 11,
                      fontWeight: 600,
                      border: '1px solid #cbd5e1',
                      background: viewport === 'mobile' ? '#e2e8f0' : '#ffffff',
                      cursor: 'pointer',
                    }}
                  >
                    Mobile (360px)
                  </button>
                </div>
              )}
            </div>

            {/* Approximation Warning */}
            <div
              data-testid="preview-warning"
              style={{
                fontSize: 11,
                color: operatorPalette.light.muted,
                background: '#f8fafc',
                padding: '6px 10px',
                borderRadius: 4,
                marginBottom: 12,
              }}
            >
              ℹ️ Mailbox/device previews are approximations; provider rendering can differ.
            </div>

            {/* Preview Frame */}
            {previewTab === 'html' ? (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'center',
                  background: '#f1f5f9',
                  padding: 16,
                  borderRadius: 8,
                  minHeight: 460,
                }}
              >
                <iframe
                  data-testid="preview-iframe"
                  title="Newsletter Live Preview"
                  srcDoc={previewHtml}
                  style={{
                    width: viewport === 'mobile' ? 360 : 600,
                    maxWidth: '100%',
                    height: 520,
                    background: '#ffffff',
                    border: '1px solid #cbd5e1',
                    borderRadius: 6,
                    boxShadow: '0 2px 8px rgba(0,0,0,0.06)',
                  }}
                />
              </div>
            ) : (
              <pre
                data-testid="preview-text-view"
                style={{
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: 6,
                  padding: 16,
                  fontFamily: 'monospace',
                  fontSize: 13,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  height: 520,
                  overflowY: 'auto',
                }}
              >
                {previewText || 'No plain text companion generated.'}
              </pre>
            )}

            {previewHash && (
              <div
                style={{
                  marginTop: 8,
                  fontSize: 11,
                  color: operatorPalette.light.muted,
                  wordBreak: 'break-all',
                }}
              >
                Render Hash: {previewHash}
              </div>
            )}
          </div>

          {/* Test Send Box */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: 10,
              padding: 16,
              boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
            }}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 600 }}>
              Send Operator Test Email
            </h3>
            <p style={{ margin: '0 0 10px', fontSize: 12, color: operatorPalette.light.muted }}>
              {audienceTransportLabel(transport)}. Only the test address is queued; normal consent
              checks still apply.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <input
                {...fieldAriaProps('test-send-email', { error: problemFor('test-send-email') })}
                type="email"
                data-testid="test-send-email"
                aria-label="Test recipient email"
                value={testEmail}
                onChange={(e) => {
                  setTestEmail(e.target.value)
                  clearProblem('test-send-email')
                }}
                placeholder="operator@example.test"
                style={{
                  flex: 1,
                  minWidth: 0,
                  boxSizing: 'border-box',
                  padding: '7px 10px',
                  borderRadius: 6,
                  border: '1px solid #cbd5e1',
                  fontSize: 13,
                }}
              />
              <button
                type="button"
                data-testid="test-send-btn"
                onClick={handleTestSend}
                disabled={isTestSending}
                style={{
                  padding: '7px 14px',
                  background: '#2563eb',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: 6,
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                {isTestSending ? 'Queuing…' : 'Review Test Email'}
              </button>
            </div>
            {problemFor('test-send-email') ? (
              <FieldError fieldId="test-send-email" message={problemFor('test-send-email')!} />
            ) : null}
            {testSendStatus && (
              <p
                data-testid="test-send-status"
                role="status"
                style={{
                  margin: '8px 0 0',
                  fontSize: 12,
                  color: testSendStatus.startsWith('Test not confirmed:') ? '#b91c1c' : '#334155',
                }}
              >
                {testSendStatus}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Section: Recent Campaigns & Legacy Retry */}
      <section
        style={{
          marginTop: 40,
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: 10,
          padding: 20,
        }}
      >
        <h2 style={{ margin: '0 0 14px', fontSize: 16, fontWeight: 600, color: '#1e293b' }}>
          Recent Campaigns & Deliveries
        </h2>
        {review && (
          <CommunicationsReviewDialog
            title={review.kind === 'campaign' ? 'Review campaign schedule' : 'Review test email'}
            confirmLabel={review.kind === 'campaign' ? 'Confirm schedule' : 'Confirm test email'}
            onCancel={() => setReview(null)}
            onConfirm={() => void confirmReview(review)}
            canConfirm={!review.paused && review.transport.mode !== 'disabled'}
          >
            <dl>
              <dt>Site</dt>
              <dd>{site?.name}</dd>
              <dt>Subject</dt>
              <dd>{String(review.frozen.subject)}</dd>
              <dt>From</dt>
              <dd>{review.transport.from || 'Not configured'}</dd>
              <dt>Delivery</dt>
              <dd>{audienceTransportLabel(review.transport)}</dd>
              {review.kind === 'test' ? (
                <>
                  <dt>Test recipient</dt>
                  <dd>{String(review.frozen.recipientEmail)}</dd>
                </>
              ) : (
                <>
                  <dt>Time</dt>
                  <dd>{review.scheduledFor && formatUtcSchedule(review.scheduledFor)}</dd>
                  <dt>Audience</dt>
                  <dd>
                    {review.segmentName}: {review.counts?.eligibleConsented} eligible
                  </dd>
                  <dt>Excluded</dt>
                  <dd>
                    {review.counts?.unconsentedOrPending} without consent,{' '}
                    {review.counts?.suppressed} suppressed, {review.counts?.duplicates} duplicates
                  </dd>
                </>
              )}
              <dt>Provider cost</dt>
              <dd>
                {review.transport.mode === 'live'
                  ? 'Unknown; check your provider plan'
                  : 'No external provider submission'}
              </dd>
            </dl>
            {review.paused && (
              <p role="status">
                Audience delivery is paused. Resume it in email operations before confirming.
              </p>
            )}
            {review.kind === 'campaign' && (
              <p>
                Confirming freezes the reviewed audience. Later opt-outs still block delivery.
                Scheduling is not delivery.
              </p>
            )}
          </CommunicationsReviewDialog>
        )}
        {campaigns.length === 0 ? (
          <p style={{ fontSize: 14, color: operatorPalette.light.muted }}>
            No campaigns found for this site yet.
          </p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table
              data-testid="recent-campaigns-table"
              style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}
            >
              <thead>
                <tr
                  style={{
                    borderBottom: '2px solid #f1f5f9',
                    textAlign: 'left',
                    color: operatorPalette.light.muted,
                  }}
                >
                  <th style={{ padding: '8px 10px' }}>Subject</th>
                  <th style={{ padding: '8px 10px' }}>Status</th>
                  <th style={{ padding: '8px 10px' }}>Kind</th>
                  <th style={{ padding: '8px 10px' }}>Scheduled For</th>
                  <th style={{ padding: '8px 10px' }}>Created</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((c) => (
                  <tr key={c.id} style={{ borderBottom: '1px solid #f8fafc' }}>
                    <td style={{ padding: '10px 10px', fontWeight: 600, color: '#0f172a' }}>
                      {c.subject}
                    </td>
                    <td style={{ padding: '10px 10px' }}>
                      <span
                        style={{
                          padding: '3px 8px',
                          borderRadius: 12,
                          fontSize: 11,
                          fontWeight: 700,
                          textTransform: 'uppercase',
                          background:
                            c.status === 'scheduled'
                              ? '#dcfce7'
                              : c.status === 'review'
                                ? '#fef3c7'
                                : '#f1f5f9',
                          color:
                            c.status === 'scheduled'
                              ? '#166534'
                              : c.status === 'review'
                                ? '#92400e'
                                : '#475569',
                        }}
                      >
                        {c.status}
                      </span>
                    </td>
                    <td style={{ padding: '10px 10px', color: operatorPalette.light.muted }}>
                      {c.kind}
                    </td>
                    <td style={{ padding: '10px 10px', color: operatorPalette.light.muted }}>
                      {c.scheduledFor ? formatUtcSchedule(c.scheduledFor) : '—'}
                    </td>
                    <td style={{ padding: '10px 10px', color: operatorPalette.light.muted }}>
                      {new Date(c.createdAt).toLocaleDateString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div style={{ marginTop: 24, paddingTop: 16, borderTop: '1px solid #f1f5f9' }}>
          <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 600 }}>
            Delivery Recovery / Retry
          </h3>
          <p style={{ margin: '0 0 10px', fontSize: 13, color: operatorPalette.light.muted }}>
            Inspect deliveries in{' '}
            <Link href="/admin/collections/email-deliveries" style={{ color: '#2563eb' }}>
              Email deliveries
            </Link>{' '}
            or retry a failed delivery ID directly:
          </p>
          <form onSubmit={handleRetryDelivery} style={{ display: 'flex', gap: 10, maxWidth: 500 }}>
            <input
              name="deliveryId"
              aria-label="Delivery ID to retry"
              placeholder="Delivery UUID..."
              value={retryDeliveryId}
              onChange={(e) => setRetryDeliveryId(e.target.value)}
              style={{
                flex: 1,
                minWidth: 0,
                boxSizing: 'border-box',
                padding: '7px 10px',
                borderRadius: 6,
                border: '1px solid #cbd5e1',
                fontSize: 13,
              }}
            />
            <button
              type="submit"
              style={{
                padding: '7px 14px',
                background: '#475569',
                color: '#ffffff',
                border: 'none',
                borderRadius: 6,
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              Retry Delivery
            </button>
          </form>
          {retryStatus && (
            <p role="status" style={{ margin: '8px 0 0', fontSize: 13, color: '#334155' }}>
              {retryStatus}
            </p>
          )}
        </div>
      </section>
    </main>
  )
}
