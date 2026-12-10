'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { createRequestSequencer } from './request-sequencer'

interface DashboardData {
  sourceFreshnessByCollection: Record<
    string,
    { recordsInWindow: number; latestTimestamp: string | null }
  >
  sourceStatus: Record<string, string>
  reportingDefinitions: Record<string, string>
  domainMetrics: {
    acquisition: Record<string, number>
    contentViews: Array<{ path: string; views: number }>
    audience: { newSubscribers: number; formSubmissions: number }
    community: { newPosts: number; newDiscussions: number }
    commerce: { createdOrders: number; paidOrders: number }
  }
  activeSiteId: string
  sites: Array<{ id: string; name: string }>
  dateWindow: { start: string; end: string }
  sourceFreshness: {
    lastEventReceivedAt: string | null
    freshnessMinutes: number | null
    status: 'healthy' | 'lagging' | 'inactive'
    rawEventsCount: number
    deduplicatedCount: number | null
    botFilteredCount: number | null
  }
  uncertaintyAndMissingData: {
    unconsentedTrafficEstimatePct: number
    unconsentedEventsCount: number
    missingUtmCount: number
    disclosureStatement: string
    suppressionExclusionsCount: number
  }
  privacyConsent: {
    totalRecords: number
    analyticsGrantedCount: number
    personalizationGrantedCount: number
    marketingGrantedCount: number
    withdrawalCount: number
    consentRatePct: number | null
  }
  coreMetrics: {
    pageViews: number
    uniqueVisitors: number
    totalEvents: number
  }
  financialSummary: Array<{
    currency: string
    grossFormatted: string
    feeFormatted: string
    netFormatted: string
    grossMinor: string
    reconciledMinor: string | null
    unreconciledMinor: string
    providerReportedMinor: string | null
    estimatedMinor: string
    orderCount: number
    reconciliationRatePct: number | null
  }>
  campaignFunnels: Array<{
    campaign: string
    uniqueVisitors: number
    conversionAmounts: Record<string, string>
    attribution: Array<{ source: string; firstTouch: string; lastNonDirect: string }>
    landings: number
    engagements: number
    conversions: number
    conversionRate: string
    disclosedLinksCount: number
    channelsBreakdown: Record<string, number>
    attributionSample?: {
      model: string
      attributedChannel: string
      confidence: string
      uncertaintyRating: string
      uncertaintyStatement: string
      touchpoints: Array<{
        eventId: string
        eventType: string
        occurredAt: string
        channel: string
        consentBasis: string
      }>
    } | null
  }>
  experiment: {
    definition: {
      id: string
      name: string
      description: string
      state: string
      configurationStatus: 'configured' | 'unconfigured' | 'unavailable'
      configurationIssue: string | null
      goalKey: string
      winnerDecision?: {
        selectedVariantId?: string
        reason?: string
        decidedAt?: string
        approvedBy?: unknown
      } | null
    }
    variantStats: Array<{
      id: string
      name: string
      isControl?: boolean
      allocation: number
      registeredComponent: string
      headline: string
      badge: string
      exposures: number
      conversions: number
    }>
    statisticalAnalysis: {
      controlId: string
      results: Array<{
        id: string
        exposures: number
        conversions: number
        conversionRate: number
        practicalEffect: number
        uncertainty95: number
        isControl?: boolean
      }>
      warnings: string[]
    }
    isWinnerApproved: boolean
  }
  inspectableEvents: Array<{
    id: string
    eventType: string
    occurredAt: string
    consentBasis: string
    channel: string
    campaign?: string
    path?: string
    anonymousIdMasked: string
    reconciledRecord: string
    trusted: boolean
  }>
  metricDictionary: Record<
    string,
    {
      key: string
      label: string
      grain: string
      formula: string
      source: string
      definition: string
      caveats: string[]
      uncertaintyDisclosure: string
    }
  >
  eventInventory: Array<{
    id: string
    name: string
    collection: string
    primaryGrain: string
    identityLinkage: string
    retentionDays: number | string
    suppressionBehavior: string
    reconciliationTarget: string
    canonicalCollections: string[]
    uncertaintyDisclosures: string[]
  }>
}

export function TelemetryCommandCenter() {
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<
    'funnels' | 'experiments' | 'financial' | 'dictionary' | 'events'
  >('funnels')
  const [selectedSite, setSelectedSite] = useState<string>('')
  const [dateRange, setDateRange] = useState<'24h' | '7d' | '30d' | '90d'>('30d')

  const [customStart, setCustomStart] = useState('')
  const [customEnd, setCustomEnd] = useState('')

  // Winner Approval Modal State
  const [winnerVariantId, setWinnerVariantId] = useState<string>('')
  const [approvalReason, setApprovalReason] = useState<string>('')
  const [overrideGuardrail, setOverrideGuardrail] = useState(false)
  const [approvingWinner, setApprovingWinner] = useState(false)
  const [approvalSuccess, setApprovalSuccess] = useState<string | null>(null)

  // PERF-08: the loader previously depended on `selectedSite` AND
  // set it from the first response (`activeSiteId`), so every first
  // load fetched the dashboard twice; it also had no ordering guard,
  // so rapid filter changes could resolve out of order. The site is
  // now an explicit parameter (state is display/action state only),
  // and loads are sequenced + aborted like the other centers.
  const dashboardSequencer = useRef(createRequestSequencer())
  const dashboardAbort = useRef<AbortController | null>(null)
  const selectedSiteRef = useRef(selectedSite)
  useEffect(() => {
    selectedSiteRef.current = selectedSite
  }, [selectedSite])

  const loadDashboard = useCallback(
    async (siteId: string) => {
      const sequence = dashboardSequencer.current.begin()
      dashboardAbort.current?.abort()
      const controller = new AbortController()
      dashboardAbort.current = controller
      setLoading(true)
      setError(null)
      try {
        const now = new Date()
        let startDays = 30
        if (dateRange === '24h') startDays = 1
        else if (dateRange === '7d') startDays = 7
        else if (dateRange === '90d') startDays = 90

        const startDate = new Date(now.getTime() - startDays * 86_400_000).toISOString()
        const queryParams = new URLSearchParams()
        if (siteId) queryParams.set('siteId', siteId)
        queryParams.set('startDate', customStart || startDate)
        queryParams.set('endDate', customEnd || now.toISOString())

        const res = await fetch(`/api/admin/telemetry/dashboard?${queryParams.toString()}`, {
          signal: controller.signal,
        })
        if (!res.ok) {
          const body = await res.json().catch(() => ({}))
          throw new Error(body.error ?? `Dashboard error ${res.status}`)
        }
        const json: DashboardData = await res.json()
        if (!dashboardSequencer.current.isLatest(sequence)) return
        setData(json)
        if (!siteId && json.activeSiteId) {
          setSelectedSite(json.activeSiteId)
        }
        if (json.experiment?.variantStats?.[0]) {
          setWinnerVariantId(json.experiment.variantStats[0].id)
        }
      } catch (err) {
        if (controller.signal.aborted || !dashboardSequencer.current.isLatest(sequence)) return
        setData(null)
        setError(err instanceof Error ? err.message : 'Failed to load telemetry dashboard')
      } finally {
        if (dashboardSequencer.current.isLatest(sequence)) setLoading(false)
      }
    },
    [dateRange, customStart, customEnd],
  )

  useEffect(() => {
    void loadDashboard(selectedSiteRef.current)
  }, [loadDashboard])

  // PERF-08: the always-rendered definitions section stringified
  // whole payload objects on every render (including keystrokes in
  // unrelated tabs' inputs). The texts depend only on `data`, so
  // they are computed once per load.
  const definitionTexts = useMemo(
    () =>
      data
        ? {
            freshness: JSON.stringify(data.sourceFreshnessByCollection),
            acquisition: JSON.stringify(data.domainMetrics.acquisition),
            sourceStatus: JSON.stringify(data.sourceStatus),
            contentViews: data.domainMetrics.contentViews.length
              ? JSON.stringify(data.domainMetrics.contentViews)
              : null,
          }
        : null,
    [data],
  )

  const handleLifecycle = async (action: 'pause' | 'stop') => {
    if (!data || !approvalReason.trim()) return
    setApprovingWinner(true)
    setApprovalSuccess(null)
    try {
      const res = await fetch('/api/admin/telemetry/experiment/winner', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action,
          experimentId: data.experiment.definition.id,
          reason: approvalReason.trim(),
          siteId: selectedSite,
        }),
      })
      const result = await res.json()
      if (!res.ok) throw new Error(result.error ?? `Failed to ${action} experiment`)
      setApprovalSuccess(
        action === 'pause'
          ? 'Experiment paused; the decision and analysis snapshot were recorded.'
          : 'Experiment stopped; the decision and analysis snapshot were recorded.',
      )
      setApprovalReason('')
      await loadDashboard(selectedSite)
    } catch (err) {
      setError(err instanceof Error ? err.message : `Error recording ${action}`)
    } finally {
      setApprovingWinner(false)
    }
  }

  const handleApproveWinner = async (e: React.FormEvent, rollback = false) => {
    e.preventDefault()
    if (!data || !winnerVariantId || !approvalReason.trim()) return
    setApprovingWinner(true)
    setApprovalSuccess(null)
    try {
      const res = await fetch('/api/admin/telemetry/experiment/winner', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: rollback ? 'rollback' : 'approve',
          experimentId: data.experiment.definition.id,
          selectedVariantId: winnerVariantId,
          reason: approvalReason.trim(),
          siteId: selectedSite,
          overrideGuardrail: rollback ? undefined : overrideGuardrail,
        }),
      })
      const result = await res.json()
      if (!res.ok) {
        throw new Error(result.error ?? 'Failed to approve winner')
      }
      setApprovalSuccess(
        rollback
          ? 'Winner rolled back; control restored and experiment paused.'
          : 'Human winner approval recorded.',
      )
      setApprovalReason('')
      await loadDashboard(selectedSite)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error approving winner')
    } finally {
      setApprovingWinner(false)
    }
  }

  if (loading && !data) {
    return (
      <main className="p-8 max-w-7xl mx-auto">
        <h1 className="text-2xl font-bold mb-4">Telemetry & Experiments Command Center</h1>
        <div className="rounded-xl border border-stone-200 bg-white p-12 text-center animate-pulse dark:border-stone-800 dark:bg-stone-900">
          <p className="text-sm text-stone-500">Loading server telemetry & experiment evidence…</p>
        </div>
      </main>
    )
  }

  if (error && !data) {
    return (
      <main className="p-8 max-w-7xl mx-auto">
        <h1 className="text-2xl font-bold mb-4">Telemetry & Experiments Command Center</h1>
        <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
          <p className="font-semibold">Unable to load telemetry dashboard</p>
          <p className="text-sm mt-1">{error}</p>
          <button
            onClick={() => {
              setCustomStart('')
              setCustomEnd('')
              setSelectedSite('')
              void loadDashboard('')
            }}
          >
            Reset filters
          </button>
          <button
            onClick={() => void loadDashboard(selectedSite)}
            className="mt-4 rounded bg-red-700 px-4 py-2 text-xs font-semibold text-white hover:bg-red-600"
          >
            Retry
          </button>
        </div>
      </main>
    )
  }

  if (!data) return null

  const {
    sourceFreshness,
    uncertaintyAndMissingData,
    privacyConsent,
    financialSummary,
    campaignFunnels,
    experiment,
    inspectableEvents,
    metricDictionary,
    eventInventory,
  } = data

  const statusColor =
    sourceFreshness.status === 'healthy'
      ? 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950 dark:text-emerald-300 dark:border-emerald-800'
      : sourceFreshness.status === 'lagging'
        ? 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800'
        : 'bg-stone-100 text-stone-700 border-stone-300 dark:bg-stone-800 dark:text-stone-300 dark:border-stone-700'

  return (
    <main className="p-6 md:p-8 max-w-7xl mx-auto space-y-6 font-sans">
      {/* 1. Header & Global Filters */}
      <header className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 border-b border-stone-200 pb-6 dark:border-stone-800">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl md:text-3xl font-black tracking-tight text-stone-900 dark:text-white">
              Telemetry & Experiments
            </h1>
            <span
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wider border ${statusColor}`}
            >
              ● {sourceFreshness.status}
            </span>
          </div>
          <p className="text-sm text-stone-500 dark:text-stone-400 mt-1">
            Auditable first-party event streams, consent-governed funnels, deterministic
            experiments, and currency-separated financial views.
          </p>
        </div>

        {/* Global Controls */}
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={selectedSite}
            onChange={(e) => {
              setSelectedSite(e.target.value)
              void loadDashboard(e.target.value)
            }}
            aria-label="Select Site"
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-700 shadow-sm dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
          >
            {data.sites.map((s) => (
              <option key={s.id} value={s.id}>
                Site: {s.name}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded-lg border border-stone-300 bg-white p-0.5 text-xs dark:border-stone-700 dark:bg-stone-800">
            {(['24h', '7d', '30d', '90d'] as const).map((r) => (
              <button
                key={r}
                onClick={() => setDateRange(r)}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  dateRange === r
                    ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900'
                    : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-white'
                }`}
              >
                {r.toUpperCase()}
              </button>
            ))}
          </div>

          <button
            onClick={() => void loadDashboard(selectedSite)}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 shadow-sm hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700"
          >
            Refresh Server Truth
          </button>
        </div>
      </header>

      {/* 2. Source Freshness & Operational Health Bar */}
      <section className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
        <div className="rounded-xl border border-stone-200 bg-white p-3.5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
          <p className="text-[11px] font-semibold uppercase text-stone-400">Freshness</p>
          <p className="text-lg font-bold text-stone-900 dark:text-white mt-0.5">
            {sourceFreshness.freshnessMinutes !== null
              ? `${sourceFreshness.freshnessMinutes}m ago`
              : 'No events'}
          </p>
          <p className="text-[10px] text-stone-500 truncate">
            {sourceFreshness.lastEventReceivedAt
              ? new Date(sourceFreshness.lastEventReceivedAt).toLocaleTimeString()
              : 'N/A'}
          </p>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-3.5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
          <p className="text-[11px] font-semibold uppercase text-stone-400">Consented Events</p>
          <p className="text-lg font-bold text-stone-900 dark:text-white mt-0.5">
            {sourceFreshness.rawEventsCount.toLocaleString()}
          </p>
          <p className="text-[10px] text-stone-500">In window</p>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-3.5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
          <p className="text-[11px] font-semibold uppercase text-stone-400">Deduped Replays</p>
          <p className="text-lg font-bold text-stone-900 dark:text-white mt-0.5">
            {sourceFreshness.deduplicatedCount?.toLocaleString() ?? 'Unknown'}
          </p>
          <p className="text-[10px] text-emerald-600 dark:text-emerald-400">
            Rejected request counts are not retained
          </p>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-3.5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
          <p className="text-[11px] font-semibold uppercase text-stone-400">
            Bot / Crawler Filtered
          </p>
          <p className="text-lg font-bold text-stone-900 dark:text-white mt-0.5">
            {sourceFreshness.botFilteredCount?.toLocaleString() ?? 'Unknown'}
          </p>
          <p className="text-[10px] text-stone-500">UA & header isolated</p>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-3.5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
          <p className="text-[11px] font-semibold uppercase text-stone-400">
            Consent Record Grant Rate
          </p>
          <p className="text-lg font-bold text-stone-900 dark:text-white mt-0.5">
            {privacyConsent.consentRatePct === null
              ? 'No consent records'
              : `${privacyConsent.consentRatePct}%`}
          </p>
          <p className="text-[10px] text-stone-500">{privacyConsent.withdrawalCount} withdrawals</p>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-3.5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
          <p className="text-[11px] font-semibold uppercase text-stone-400">
            Email Suppression Records
          </p>
          <p className="text-lg font-bold text-stone-900 dark:text-white mt-0.5">
            {uncertaintyAndMissingData.suppressionExclusionsCount}
          </p>
          <p className="text-[10px] text-indigo-600 dark:text-indigo-400">
            Separate from anonymous consent subjects
          </p>
        </div>
      </section>

      {/* 3. Uncertainty & Missing Data Banner */}
      <section
        role="region"
        aria-label="Uncertainty and Missing Data Disclosure"
        className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900/60 dark:bg-amber-950/30"
      >
        <div className="flex items-start gap-3">
          <span className="text-amber-600 dark:text-amber-400 text-lg font-bold">ℹ</span>
          <div className="text-xs text-amber-900 dark:text-amber-200 space-y-1">
            <p className="font-semibold text-sm">
              Uncertainty & Privacy Statement: Complete Attribution Without False Certainty
            </p>
            <p>{uncertaintyAndMissingData.disclosureStatement}</p>
            <p className="text-amber-800 dark:text-amber-300">
              <strong>Missing data status:</strong>{' '}
              {uncertaintyAndMissingData.unconsentedEventsCount} unconsented interactions and{' '}
              {uncertaintyAndMissingData.missingUtmCount} direct landings lack attribution
              parameters. Conversions without cryptographic consent linkage are explicitly
              classified as <em>unattributed (consent absent)</em> rather than miscredited.
            </p>
          </div>
        </div>
      </section>

      {/* 4. Tab Navigation */}
      <nav
        aria-label="Dashboard views"
        className="flex border-b border-stone-200 dark:border-stone-800 gap-6"
      >
        <button
          onClick={() => setActiveTab('funnels')}
          className={`pb-3 text-sm font-semibold border-b-2 transition ${
            activeTab === 'funnels'
              ? 'border-red-600 text-red-600 dark:border-red-400 dark:text-red-400'
              : 'border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200'
          }`}
        >
          Campaign Funnels & Attribution
        </button>

        <button
          onClick={() => setActiveTab('experiments')}
          className={`pb-3 text-sm font-semibold border-b-2 transition ${
            activeTab === 'experiments'
              ? 'border-red-600 text-red-600 dark:border-red-400 dark:text-red-400'
              : 'border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200'
          }`}
        >
          Public Experiment & Winner Approval
        </button>

        <button
          onClick={() => setActiveTab('financial')}
          className={`pb-3 text-sm font-semibold border-b-2 transition ${
            activeTab === 'financial'
              ? 'border-red-600 text-red-600 dark:border-red-400 dark:text-red-400'
              : 'border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200'
          }`}
        >
          Currency-Separated Financial Views
        </button>

        <button
          onClick={() => setActiveTab('events')}
          className={`pb-3 text-sm font-semibold border-b-2 transition ${
            activeTab === 'events'
              ? 'border-red-600 text-red-600 dark:border-red-400 dark:text-red-400'
              : 'border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200'
          }`}
        >
          Inspectable Source Events ({inspectableEvents.length})
        </button>

        <button
          onClick={() => setActiveTab('dictionary')}
          className={`pb-3 text-sm font-semibold border-b-2 transition ${
            activeTab === 'dictionary'
              ? 'border-red-600 text-red-600 dark:border-red-400 dark:text-red-400'
              : 'border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200'
          }`}
        >
          Metric Dictionary & Inventory
        </button>
      </nav>

      {/* 5. Tab Content */}

      {/* TAB 1: CAMPAIGN FUNNELS & ATTRIBUTION */}
      <section aria-label="Reporting definitions" className="my-4 rounded border p-4 text-sm">
        <h2>Metric definitions and coverage</h2>
        <p>Source timestamps in selected window: {definitionTexts?.freshness}</p>
        <p>Observed acquisition page views by source: {definitionTexts?.acquisition}</p>
        <p>Source availability: {definitionTexts?.sourceStatus}</p>
        <label>
          Start instant (ISO with timezone)
          <input
            aria-label="Start instant (ISO with timezone)"
            defaultValue={customStart}
            onBlur={(e) => setCustomStart(e.target.value)}
            placeholder="2026-11-01T00:00:00-05:00"
          />
        </label>
        <label>
          End instant, exclusive (ISO with timezone)
          <input
            aria-label="End instant, exclusive (ISO with timezone)"
            defaultValue={customEnd}
            onBlur={(e) => setCustomEnd(e.target.value)}
            placeholder="2026-11-02T00:00:00-06:00"
          />
        </label>
        <p>
          Selected UTC window: {data.dateWindow.start} to {data.dateWindow.end} (end exclusive).
        </p>
        {!data.campaignFunnels.length && (
          <p>No eligible campaign landings or linked conversions in this window.</p>
        )}
        {Object.entries(data.reportingDefinitions).map(([key, value]) => (
          <p key={key}>
            <strong>{key}: </strong>
            {value}
          </p>
        ))}
        <p>
          Audience: {data.domainMetrics.audience.newSubscribers} new subscribers;{' '}
          {data.domainMetrics.audience.formSubmissions} form submissions. Community:{' '}
          {data.domainMetrics.community.newPosts} new posts,{' '}
          {data.domainMetrics.community.newDiscussions} new discussions. Commerce:{' '}
          {data.domainMetrics.commerce.createdOrders} created orders,{' '}
          {data.domainMetrics.commerce.paidOrders} paid orders.
        </p>
        <p>Content views: {definitionTexts?.contentViews ?? 'No eligible content observations.'}</p>
        {!data.financialSummary.length && (
          <p>No eligible paid orders in this window. Fees and net settlement unknown.</p>
        )}
      </section>
      {activeTab === 'funnels' && (
        <div className="space-y-6">
          {campaignFunnels.map((funnel) => (
            <div
              key={funnel.campaign}
              className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm dark:border-stone-800 dark:bg-stone-900"
            >
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-100 pb-4 dark:border-stone-800">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-mono font-bold text-red-800 dark:bg-red-950 dark:text-red-300">
                      Campaign
                    </span>
                    <h2 className="text-xl font-bold text-stone-900 dark:text-white">
                      {funnel.campaign}
                    </h2>
                  </div>
                  <p className="text-xs text-stone-500 mt-1">
                    End-to-end disclosed link touchpoints, reader engagement, and canonical
                    conversion attribution.
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-xs font-semibold text-stone-400 uppercase">Conversion Rate</p>
                  <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400">
                    {funnel.conversionRate}%
                  </p>
                </div>
              </div>

              {/* 3-Step Funnel Pipeline. RC4-08: no impression source exists,
                  so the landing is step 1 — the previous layout duplicated the
                  landing count as a fabricated first stage. */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-6">
                <div className="rounded-xl border border-stone-100 bg-stone-50/70 p-4 dark:border-stone-800 dark:bg-stone-800/40">
                  <div className="flex items-center justify-between text-xs text-stone-400 font-semibold mb-1">
                    <span>STEP 1</span>
                    <span>100%</span>
                  </div>
                  <p className="font-bold text-stone-900 dark:text-white">Consented Landings</p>
                  <p className="text-2xl font-extrabold text-stone-900 dark:text-white mt-2">
                    {funnel.landings}
                  </p>
                  <p className="text-[11px] text-stone-500 mt-1">
                    Consented page views carrying campaign labels, with active analytics consent
                  </p>
                </div>

                <div className="rounded-xl border border-stone-100 bg-stone-50/70 p-4 dark:border-stone-800 dark:bg-stone-800/40">
                  <div className="flex items-center justify-between text-xs text-stone-400 font-semibold mb-1">
                    <span>STEP 2</span>
                    <span>
                      {Math.round((funnel.engagements / Math.max(1, funnel.landings)) * 100)}%
                    </span>
                  </div>
                  <p className="font-bold text-stone-900 dark:text-white">Engagement Events</p>
                  <p className="text-2xl font-extrabold text-stone-900 dark:text-white mt-2">
                    {funnel.engagements}
                  </p>
                  <p className="text-[11px] text-stone-500 mt-1">
                    Observed read-depth or internal navigation events
                  </p>
                </div>

                <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                  <div className="flex items-center justify-between text-xs text-emerald-700 dark:text-emerald-400 font-semibold mb-1">
                    <span>STEP 3</span>
                    <span>{funnel.conversionRate}%</span>
                  </div>
                  <p className="font-bold text-emerald-950 dark:text-emerald-200">
                    Goal Conversions
                  </p>
                  <p className="text-2xl font-extrabold text-emerald-700 dark:text-emerald-300 mt-2">
                    {funnel.conversions}
                  </p>
                  <p className="text-[11px] text-emerald-800 dark:text-emerald-400 mt-1">
                    Canonical consent-linked forms and observed paid orders
                  </p>
                </div>
              </div>

              <div className="mt-4 text-sm">
                <p>
                  {funnel.uniqueVisitors} distinct consent subjects; conversion amounts by currency
                  (minor units): {JSON.stringify(funnel.conversionAmounts)}
                </p>
                <p>
                  Observed first-touch / last non-direct comparison:{' '}
                  {funnel.attribution.length
                    ? JSON.stringify(funnel.attribution)
                    : 'No verified conversion linkage.'}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 2: PUBLIC EXPERIMENT & HUMAN WINNER APPROVAL */}
      {activeTab === 'experiments' && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm dark:border-stone-800 dark:bg-stone-900">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-100 pb-4 dark:border-stone-800">
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      experiment.isWinnerApproved
                        ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'
                        : 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-300'
                    }`}
                  >
                    {experiment.isWinnerApproved
                      ? '★ WINNER SELECTED'
                      : experiment.definition.configurationStatus !== 'configured'
                        ? experiment.definition.configurationStatus.toUpperCase()
                        : !experiment.variantStats.some((variant) => variant.exposures > 0)
                          ? 'CONFIGURED: NO PUBLIC EXPOSURES'
                          : !experiment.variantStats.some((variant) => variant.conversions > 0)
                            ? 'EXPOSED: NO CONVERSIONS'
                            : `MEASURED: ${experiment.definition.state.toUpperCase()}`}
                  </span>
                  <h2 className="text-xl font-bold text-stone-900 dark:text-white">
                    {experiment.definition.name}
                  </h2>
                </div>
                <p className="text-xs text-stone-500 mt-1">
                  Goal:{' '}
                  <code className="font-mono text-red-600 dark:text-red-400">
                    {experiment.definition.goalKey}
                  </code>{' '}
                  | Experiment ID: <code>{experiment.definition.id}</code>
                </p>
                <p className="text-xs text-stone-600 dark:text-stone-300 mt-1">
                  {experiment.definition.description}
                </p>
              </div>

              {experiment.definition.configurationStatus !== 'configured' && (
                <p role="status" className="mt-4 text-sm text-stone-600 dark:text-stone-300">
                  {experiment.definition.configurationIssue} The variants below are a template
                  preview; no experiment is running.
                </p>
              )}
              {experiment.definition.winnerDecision && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs dark:border-amber-900 dark:bg-amber-950/40">
                  <p className="font-bold text-amber-900 dark:text-amber-200">
                    Permanent Winner Deployed
                  </p>
                  <p className="text-amber-800 dark:text-amber-300">
                    Variant: <code>{experiment.definition.winnerDecision.selectedVariantId}</code>
                  </p>
                  <p className="text-[11px] text-amber-700 dark:text-amber-400 italic mt-0.5">
                    "{experiment.definition.winnerDecision.reason}"
                  </p>
                </div>
              )}
            </div>

            {/* Variant Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6">
              {experiment.variantStats.map((variant) => {
                const analysisResult = experiment.statisticalAnalysis.results.find(
                  (r) => r.id === variant.id,
                )
                const isWinner =
                  experiment.definition.winnerDecision?.selectedVariantId === variant.id

                return (
                  <div
                    key={variant.id}
                    className={`rounded-xl border p-5 transition ${
                      isWinner
                        ? 'border-amber-400 bg-amber-50/40 dark:border-amber-600 dark:bg-amber-950/20'
                        : variant.isControl
                          ? 'border-blue-200 bg-blue-50/30 dark:border-blue-900/40 dark:bg-blue-950/10'
                          : 'border-emerald-200 bg-emerald-50/30 dark:border-emerald-900/40 dark:bg-emerald-950/10'
                    }`}
                  >
                    <div className="flex items-center justify-between border-b border-stone-200/50 pb-3 dark:border-stone-800">
                      <div>
                        <span className="text-xs font-mono font-semibold uppercase text-stone-400">
                          {variant.isControl ? 'Control Baseline' : 'Treatment Variant'} (
                          {variant.allocation}%)
                        </span>
                        <h3 className="text-lg font-bold text-stone-900 dark:text-white">
                          {variant.name}
                        </h3>
                      </div>
                      <span className="rounded bg-stone-100 px-2 py-0.5 text-xs font-mono dark:bg-stone-800">
                        {variant.registeredComponent}
                      </span>
                    </div>

                    <div className="mt-4 space-y-1 text-xs text-stone-600 dark:text-stone-300">
                      <p>
                        <strong>Headline:</strong> "{variant.headline}"
                      </p>
                    </div>

                    <div className="grid grid-cols-3 gap-2 mt-4 pt-4 border-t border-stone-200/40 dark:border-stone-800 text-center">
                      <div>
                        <p className="text-[10px] uppercase font-bold text-stone-400">Exposures</p>
                        <p className="text-xl font-black text-stone-900 dark:text-white">
                          {variant.exposures}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase font-bold text-stone-400">
                          Conversions
                        </p>
                        <p className="text-xl font-black text-stone-900 dark:text-white">
                          {variant.conversions}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase font-bold text-stone-400">CR (%)</p>
                        <p className="text-xl font-black text-emerald-600 dark:text-emerald-400">
                          {analysisResult
                            ? (analysisResult.conversionRate * 100).toFixed(1)
                            : '0.0'}
                          %
                        </p>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Statistical Rigor & Guardrails */}
            <div className="mt-6 rounded-xl border border-stone-200 bg-stone-50 p-4 dark:border-stone-800 dark:bg-stone-800/40">
              <h4 className="text-xs font-bold uppercase tracking-wider text-stone-500 mb-2">
                Effect Sizes & Uncertainty Intervals (no significance test is run)
              </h4>
              <div className="mb-3 space-y-1 text-xs text-stone-600 dark:text-stone-300">
                {experiment.statisticalAnalysis.results.map((result) => (
                  <p key={result.id}>
                    <strong>{result.id}</strong>: conversion rate{' '}
                    {(result.conversionRate * 100).toFixed(1)}% · effect vs control{' '}
                    {result.practicalEffect >= 0 ? '+' : ''}
                    {(result.practicalEffect * 100).toFixed(1)} pts ±{' '}
                    {(result.uncertainty95 * 100).toFixed(1)} (95% interval)
                  </p>
                ))}
              </div>
              {experiment.statisticalAnalysis.warnings.length > 0 ? (
                <div className="rounded-lg bg-amber-50 p-3 border border-amber-200 text-xs text-amber-900 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-200">
                  <p className="font-bold">⚠️ Statistical Guardrail Warning:</p>
                  <ul className="list-disc list-inside mt-1 space-y-0.5">
                    {experiment.statisticalAnalysis.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-xs text-stone-600 dark:text-stone-300">
                  Review effect size and uncertainty before selection. Human approval remains
                  required.
                </p>
              )}
            </div>

            <p>
              <Link href="/admin/collections/experiments/create">Create experiment</Link> ?{' '}
              <Link href="/admin/collections/experiment-variants">Configure variants</Link>
            </p>
            <p>
              Use the homepage experiment name shown above, select a published conversion form, and
              configure two registered variants totaling 100 percent with one control. Configuration
              alone is not evidence of public exposure.
            </p>
            {experiment.isWinnerApproved && (
              <form onSubmit={(event) => void handleApproveWinner(event, true)}>
                <label>
                  Rollback reason
                  <textarea
                    required
                    value={approvalReason}
                    onChange={(event) => setApprovalReason(event.target.value)}
                  />
                </label>
                <button disabled={approvingWinner || !approvalReason.trim()} type="submit">
                  Roll back winner to control
                </button>
              </form>
            )}
            {/* Human Winner Approval Workflow */}
            {!experiment.isWinnerApproved &&
              experiment.definition.configurationStatus === 'configured' &&
              ['running', 'paused', 'stopped', 'inconclusive'].includes(
                experiment.definition.state,
              ) && (
                <div className="mt-6 rounded-xl border border-stone-300 bg-white p-6 shadow-sm dark:border-stone-700 dark:bg-stone-900">
                  <h4 className="text-base font-bold text-stone-900 dark:text-white">
                    Human Winner Approval Workflow
                  </h4>
                  <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
                    In strict conformance with experimentation ethics, algorithms never
                    automatically deploy winners. A human operator must review statistical evidence,
                    select the variant, and record a documented rationale.
                  </p>

                  {approvalSuccess && (
                    <div className="mt-4 rounded-lg bg-emerald-50 p-3 text-xs text-emerald-900 border border-emerald-200 dark:bg-emerald-950 dark:text-emerald-200">
                      {approvalSuccess}
                    </div>
                  )}

                  <form onSubmit={handleApproveWinner} className="mt-4 space-y-4">
                    <div>
                      <label className="block text-xs font-bold uppercase text-stone-700 dark:text-stone-300 mb-1">
                        Winning Variant
                      </label>
                      <select
                        value={winnerVariantId}
                        onChange={(e) => setWinnerVariantId(e.target.value)}
                        className="w-full max-w-md rounded-lg border border-stone-300 bg-white p-2 text-sm text-stone-900 dark:border-stone-700 dark:bg-stone-800 dark:text-white"
                      >
                        {experiment.variantStats.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name} ({v.id})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-bold uppercase text-stone-700 dark:text-stone-300 mb-1">
                        Documented Reason & Evidence Rationale (Mandatory)
                      </label>
                      <textarea
                        required
                        value={approvalReason}
                        onChange={(e) => setApprovalReason(e.target.value)}
                        rows={3}
                        placeholder="e.g., Evaluated 30-day trial. Variant demonstrates superior conversion without harming reader retention."
                        className="w-full rounded-lg border border-stone-300 bg-white p-2.5 text-xs text-stone-900 dark:border-stone-700 dark:bg-stone-800 dark:text-white"
                      />
                    </div>

                    <label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
                      <input
                        type="checkbox"
                        checked={overrideGuardrail}
                        onChange={(event) => setOverrideGuardrail(event.target.checked)}
                      />
                      Override the statistical guardrail (recorded in the decision analysis
                      snapshot)
                    </label>

                    <button
                      type="submit"
                      disabled={approvingWinner || !approvalReason.trim()}
                      className="rounded-lg bg-stone-900 px-5 py-2 text-xs font-bold text-white shadow hover:bg-stone-800 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-white"
                    >
                      {approvingWinner ? 'Recording Audit Approval…' : 'Approve Winner'}
                    </button>
                  </form>

                  {['running', 'paused'].includes(experiment.definition.state) && (
                    <div className="mt-4 flex gap-2">
                      <button
                        type="button"
                        disabled={approvingWinner || !approvalReason.trim()}
                        onClick={() => void handleLifecycle('pause')}
                        className="rounded-lg border px-4 py-2 text-xs font-bold disabled:opacity-50"
                      >
                        Pause experiment (audited)
                      </button>
                      <button
                        type="button"
                        disabled={approvingWinner || !approvalReason.trim()}
                        onClick={() => void handleLifecycle('stop')}
                        className="rounded-lg border px-4 py-2 text-xs font-bold disabled:opacity-50"
                      >
                        Stop experiment (audited)
                      </button>
                    </div>
                  )}
                </div>
              )}
          </div>
        </div>
      )}

      {/* TAB 3: CURRENCY-SEPARATED FINANCIAL VIEWS */}
      {activeTab === 'financial' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-4 text-xs text-blue-900 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-200">
            <p className="font-bold">Monetary Separation Integrity Principle</p>
            <p className="mt-0.5">
              Distinct currencies (USD, EUR, GBP, etc.) are strictly segregated and NEVER combined
              into synthetic sums. Minor units (cents/pence) are preserved to guarantee
              reconciliation accuracy.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {financialSummary.map((item) => (
              <div
                key={item.currency}
                className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm dark:border-stone-800 dark:bg-stone-900"
              >
                <div className="flex items-center justify-between border-b border-stone-100 pb-3 dark:border-stone-800">
                  <span className="rounded bg-stone-100 px-2 py-0.5 text-xs font-mono font-bold dark:bg-stone-800">
                    {item.currency}
                  </span>
                  <span className="text-xs text-stone-500">{item.orderCount} Paid Orders</span>
                </div>

                <div className="mt-4 space-y-3">
                  <div>
                    <p className="text-xs font-semibold text-stone-400">Gross Processed Volume</p>
                    <p className="text-3xl font-black text-stone-900 dark:text-white">
                      {item.grossFormatted} {item.currency}
                    </p>
                    <p className="text-[10px] text-stone-400 font-mono">
                      {item.grossMinor} minor units
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-3 border-t border-stone-100 dark:border-stone-800 text-xs">
                    <div>
                      <p className="text-stone-400">Processing Fees</p>
                      <p className="font-bold text-stone-700 dark:text-stone-300">
                        {item.feeFormatted}
                      </p>
                    </div>
                    <div>
                      <p className="text-stone-400">Net Settlement (Unknown)</p>
                      <p className="font-bold text-emerald-600 dark:text-emerald-400">
                        {item.netFormatted}
                      </p>
                    </div>
                  </div>

                  <div className="rounded-lg bg-stone-50 p-2.5 text-[11px] space-y-1 dark:bg-stone-800/50">
                    <p className="font-bold text-stone-700 dark:text-stone-300">
                      Reconciliation Status
                    </p>
                    <div className="flex justify-between">
                      <span className="text-stone-500">Reconciled Canonical:</span>
                      <span className="font-mono text-emerald-600">
                        {item.reconciledMinor ?? 'Not measured — no provider report compared'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-stone-500">Unreconciled / Discrepancy:</span>
                      <span className="font-mono text-stone-600">{item.unreconciledMinor}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-stone-500">Estimated Affiliate:</span>
                      <span className="font-mono text-stone-600">{item.estimatedMinor}</span>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: INSPECTABLE SOURCE EVENTS */}
      {activeTab === 'events' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-stone-200 bg-white p-4 shadow-sm dark:border-stone-800 dark:bg-stone-900">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-bold text-stone-900 dark:text-white">
                  Inspectable Event Stream (Raw Grain)
                </h3>
                <p className="text-xs text-stone-500">
                  Every metric traces directly to an immutable source record in the PostgreSQL
                  ledger.
                </p>
              </div>
              <span className="rounded bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                Current-consent filtering active
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50/50 font-semibold text-stone-500 dark:border-stone-800 dark:bg-stone-800/50">
                    <th className="p-2.5">Event ID</th>
                    <th className="p-2.5">Type</th>
                    <th className="p-2.5">Timestamp</th>
                    <th className="p-2.5">Consent Basis</th>
                    <th className="p-2.5">Channel / UTM</th>
                    <th className="p-2.5">Visitor (Masked)</th>
                    <th className="p-2.5">Reconciled Target</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 dark:divide-stone-800 font-mono text-[11px]">
                  {inspectableEvents.map((e) => (
                    <tr key={e.id} className="hover:bg-stone-50/60 dark:hover:bg-stone-800/40">
                      <td className="p-2.5 text-stone-700 dark:text-stone-300">
                        {e.id.slice(0, 16)}…
                      </td>
                      <td className="p-2.5">
                        <span className="rounded bg-stone-100 px-1.5 py-0.5 text-stone-800 dark:bg-stone-800 dark:text-stone-200">
                          {e.eventType}
                        </span>
                      </td>
                      <td className="p-2.5 text-stone-500">
                        {new Date(e.occurredAt).toLocaleString()}
                      </td>
                      <td className="p-2.5">
                        <span
                          className={`rounded px-1.5 py-0.5 ${
                            e.consentBasis === 'analytics-consent'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                              : 'bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300'
                          }`}
                        >
                          {e.consentBasis}
                        </span>
                      </td>
                      <td className="p-2.5 text-stone-600 dark:text-stone-400">
                        {e.campaign ? `${e.channel} (${e.campaign})` : e.channel}
                      </td>
                      <td className="p-2.5">
                        <span
                          className={
                            e.anonymousIdMasked.includes('SUPPRESSED')
                              ? 'font-bold text-red-600 dark:text-red-400'
                              : 'text-stone-600 dark:text-stone-400'
                          }
                        >
                          {e.anonymousIdMasked}
                        </span>
                      </td>
                      <td className="p-2.5 text-stone-500 truncate max-w-[200px]">
                        {e.reconciledRecord}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: METRIC DICTIONARY & EVENT INVENTORY */}
      {activeTab === 'dictionary' && (
        <div className="space-y-6">
          {/* Formal Event Inventory */}
          <div className="rounded-xl border border-stone-200 bg-white p-6 shadow-sm dark:border-stone-800 dark:bg-stone-900">
            <h3 className="text-base font-bold text-stone-900 dark:text-white mb-1">
              Event Sources & Storage Grain Inventory
            </h3>
            <p className="text-xs text-stone-500 mb-4">
              Formal inventory of event sources, retention schedules, identity models, and canonical
              reconciliation boundaries.
            </p>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50/50 font-semibold text-stone-500 dark:border-stone-800 dark:bg-stone-800/50">
                    <th className="p-2.5">Source Name</th>
                    <th className="p-2.5">Collection</th>
                    <th className="p-2.5">Primary Grain</th>
                    <th className="p-2.5">Identity Linkage</th>
                    <th className="p-2.5">Retention</th>
                    <th className="p-2.5">Canonical Target</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
                  {eventInventory.map((item) => (
                    <tr key={item.id} className="hover:bg-stone-50/50 dark:hover:bg-stone-800/30">
                      <td className="p-2.5 font-semibold text-stone-900 dark:text-white">
                        {item.name}
                      </td>
                      <td className="p-2.5 font-mono text-stone-600 dark:text-stone-300">
                        {item.collection}
                      </td>
                      <td className="p-2.5 text-stone-600 dark:text-stone-400">
                        {item.primaryGrain}
                      </td>
                      <td className="p-2.5 text-stone-600 dark:text-stone-400">
                        {item.identityLinkage}
                      </td>
                      <td className="p-2.5 font-mono">
                        {typeof item.retentionDays === 'number'
                          ? `${item.retentionDays}d`
                          : item.retentionDays}
                      </td>
                      <td className="p-2.5 text-stone-600 dark:text-stone-400">
                        {item.reconciliationTarget}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Metric Dictionary */}
          <div className="rounded-xl border border-stone-200 bg-white p-6 shadow-sm dark:border-stone-800 dark:bg-stone-900">
            <h3 className="text-base font-bold text-stone-900 dark:text-white mb-1">
              Operator Metric Dictionary & Formal Definitions
            </h3>
            <p className="text-xs text-stone-500 mb-4">
              Precise mathematical formulas, data sources, and uncertainty disclosures for every
              dashboard metric.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {Object.values(metricDictionary).map((m) => (
                <div
                  key={m.key}
                  className="rounded-lg border border-stone-100 bg-stone-50/50 p-4 text-xs dark:border-stone-800 dark:bg-stone-800/40"
                >
                  <p className="font-bold text-sm text-stone-900 dark:text-white">{m.label}</p>
                  <p className="text-stone-600 dark:text-stone-300 mt-1">{m.definition}</p>
                  <div className="mt-2 space-y-1 text-[11px]">
                    <p>
                      <strong>Formula:</strong>{' '}
                      <code className="font-mono text-red-600 dark:text-red-400">{m.formula}</code>
                    </p>
                    <p>
                      <strong>Grain:</strong>{' '}
                      <span className="font-mono text-stone-500">{m.grain}</span>
                    </p>
                    <p className="text-stone-500 italic">
                      <strong>Uncertainty:</strong> {m.uncertaintyDisclosure}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </main>
  )
}

export default TelemetryCommandCenter
