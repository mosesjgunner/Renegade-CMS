'use client'

import { operatorPalette } from './operator-palette'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { type SocialNetwork } from '../social/contracts'
import {
  createCanonicalSocialPost,
  overrideVariantCopy,
  resetVariantOverride,
  resolveEffectiveCopy,
  updateCanonicalCopy,
  type CanonicalSocialPost,
} from '../social/models'
import { CommunicationsReviewDialog } from './CommunicationsReviewDialog'
import { buildQueueRowLookups } from './social-queue-lookups'
import { formatUtcSchedule, parseUtcSchedule, socialDispatchReceipt } from './communications-review'
import YouTubePublishPanel from './YouTubePublishPanel'
import RepurposeWorkbenchPanel from './RepurposeWorkbenchPanel'
import TrackedLinksPanel from './TrackedLinksPanel'
import AssistedWorkbench from './AssistedWorkbench'
import NetworkReferencePanel from './NetworkReferencePanel'
import SocialInboundPanel from './SocialInboundPanel'
import SocialInboxPanel from './SocialInboxPanel'
import SocialListeningPanel from './SocialListeningPanel'
import SocialAnalyticsPanel from './SocialAnalyticsPanel'
import SocialAdvocacyPanel from './SocialAdvocacyPanel'
import SocialReleasePanel from './SocialReleasePanel'
import SocialPublishingPanel from './SocialPublishingPanel'

interface ConnectedAccountUI {
  id: string
  network: SocialNetwork
  handle: string
  avatarUrl?: string
  status: 'active' | 'reconnect_required' | 'expired'
  tokenExpiresInDays?: number
  mode?: string
  capabilities?: {
    textLimit?: number | null
    postTypes?: readonly string[]
  }
}

const FALLBACK_PREVIEW_ACCOUNT: ConnectedAccountUI = {
  id: 'preview-bluesky',
  network: 'bluesky',
  handle: '@unconfigured (local preview)',
  status: 'reconnect_required',
}

const DEFAULT_ACCOUNTS: ConnectedAccountUI[] = []

export interface SocialCommandCenterProps {
  initialAccounts?: ConnectedAccountUI[]
}

type SocialReview = {
  action: 'approve' | 'decline' | 'schedule'
  id: string
  title: string
  site: string
  version: string
  scheduledFor?: string
  destinations: { id: string; label: string; text: string }[]
}

export default function SocialCommandCenter({ initialAccounts }: SocialCommandCenterProps = {}) {
  const router = useRouter()
  const [accounts, setAccounts] = useState<ConnectedAccountUI[]>(
    initialAccounts ?? DEFAULT_ACCOUNTS,
  )
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>(
    initialAccounts ? initialAccounts.map((a) => a.id) : [],
  )
  const [activeTabAccountId, setActiveTabAccountId] = useState<string>(
    initialAccounts?.[0]?.id ?? 'preview-bluesky',
  )

  // Canonical Post State
  const [canonicalPost, setCanonicalPost] = useState<CanonicalSocialPost>(() =>
    createCanonicalSocialPost({
      id: 'post-draft-current',
      siteId: 'site-alpha',
      publicationId: 'pub-main',
      title: '',
      baseCopy: '',
      canonicalUrl: '',
      authorId: 'user-admin',
      targetAccounts: initialAccounts
        ? initialAccounts.map((a) => ({ accountId: a.id, network: a.network }))
        : [{ accountId: 'preview-bluesky', network: 'bluesky' }],
    }),
  )

  const [imageUrl, setImageUrl] = useState<string>('')
  const [pinterestBoardId, setPinterestBoardId] = useState<string>('board-announcements')
  const [telegramChatId, setTelegramChatId] = useState<string>('@renegade_broadcast')
  const [discordWebhookUrl, setDiscordWebhookUrl] = useState<string>('')
  const [contentWarning, setContentWarning] = useState<string>('')
  const [isProcessingQueue, setIsProcessingQueue] = useState<boolean>(false)
  const [workerResult, setWorkerResult] = useState<string | null>(null)

  // Draft Persistence & Review Workflow State
  const [savedDrafts, setSavedDrafts] = useState<any[]>([])
  const [selectedDraftId, setSelectedDraftId] = useState<string>('')
  const [draftTitle, setDraftTitle] = useState<string>('')
  const [draftStatus, setDraftStatus] = useState<string | null>(null)
  const [scheduledDateTime, setScheduledDateTime] = useState<string>(() => {
    const d = new Date(Date.now() + 3600000)
    return d.toISOString().slice(0, 16)
  })
  // SOI-06: evergreen cadence inputs. A series must carry an end —
  // a stop date or a max occurrence count (adopted pre-clear §4).
  const [recurrenceDays, setRecurrenceDays] = useState<string>('')
  const [recurrenceStopAt, setRecurrenceStopAt] = useState<string>('')
  const [recurrenceMax, setRecurrenceMax] = useState<string>('')
  const [persistedQueueItems, setPersistedQueueItems] = useState<any[]>([])
  const [externalPosts, setExternalPosts] = useState<any[]>([])
  const [publishAttempts, setPublishAttempts] = useState<any[]>([])
  const [workflowMessage, setWorkflowMessage] = useState<{
    type: 'success' | 'error' | 'info'
    text: string
  } | null>(null)
  const [isSubmittingWorkflow, setIsSubmittingWorkflow] = useState<boolean>(false)

  const [review, setReview] = useState<SocialReview | null>(null)
  const [declineReason, setDeclineReason] = useState('')
  const reviewBusy = useRef(false)

  const refreshDrafts = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/social/drafts')
      if (res.ok) {
        const data = await res.json()
        if (Array.isArray(data.drafts)) {
          setSavedDrafts(data.drafts)
        }
      }
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void fetch('/api/admin/social/accounts')
      .then(async (res) => {
        if (!res.ok) return
        const data = await res.json()
        if (cancelled) return
        if (Array.isArray(data.accounts) && data.accounts.length > 0) {
          const liveAccounts: ConnectedAccountUI[] = data.accounts.map((doc: any) => ({
            id: String(doc.id),
            network: doc.network,
            handle: doc.displayName || doc.externalAccountId || String(doc.id),
            status: doc.credentialHealth === 'healthy' ? 'active' : 'reconnect_required',
            mode: doc.diagnostics?.mode,
            capabilities: doc.capabilities,
          }))
          setAccounts(liveAccounts)
          setSelectedAccountIds(liveAccounts.map((a) => a.id))
          setActiveTabAccountId(liveAccounts[0].id)

          // Ensure canonicalPost.variants has an entry for each live account
          setCanonicalPost((prev) => {
            const existingVariantAccountIds = new Set(prev.variants.map((v) => v.accountId))
            const newVariants = [...prev.variants]
            for (const acc of liveAccounts) {
              if (!existingVariantAccountIds.has(acc.id)) {
                newVariants.push({
                  id: `var-${prev.id}-${acc.id}`,
                  canonicalPostId: prev.id,
                  accountId: acc.id,
                  network: acc.network,
                  copy: null,
                  isOverridden: false,
                  attachments: [],
                  idempotencyKey: `init-${prev.id}-${acc.id}`,
                  status: 'pending',
                })
              }
            }
            return { ...prev, variants: newVariants }
          })
        } else {
          setAccounts([])
          setSelectedAccountIds([])
        }
      })
      .catch(() => {
        setAccounts([])
        setSelectedAccountIds([])
      })

    void refreshDrafts()

    return () => {
      cancelled = true
    }
  }, [refreshDrafts])

  const loadDraft = async (id: string) => {
    if (!id) {
      setSelectedDraftId('')
      setDraftTitle('')
      setDraftStatus(null)
      setPersistedQueueItems([])
      setExternalPosts([])
      setPublishAttempts([])
      setWorkflowMessage(null)
      return
    }
    setIsSubmittingWorkflow(true)
    try {
      const res = await fetch(`/api/admin/social/drafts?draftId=${encodeURIComponent(id)}`)
      if (res.ok) {
        const data = await res.json()
        const draft = data.draft
        setSelectedDraftId(draft.id)
        setDraftTitle(draft.title || '')
        setDraftStatus(draft.status || 'draft')
        setPersistedQueueItems(data.queueItems || [])
        setExternalPosts(data.externalPosts || [])
        setPublishAttempts(data.publishAttempts || [])
        setWorkflowMessage({
          type: 'info',
          text: `Loaded draft "${draft.title}" (Status: ${draft.status})`,
        })

        if (draft.canonicalUrl) {
          setCanonicalPost((prev) => ({ ...prev, canonicalUrl: draft.canonicalUrl }))
        }

        if (Array.isArray(data.variants) && data.variants.length > 0) {
          setCanonicalPost((prev) => {
            const updatedVariants = [...prev.variants]
            for (const v of data.variants) {
              const accId =
                typeof v.account === 'object' && v.account !== null
                  ? String(v.account.id)
                  : String(v.account)
              const existingIdx = updatedVariants.findIndex((uv) => uv.accountId === accId)
              if (existingIdx >= 0) {
                updatedVariants[existingIdx] = {
                  ...updatedVariants[existingIdx],
                  id: v.id,
                  copy: v.text,
                  isOverridden: true,
                }
              } else {
                updatedVariants.push({
                  id: v.id,
                  canonicalPostId: prev.id,
                  accountId: accId,
                  network: v.network,
                  copy: v.text,
                  isOverridden: true,
                  attachments: [],
                  idempotencyKey: v.idempotencyKey || `var-${v.id}`,
                  status: 'pending',
                })
              }
            }
            return {
              ...prev,
              baseCopy: prev.baseCopy || data.variants[0]?.text || '',
              variants: updatedVariants,
            }
          })
        }
      } else {
        const err = await res.json()
        setWorkflowMessage({ type: 'error', text: err.error || 'Failed to load draft.' })
      }
    } catch (err: unknown) {
      setWorkflowMessage({
        type: 'error',
        text: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setIsSubmittingWorkflow(false)
    }
  }

  const handleSaveDraft = async () => {
    if (!draftTitle.trim()) {
      setWorkflowMessage({ type: 'error', text: 'Please enter a Draft Title before saving.' })
      return
    }
    if (selectedAccountIds.length === 0) {
      setWorkflowMessage({
        type: 'error',
        text: 'Please select at least one distribution network.',
      })
      return
    }

    setIsSubmittingWorkflow(true)
    setWorkflowMessage(null)

    try {
      const variantPayload = selectedAccountIds.map((accId) => {
        const acc = accounts.find((a) => a.id === accId)
        const v = canonicalPost.variants.find((variant) => variant.accountId === accId)
        const text = v ? resolveEffectiveCopy(canonicalPost, v) : canonicalPost.baseCopy
        return {
          id: v?.id && !v.id.startsWith('var-') ? v.id : undefined,
          accountId: accId,
          network: acc?.network || 'bluesky',
          text,
          linkUrl: canonicalPost.canonicalUrl || undefined,
          attachments: imageUrl ? [imageUrl] : [],
        }
      })

      const res = await fetch('/api/admin/social/drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: selectedDraftId ? 'update-draft' : 'create-draft',
          draftId: selectedDraftId || undefined,
          title: draftTitle.trim(),
          canonicalUrl: canonicalPost.canonicalUrl || undefined,
          variants: variantPayload,
        }),
      })

      const data = await res.json()
      if (res.ok) {
        const draft = data.draft
        setSelectedDraftId(draft.id)
        setDraftStatus(draft.status || 'draft')
        setWorkflowMessage({
          type: 'success',
          text: `Draft “${draft.title || draftTitle}” saved.`,
        })
        await refreshDrafts()
      } else {
        setWorkflowMessage({
          type: 'error',
          text:
            data.error ||
            (data.validationErrors ? data.validationErrors.join('; ') : 'Failed to save draft.'),
        })
      }
    } catch (err: unknown) {
      setWorkflowMessage({
        type: 'error',
        text: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setIsSubmittingWorkflow(false)
    }
  }

  const handleSubmitReview = async () => {
    if (!selectedDraftId) return
    setIsSubmittingWorkflow(true)
    setWorkflowMessage(null)
    try {
      const res = await fetch('/api/admin/social/drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit-review',
          draftId: selectedDraftId,
        }),
      })
      const data = await res.json()
      if (res.ok) {
        setDraftStatus('review')
        setWorkflowMessage({
          type: 'success',
          text: 'Draft successfully submitted for editorial review.',
        })
        await refreshDrafts()
      } else {
        setWorkflowMessage({ type: 'error', text: data.error || 'Failed to submit review.' })
      }
    } catch (err: unknown) {
      setWorkflowMessage({
        type: 'error',
        text: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setIsSubmittingWorkflow(false)
    }
  }

  const openWorkflowReview = async (action: SocialReview['action']) => {
    if (!selectedDraftId || reviewBusy.current) return
    const scheduledFor = action === 'schedule' ? parseUtcSchedule(scheduledDateTime) : null
    if (action === 'schedule' && (!scheduledFor || Date.parse(scheduledFor) <= Date.now())) {
      setWorkflowMessage({ type: 'error', text: 'Choose a future date and time in UTC.' })
      return
    }
    reviewBusy.current = true
    try {
      const response = await fetch(
        `/api/admin/social/drafts?draftId=${encodeURIComponent(selectedDraftId)}`,
        { cache: 'no-store' },
      )
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not load the saved draft.')
      if (data.draft.status !== (action === 'schedule' ? 'approved' : 'review'))
        throw new Error('This draft’s status changed. Reload the draft to see available actions.')
      const variants: Array<{
        id: string
        status?: string
        network?: string
        account?: { displayName?: string; externalAccountId?: string } | null
        text?: string
      }> = Array.isArray(data.variants) ? data.variants : []
      setDeclineReason('')
      setReview({
        action,
        id: String(data.draft.id),
        title: data.draft.title,
        site: data.draft.site?.name ?? 'Selected site',
        version: data.draft.updatedAt,
        scheduledFor: scheduledFor ?? undefined,
        destinations: variants
          .filter((variant) => action !== 'schedule' || variant.status === 'approved')
          .map((variant) => ({
            id: String(variant.id),
            label: `${variant.network}: ${variant.account?.displayName || variant.account?.externalAccountId || 'Account name unavailable'}`,
            text: String(variant.text || ''),
          })),
      })
    } catch (error) {
      setWorkflowMessage({
        type: 'error',
        text: error instanceof Error ? error.message : 'Could not prepare review.',
      })
    } finally {
      reviewBusy.current = false
    }
  }

  const confirmWorkflow = async (confirmed: SocialReview) => {
    if (reviewBusy.current) return
    const reason = declineReason.trim()
    if (confirmed.action === 'decline' && !reason) return
    reviewBusy.current = true
    setReview(null)
    setIsSubmittingWorkflow(true)
    setWorkflowMessage(null)
    try {
      const response = await fetch('/api/admin/social/drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: confirmed.action,
          draftId: confirmed.id,
          reviewedVersion: confirmed.version,
          ...(confirmed.action === 'schedule'
            ? {
                scheduledFor: confirmed.scheduledFor,
                timeZone: 'UTC',
                ...(Number(recurrenceDays) > 0
                  ? {
                      recurrenceIntervalDays: Number(recurrenceDays),
                      ...(recurrenceStopAt
                        ? { recurrenceStopAt: new Date(recurrenceStopAt).toISOString() }
                        : {}),
                      ...(Number(recurrenceMax) > 0
                        ? { recurrenceMaxOccurrences: Number(recurrenceMax) }
                        : {}),
                    }
                  : {}),
              }
            : {}),
          ...(confirmed.action === 'decline' ? { reason } : {}),
        }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'The action was not confirmed.')
      if (confirmed.action === 'schedule') {
        setDraftStatus('scheduled')
        setPersistedQueueItems(data.queueItems || [])
        const collisionNote =
          Array.isArray(data.collisionWarnings) && data.collisionWarnings.length
            ? ` Collision warning: ${data.collisionWarnings
                .flatMap((entry: { warnings: string[] }) => entry.warnings)
                .join(' ')}`
            : ''
        setWorkflowMessage({
          type: 'success',
          text: `${data.queueCount ?? 0} queue items scheduled for ${formatUtcSchedule(data.scheduledFor)}. Nothing has been confirmed published.${collisionNote}`,
        })
      } else if (confirmed.action === 'decline') {
        setDraftStatus('cancelled')
        setWorkflowMessage({
          type: 'info',
          text: 'Draft declined and unsent work cancelled. Anything already published is not recalled.',
        })
      } else {
        setDraftStatus('approved')
        setWorkflowMessage({
          type: 'success',
          text: 'Saved destinations approved. Nothing has been sent.',
        })
      }
      await refreshDrafts()
    } catch (error) {
      setWorkflowMessage({
        type: 'error',
        text: error instanceof Error ? error.message : 'The action was not confirmed.',
      })
    } finally {
      reviewBusy.current = false
      setIsSubmittingWorkflow(false)
    }
  }

  // Current active account & variant
  const activeAccount =
    accounts.find((a) => a.id === activeTabAccountId) || accounts[0] || FALLBACK_PREVIEW_ACCOUNT
  const activeVariant = canonicalPost.variants.find((v) => v.accountId === activeAccount.id)

  const effectiveCopy = activeVariant
    ? resolveEffectiveCopy(canonicalPost, activeVariant)
    : canonicalPost.baseCopy

  // Platform limits for active tab
  const charLimit =
    activeAccount.network === 'x'
      ? 280
      : activeAccount.network === 'bluesky'
        ? 300
        : activeAccount.network === 'mastodon' ||
            activeAccount.network === 'activitypub' ||
            activeAccount.network === 'threads' ||
            activeAccount.network === 'pinterest'
          ? 500
          : activeAccount.network === 'discord'
            ? 2000
            : activeAccount.network === 'instagram' || activeAccount.network === 'tiktok'
              ? 2200
              : activeAccount.network === 'linkedin'
                ? 3000
                : activeAccount.network === 'telegram'
                  ? imageUrl
                    ? 1024
                    : 4096
                  : 5000

  const charCount = effectiveCopy.length
  const isOverLimit = charCount > charLimit
  const percentUsed = Math.min(100, Math.round((charCount / charLimit) * 100))

  const handleProcessQueue = async () => {
    setIsProcessingQueue(true)
    setWorkerResult(null)
    try {
      const res = await fetch('/api/admin/social/worker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'dispatch' }),
      })
      const data = await res.json()
      if (res.ok) {
        setWorkerResult(
          `Worker processed ${data.summary?.processedCount ?? 0} jobs (${data.summary?.succeededCount ?? 0} succeeded, ${data.summary?.failedCount ?? 0} failed, ${data.summary?.unknownCount ?? 0} awaiting reconciliation)`,
        )
        if (selectedDraftId) {
          await loadDraft(selectedDraftId)
        }
        await refreshDrafts()
      } else {
        setWorkerResult(`Worker failed: ${data.error || 'Unknown error'}`)
      }
    } catch (err: unknown) {
      setWorkerResult(`Worker error: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setIsProcessingQueue(false)
    }
  }

  const handleDispatchQueue = async () => {
    await handleProcessQueue()
  }

  const handleRetryFailed = async () => {
    setIsProcessingQueue(true)
    setWorkerResult(null)
    try {
      const res = await fetch('/api/admin/social/worker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retry-failed', draftId: selectedDraftId || undefined }),
      })
      const data = await res.json()
      if (res.ok) {
        setWorkerResult(
          `Retried ${data.summary?.retriedCount ?? 0} failed jobs (${data.summary?.succeededCount ?? 0} succeeded, ${data.summary?.failedAgainCount ?? 0} failed)`,
        )
        if (selectedDraftId) {
          await loadDraft(selectedDraftId)
        }
        await refreshDrafts()
      } else {
        setWorkerResult(`Retry failed: ${data.error || 'Unknown error'}`)
      }
    } catch (err: unknown) {
      setWorkerResult(`Retry error: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setIsProcessingQueue(false)
    }
  }

  const handleDispatchItem = async (itemId: string, action = 'dispatch-item') => {
    setIsProcessingQueue(true)
    setWorkerResult(null)
    try {
      const res = await fetch('/api/admin/social/worker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, queueItemId: itemId }),
      })
      const data = await res.json()
      if (res.ok) {
        setWorkerResult(
          socialDispatchReceipt(
            data.results?.find(
              (result: { queueItemId: unknown }) => String(result.queueItemId) === itemId,
            ),
          ),
        )
        if (selectedDraftId) {
          await loadDraft(selectedDraftId)
        }
        await refreshDrafts()
      } else {
        setWorkerResult(`Dispatch item failed: ${data.error || 'Unknown error'}`)
      }
    } catch (err: unknown) {
      setWorkerResult(`Dispatch item error: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setIsProcessingQueue(false)
    }
  }

  // Handle Base Copy Changes
  const handleBaseCopyChange = (newText: string) => {
    const updated = updateCanonicalCopy({ ...canonicalPost }, newText)
    setCanonicalPost({ ...updated.post })
  }

  // Handle Variant Override Toggle
  const handleToggleOverride = (override: boolean) => {
    if (!activeVariant) return
    const postCopy = { ...canonicalPost }
    if (override) {
      overrideVariantCopy(postCopy, activeVariant.id, effectiveCopy)
    } else {
      resetVariantOverride(postCopy, activeVariant.id)
    }
    setCanonicalPost({ ...postCopy })
  }

  // Handle Variant Text Change
  const handleVariantCopyChange = (newText: string) => {
    if (!activeVariant) return
    const postCopy = { ...canonicalPost }
    overrideVariantCopy(postCopy, activeVariant.id, newText)
    setCanonicalPost({ ...postCopy })
  }

  // Validation Rules Evaluation
  const validationFindings = useMemo(() => {
    const blockers: string[] = []
    const warnings: string[] = []

    for (const accId of selectedAccountIds) {
      const acc = accounts.find((a) => a.id === accId)
      if (!acc) continue
      const v = canonicalPost.variants.find((variant) => variant.accountId === accId)
      const copy = v ? resolveEffectiveCopy(canonicalPost, v) : canonicalPost.baseCopy

      const limit =
        acc.network === 'x'
          ? 280
          : acc.network === 'bluesky'
            ? 300
            : acc.network === 'mastodon' ||
                acc.network === 'activitypub' ||
                acc.network === 'threads' ||
                acc.network === 'pinterest'
              ? 500
              : acc.network === 'discord'
                ? 2000
                : acc.network === 'instagram' || acc.network === 'tiktok'
                  ? 2200
                  : acc.network === 'linkedin'
                    ? 3000
                    : acc.network === 'telegram'
                      ? imageUrl
                        ? 1024
                        : 4096
                      : 5000

      if (copy.length > limit) {
        blockers.push(
          `${acc.network.toUpperCase()}: Copy exceeds limit (${copy.length}/${limit} chars)`,
        )
      }

      if ((acc.network === 'instagram' || acc.network === 'pinterest') && !imageUrl) {
        blockers.push(`${acc.network.toUpperCase()}: Media attachment is mandatory.`)
      }

      if (acc.network === 'pinterest' && !pinterestBoardId) {
        blockers.push(`PINTEREST: Destination boardId selection is required.`)
      }

      if (acc.status === 'reconnect_required') {
        blockers.push(`${acc.network.toUpperCase()}: Account requires reconnection.`)
      }
    }

    return { blockers, warnings, isValid: blockers.length === 0 }
  }, [canonicalPost, selectedAccountIds, accounts, imageUrl, pinterestBoardId])

  // PERF-08: queue-row lookups were two Array.find scans per row,
  // re-run on every render (including every copy keystroke in this
  // component). The indexed form is built once per source change
  // and preserves find semantics exactly (see social-queue-lookups).
  const queueLookups = useMemo(
    () => buildQueueRowLookups(externalPosts, publishAttempts),
    [externalPosts, publishAttempts],
  )

  return (
    <div
      style={{
        padding: '24px',
        maxWidth: '1400px',
        margin: '0 auto',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '12px',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '24px',
          borderBottom: '1px solid #e5e7eb',
          paddingBottom: '16px',
        }}
      >
        <div>
          <h1
            style={{ fontSize: '24px', fontWeight: 'bold', margin: '0 0 4px 0', color: '#111827' }}
          >
            Social Distribution Command Center
          </h1>
          <p style={{ margin: 0, color: '#6b7280', fontSize: '14px' }}>
            Persisted drafts, delivery queue, and provider recovery. This local preview is not
            saved; create and approve a Social Draft for coordinated release delivery.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          {workerResult && (
            <span
              style={{ fontSize: '12px', color: '#2563eb', fontWeight: 500, marginRight: '8px' }}
            >
              {workerResult}
            </span>
          )}
          <button
            style={{
              padding: '8px 14px',
              backgroundColor: '#475569',
              color: '#fff',
              border: 'none',
              borderRadius: '6px',
              fontWeight: 600,
              cursor: isProcessingQueue ? 'wait' : 'pointer',
              opacity: isProcessingQueue ? 0.7 : 1,
              fontSize: '13px',
            }}
            disabled={isProcessingQueue}
            onClick={handleProcessQueue}
          >
            {isProcessingQueue ? 'Processing queue...' : '⚡ Process queue now'}
          </button>
          <button
            style={{
              padding: '8px 16px',
              backgroundColor: '#10b981',
              color: '#fff',
              border: 'none',
              borderRadius: '6px',
              fontWeight: 600,
              cursor: 'pointer',
              fontSize: '13px',
            }}
            onClick={() => router.push('/admin/collections/social-drafts')}
          >
            Create Persisted Distribution Draft
          </button>
        </div>
      </div>

      {/* SOI-12: the single social operations workspace navigation
          (charter §10). One product, progressive disclosure: the
          sections below are the surfaces that already exist in
          this command center — this nav names them, it does not
          duplicate them. Ads is HELD: SOI-11 is off and not built,
          so there is no ad surface to link to. */}
      <nav
        aria-label="Social operations workspace"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '10px',
          fontSize: '13px',
          fontWeight: 600,
          marginBottom: '20px',
        }}
      >
        <a href="#social-overview">Overview</a>
        <a href="#social-composer">Composer</a>
        <a href="#social-publishing">Calendar</a>
        <a href="#social-inbox">Inbox</a>
        <a href="#social-streams">Streams</a>
        <a href="#social-analytics">Analytics</a>
        <a href="#social-advocacy">Advocacy</a>
        <span style={{ color: '#94a3b8' }} title="SOI-11 is off and not built in this release.">
          Ads (held — SOI-11 off)
        </span>
        <a href="#social-settings">Settings</a>
      </nav>

      {/* SOI-12: Overview + onboarding wizard + capability matrix +
          Settings (demo mode, kill switch, administrator defaults),
          fed by /api/admin/social/release. */}
      <div id="social-overview">
        <SocialReleasePanel />
      </div>

      {/* ACQ-01B: the repurpose workbench (source → campaign → drafts) */}
      <RepurposeWorkbenchPanel />

      {/* ACQ-01C: first-party tracked links, QR export, landing presets */}
      <TrackedLinksPanel />

      {/* Connected Accounts Strip + the canonical composer below it */}
      <div id="social-composer" style={{ marginBottom: '24px' }}>
        <h2
          style={{
            fontSize: '14px',
            fontWeight: 600,
            color: '#374151',
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            marginBottom: '8px',
          }}
        >
          Configured Distribution Targets ({accounts.length})
        </h2>
        {accounts.length === 0 ? (
          <div
            style={{
              padding: '12px 16px',
              backgroundColor: '#f8fafc',
              border: '1px dashed #cbd5e1',
              borderRadius: '8px',
              color: operatorPalette.light.muted,
              fontSize: '13px',
            }}
          >
            <strong>0 Accounts Configured.</strong> To distribute, configure accounts in{' '}
            <code>Collections &rarr; Social Accounts</code>. Bluesky and YouTube have native
            adapters proved against local provider harnesses. Live remote acceptance is unverified;
            other networks require separate manual handoff.
          </div>
        ) : (
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
            {accounts.map((acc) => {
              const isSelected = selectedAccountIds.includes(acc.id)
              return (
                <div
                  key={acc.id}
                  data-testid={`account-card-${acc.network}`}
                  onClick={() => {
                    if (isSelected) {
                      setSelectedAccountIds(selectedAccountIds.filter((id) => id !== acc.id))
                    } else {
                      setSelectedAccountIds([...selectedAccountIds, acc.id])
                    }
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: isSelected ? '2px solid #2563eb' : '1px solid #d1d5db',
                    backgroundColor: isSelected ? '#eff6ff' : '#ffffff',
                    cursor: 'pointer',
                    userSelect: 'none',
                  }}
                >
                  <span
                    title={
                      acc.status === 'active'
                        ? 'Credentials healthy; delivery not verified'
                        : 'Reconnection required'
                    }
                    style={{
                      padding: '2px 6px',
                      borderRadius: '4px',
                      backgroundColor: '#1e293b',
                      color: '#fff',
                      fontSize: '11px',
                      fontWeight: 'bold',
                      textTransform: 'uppercase',
                    }}
                  >
                    {acc.network}
                  </span>
                  <span style={{ fontSize: '13px', fontWeight: 500, color: '#111827' }}>
                    {acc.handle}
                  </span>
                  {acc.mode && (
                    <span
                      style={{
                        padding: '1px 5px',
                        borderRadius: '3px',
                        backgroundColor:
                          acc.mode === 'local-harness' || acc.mode === 'fixture'
                            ? '#e0e7ff'
                            : '#f1f5f9',
                        color:
                          acc.mode === 'local-harness' || acc.mode === 'fixture'
                            ? '#3730a3'
                            : '#475569',
                        fontSize: '10px',
                        fontWeight: 600,
                      }}
                    >
                      {acc.mode}
                    </span>
                  )}
                  <span
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      backgroundColor: acc.status === 'active' ? '#10b981' : '#ef4444',
                    }}
                  />
                </div>
              )
            })}
          </div>
        )}
      </div>

      <YouTubePublishPanel />

      <p style={{ fontSize: '13px', color: operatorPalette.light.muted, marginBottom: '16px' }}>
        <Link href="/admin/collections/social-queue-items">Delivery queue and recovery state</Link>{' '}
        • <Link href="/admin/collections/social-publish-attempts">Provider attempt failures</Link> •{' '}
        <Link href="/admin/collections/social-accounts">Provider configuration</Link>
      </p>

      {/* Provider Capabilities Truth Matrix */}
      <div
        style={{
          marginBottom: '24px',
          padding: '14px 16px',
          backgroundColor: '#f0fdf4',
          border: '1px solid #bbf7d0',
          borderRadius: '8px',
          fontSize: '13px',
          color: '#166534',
        }}
      >
        <div style={{ fontWeight: 600, marginBottom: '6px' }}>
          Distribution Provider Truth &amp; Capabilities
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(280px, 100%), 1fr))',
            gap: '8px',
            marginTop: '8px',
          }}
        >
          <div
            style={{
              padding: '8px 12px',
              backgroundColor: '#ffffff',
              borderRadius: '6px',
              border: '1px solid #dcfce7',
            }}
          >
            <span style={{ fontWeight: 600, color: '#15803d' }}>Bluesky:</span>{' '}
            <strong>Built-in adapter</strong> (Local provider failure/recovery proved; live remote
            acceptance unverified)
          </div>
          <div
            style={{
              padding: '8px 12px',
              backgroundColor: '#ffffff',
              borderRadius: '6px',
              border: '1px solid #dcfce7',
            }}
          >
            <span style={{ fontWeight: 600, color: '#15803d' }}>Mastodon:</span>{' '}
            <strong>Built-in adapter</strong> (Local instance outbox/media proved; remote
            interoperability unverified)
          </div>
          <div
            style={{
              padding: '8px 12px',
              backgroundColor: '#ffffff',
              borderRadius: '6px',
              border: '1px solid #f1f5f9',
            }}
          >
            <span style={{ fontWeight: 600, color: '#475569' }}>
              X, Threads, FB, IG, LinkedIn, TikTok:
            </span>{' '}
            <strong>Manual Handoff</strong> (Separate operator delivery; no native delivery claim)
          </div>
          <div
            style={{
              padding: '8px 12px',
              backgroundColor: '#ffffff',
              borderRadius: '6px',
              border: '1px solid #dcfce7',
            }}
          >
            <span style={{ fontWeight: 600, color: '#15803d' }}>YouTube:</span>{' '}
            <strong>Built-in adapter</strong> (Resumable upload with processing-confirmed receipts;
            sends only when the installation&apos;s operator authorization flags are on, otherwise
            manual handoff; live remote acceptance unverified)
          </div>
          <div
            style={{
              padding: '8px 12px',
              backgroundColor: '#ffffff',
              borderRadius: '6px',
              border: '1px solid #fee2e2',
            }}
          >
            <span style={{ fontWeight: 600, color: '#991b1b' }}>ActivityPub / Federation:</span>{' '}
            <strong>Remote interoperability deferred</strong> (Local signing/outbox/failure only)
          </div>
        </div>
      </div>

      {/* PERSISTED DRAFT & SCHEDULING WORKFLOW CARD */}
      <div
        data-testid="draft-workflow-panel"
        style={{
          backgroundColor: '#ffffff',
          borderRadius: '12px',
          border: '1px solid #cbd5e1',
          padding: '20px',
          marginBottom: '24px',
          boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '16px',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: '1 1 auto' }}>
            <div>
              <label
                htmlFor="social-draft-select"
                style={{
                  display: 'block',
                  fontSize: '11px',
                  fontWeight: 600,
                  color: operatorPalette.light.muted,
                  textTransform: 'uppercase',
                  marginBottom: '4px',
                }}
              >
                Saved Drafts
              </label>
              <select
                id="social-draft-select"
                data-testid="draft-select"
                value={selectedDraftId}
                onChange={(e) => void loadDraft(e.target.value)}
                style={{
                  padding: '6px 12px',
                  borderRadius: '6px',
                  border: '1px solid #cbd5e1',
                  fontSize: '13px',
                  backgroundColor: '#f8fafc',
                }}
              >
                <option value="">+ New Draft...</option>
                {savedDrafts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title || d.id} ({d.status || 'draft'})
                  </option>
                ))}
              </select>
            </div>

            <div style={{ flex: '1 1 300px' }}>
              <label
                htmlFor="social-draft-title"
                style={{
                  display: 'block',
                  fontSize: '11px',
                  fontWeight: 600,
                  color: operatorPalette.light.muted,
                  textTransform: 'uppercase',
                  marginBottom: '4px',
                }}
              >
                Draft Title
              </label>
              <input
                id="social-draft-title"
                data-testid="draft-title-input"
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="e.g. Release 1.0 General Announcement"
                style={{
                  width: '100%',
                  padding: '6px 10px',
                  borderRadius: '6px',
                  border: '1px solid #cbd5e1',
                  fontSize: '13px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            {selectedDraftId && (
              <span
                data-testid="current-draft-id"
                style={{ fontSize: '12px', color: operatorPalette.light.muted }}
              >
                {savedDrafts.find((d) => String(d.id) === selectedDraftId)?.title ||
                  draftTitle ||
                  'Untitled draft'}
              </span>
            )}
            <span
              data-testid="draft-status-badge"
              style={{
                padding: '4px 10px',
                borderRadius: '12px',
                fontSize: '12px',
                fontWeight: 700,
                textTransform: 'uppercase',
                backgroundColor:
                  draftStatus === 'published'
                    ? '#dcfce7'
                    : draftStatus === 'partially-published'
                      ? '#fef3c7'
                      : draftStatus === 'publishing'
                        ? '#dbeafe'
                        : draftStatus === 'approved'
                          ? '#dcfce7'
                          : draftStatus === 'review'
                            ? '#dbeafe'
                            : draftStatus === 'scheduled'
                              ? '#f3e8ff'
                              : draftStatus === 'failed' || draftStatus === 'cancelled'
                                ? '#fee2e2'
                                : '#fef3c7',
                color:
                  draftStatus === 'published'
                    ? '#166534'
                    : draftStatus === 'partially-published'
                      ? '#b45309'
                      : draftStatus === 'publishing'
                        ? '#1d4ed8'
                        : draftStatus === 'approved'
                          ? '#166534'
                          : draftStatus === 'review'
                            ? '#1e40af'
                            : draftStatus === 'scheduled'
                              ? '#6b21a8'
                              : draftStatus === 'failed' || draftStatus === 'cancelled'
                                ? '#991b1b'
                                : '#92400e',
              }}
            >
              {draftStatus || 'UNSAVED DRAFT'}
            </span>
          </div>
        </div>

        {/* Workflow Action Buttons */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            paddingTop: '12px',
            borderTop: '1px solid #f1f5f9',
          }}
        >
          <button
            data-testid="save-draft-btn"
            disabled={isSubmittingWorkflow}
            onClick={() => void handleSaveDraft()}
            style={{
              padding: '8px 14px',
              backgroundColor: '#2563eb',
              color: '#ffffff',
              border: 'none',
              borderRadius: '6px',
              fontWeight: 600,
              fontSize: '13px',
              cursor: isSubmittingWorkflow ? 'wait' : 'pointer',
              opacity: isSubmittingWorkflow ? 0.7 : 1,
            }}
          >
            {selectedDraftId ? '💾 Update Draft' : '💾 Save New Draft'}
          </button>

          {selectedDraftId && draftStatus === 'draft' && (
            <button
              data-testid="submit-review-btn"
              disabled={isSubmittingWorkflow}
              onClick={() => void handleSubmitReview()}
              style={{
                padding: '8px 14px',
                backgroundColor: '#0284c7',
                color: '#ffffff',
                border: 'none',
                borderRadius: '6px',
                fontWeight: 600,
                fontSize: '13px',
                cursor: isSubmittingWorkflow ? 'wait' : 'pointer',
                opacity: isSubmittingWorkflow ? 0.7 : 1,
              }}
            >
              📨 Submit for Editorial Review
            </button>
          )}

          {selectedDraftId && draftStatus === 'review' && (
            <>
              <button
                data-testid="approve-draft-btn"
                disabled={isSubmittingWorkflow}
                onClick={() => void openWorkflowReview('approve')}
                style={{
                  padding: '8px 14px',
                  backgroundColor: '#16a34a',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: isSubmittingWorkflow ? 'wait' : 'pointer',
                  opacity: isSubmittingWorkflow ? 0.7 : 1,
                }}
              >
                Review Approval
              </button>
              <button
                data-testid="decline-draft-btn"
                disabled={isSubmittingWorkflow}
                onClick={() => void openWorkflowReview('decline')}
                style={{
                  padding: '8px 14px',
                  backgroundColor: '#dc2626',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: isSubmittingWorkflow ? 'wait' : 'pointer',
                  opacity: isSubmittingWorkflow ? 0.7 : 1,
                }}
              >
                Review Decline
              </button>
            </>
          )}

          {selectedDraftId && draftStatus === 'approved' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <label>
                Publish time (UTC){' '}
                <input
                  data-testid="schedule-time-input"
                  type="datetime-local"
                  value={scheduledDateTime}
                  onChange={(e) => setScheduledDateTime(e.target.value)}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '6px',
                    border: '1px solid #cbd5e1',
                    fontSize: '13px',
                  }}
                />
              </label>
              <label>
                Repeat every (days, optional){' '}
                <input
                  data-testid="schedule-recurrence-days-input"
                  type="number"
                  min="1"
                  value={recurrenceDays}
                  onChange={(e) => setRecurrenceDays(e.target.value)}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '6px',
                    border: '1px solid #cbd5e1',
                    fontSize: '13px',
                    width: '80px',
                  }}
                />
              </label>
              {Number(recurrenceDays) > 0 && (
                <>
                  <label>
                    Stop at (UTC){' '}
                    <input
                      data-testid="schedule-recurrence-stop-input"
                      type="datetime-local"
                      value={recurrenceStopAt}
                      onChange={(e) => setRecurrenceStopAt(e.target.value)}
                      style={{
                        padding: '6px 10px',
                        borderRadius: '6px',
                        border: '1px solid #cbd5e1',
                        fontSize: '13px',
                      }}
                    />
                  </label>
                  <label>
                    or max repeats{' '}
                    <input
                      data-testid="schedule-recurrence-max-input"
                      type="number"
                      min="1"
                      value={recurrenceMax}
                      onChange={(e) => setRecurrenceMax(e.target.value)}
                      style={{
                        padding: '6px 10px',
                        borderRadius: '6px',
                        border: '1px solid #cbd5e1',
                        fontSize: '13px',
                        width: '80px',
                      }}
                    />
                  </label>
                </>
              )}
              <button
                data-testid="schedule-draft-btn"
                disabled={isSubmittingWorkflow}
                onClick={() => void openWorkflowReview('schedule')}
                style={{
                  padding: '8px 14px',
                  backgroundColor: '#7c3aed',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: isSubmittingWorkflow ? 'wait' : 'pointer',
                  opacity: isSubmittingWorkflow ? 0.7 : 1,
                }}
              >
                Review Schedule
              </button>
            </div>
          )}

          {review && (
            <CommunicationsReviewDialog
              title={
                review.action === 'schedule'
                  ? 'Review social schedule'
                  : review.action === 'approve'
                    ? 'Review social approval'
                    : 'Decline social draft'
              }
              confirmLabel={
                review.action === 'schedule'
                  ? 'Confirm schedule'
                  : review.action === 'approve'
                    ? 'Confirm approval'
                    : 'Confirm decline'
              }
              canConfirm={
                review.action === 'decline'
                  ? Boolean(declineReason.trim())
                  : review.destinations.length > 0
              }
              onCancel={() => setReview(null)}
              onConfirm={() => void confirmWorkflow(review)}
            >
              <p>
                {review.title} · {review.site}
              </p>
              {review.scheduledFor && <p>Publish time: {formatUtcSchedule(review.scheduledFor)}</p>}
              <p>
                {review.action === 'schedule'
                  ? 'This queues the saved destinations below. The worker still checks readiness; publication is not confirmed.'
                  : review.action === 'approve'
                    ? 'Approves these saved posts without sending or scheduling them.'
                    : 'Only unsent work is cancelled. Previously published posts cannot be recalled here.'}
              </p>
              {review.action === 'decline' ? (
                <label>
                  Reason for declining{' '}
                  <textarea
                    value={declineReason}
                    maxLength={500}
                    onChange={(event) => setDeclineReason(event.target.value)}
                  />
                </label>
              ) : (
                <ul aria-label="Saved destinations">
                  {review.destinations.map((destination) => (
                    <li key={destination.id}>
                      <strong>{destination.label}</strong>
                      <details>
                        <summary>Saved post</summary>
                        <p>{destination.text}</p>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </CommunicationsReviewDialog>
          )}

          {draftStatus === 'scheduled' && (
            <span
              style={{
                fontSize: '13px',
                color: '#6b21a8',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              ✓ Release distribution scheduled in background queue.
            </span>
          )}

          {draftStatus === 'cancelled' && (
            <span
              style={{
                fontSize: '13px',
                color: '#991b1b',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              ✕ Draft was declined during review. Execution denied.
            </span>
          )}
        </div>

        {/* Workflow Message Banner */}
        {workflowMessage && (
          <div
            data-testid="workflow-message"
            style={{
              marginTop: '12px',
              padding: '10px 14px',
              borderRadius: '6px',
              fontSize: '13px',
              fontWeight: 500,
              backgroundColor:
                workflowMessage.type === 'success'
                  ? '#ecfdf5'
                  : workflowMessage.type === 'error'
                    ? '#fef2f2'
                    : '#eff6ff',
              color:
                workflowMessage.type === 'success'
                  ? '#065f46'
                  : workflowMessage.type === 'error'
                    ? '#b91c1c'
                    : '#1e40af',
              border: `1px solid ${
                workflowMessage.type === 'success'
                  ? '#a7f3d0'
                  : workflowMessage.type === 'error'
                    ? '#fecaca'
                    : '#bfdbfe'
              }`,
            }}
          >
            {workflowMessage.text}
          </div>
        )}

        {/* Worker Result Banner */}
        {workerResult && (
          <div
            data-testid="worker-result-banner"
            style={{
              marginTop: '12px',
              padding: '10px 14px',
              borderRadius: '6px',
              fontSize: '13px',
              fontWeight: 500,
              backgroundColor: '#f8fafc',
              color: '#334155',
              border: '1px solid #cbd5e1',
            }}
          >
            ⚙️ {workerResult}
          </div>
        )}

        {/* Persisted Queue Items Table */}
        {persistedQueueItems.length > 0 && (
          <div style={{ marginTop: '16px', borderTop: '1px solid #f1f5f9', paddingTop: '12px' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '10px',
                flexWrap: 'wrap',
                gap: '8px',
              }}
            >
              <div
                style={{
                  fontSize: '12px',
                  fontWeight: 600,
                  color: '#334155',
                  textTransform: 'uppercase',
                }}
              >
                Queue items (
                <span data-testid="persisted-queue-count">{persistedQueueItems.length}</span>)
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  data-testid="dispatch-queue-btn"
                  disabled={isProcessingQueue}
                  onClick={() => void handleDispatchQueue()}
                  style={{
                    padding: '6px 12px',
                    backgroundColor: '#2563eb',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: isProcessingQueue ? 'wait' : 'pointer',
                    opacity: isProcessingQueue ? 0.7 : 1,
                  }}
                >
                  ⚡ Dispatch Due Queue
                </button>
                <button
                  data-testid="retry-failed-btn"
                  disabled={isProcessingQueue}
                  onClick={() => void handleRetryFailed()}
                  style={{
                    padding: '6px 12px',
                    backgroundColor: '#d97706',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: isProcessingQueue ? 'wait' : 'pointer',
                    opacity: isProcessingQueue ? 0.7 : 1,
                  }}
                >
                  🔄 Retry Failed
                </button>
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table
                data-testid="queue-items-table"
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  fontSize: '12px',
                  textAlign: 'left',
                }}
              >
                <thead>
                  <tr style={{ backgroundColor: '#f8fafc', color: operatorPalette.light.muted }}>
                    <th style={{ padding: '6px 10px', borderBottom: '1px solid #e2e8f0' }}>
                      Target
                    </th>
                    <th style={{ padding: '6px 10px', borderBottom: '1px solid #e2e8f0' }}>
                      Status
                    </th>
                    <th style={{ padding: '6px 10px', borderBottom: '1px solid #e2e8f0' }}>
                      Attempts
                    </th>
                    <th style={{ padding: '6px 10px', borderBottom: '1px solid #e2e8f0' }}>
                      Scheduled For
                    </th>
                    <th style={{ padding: '6px 10px', borderBottom: '1px solid #e2e8f0' }}>
                      Delivery Receipt / Outcome
                    </th>
                    <th style={{ padding: '6px 10px', borderBottom: '1px solid #e2e8f0' }}>
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {persistedQueueItems.map((item) => {
                    const network =
                      item.variant?.network ||
                      item.account?.network ||
                      (typeof item.variant === 'object' && item.variant?.network) ||
                      'unknown'
                    const extPost = queueLookups.externalPostFor(item)
                    const isPublished = item.status === 'published'
                    const isFailed = item.status === 'failed'
                    const isPublishing = item.status === 'publishing'
                    const isUnknown = item.status === 'unknown'
                    const latestAttempt = queueLookups.latestAttemptFor(item)
                    const providerMode =
                      latestAttempt?.response?.providerMode ||
                      latestAttempt?.response?.receipt?.rawResponse?.providerMode ||
                      'unverified'
                    const retryAllowed =
                      isFailed &&
                      Number(item.attemptCount || 0) < 3 &&
                      ['transient', 'rate-limit'].includes(item.deadLetterReason?.kind) &&
                      (!item.nextAttemptAt || Date.parse(item.nextAttemptAt) <= Date.now())

                    return (
                      <tr key={item.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '6px 10px' }}>
                          <span
                            style={{
                              padding: '2px 6px',
                              borderRadius: '4px',
                              backgroundColor: '#1e293b',
                              color: '#ffffff',
                              fontWeight: 700,
                              fontSize: '11px',
                              textTransform: 'uppercase',
                            }}
                          >
                            {network}
                          </span>
                        </td>
                        <td style={{ padding: '6px 10px' }}>
                          <span
                            data-testid={`item-status-${item.id}`}
                            style={{
                              padding: '2px 6px',
                              borderRadius: '4px',
                              backgroundColor: isPublished
                                ? '#dcfce7'
                                : isFailed
                                  ? '#fee2e2'
                                  : isPublishing
                                    ? '#dbeafe'
                                    : '#f3e8ff',
                              color: isPublished
                                ? '#166534'
                                : isFailed
                                  ? '#991b1b'
                                  : isPublishing
                                    ? '#1e40af'
                                    : '#6b21a8',
                              fontWeight: 700,
                              textTransform: 'uppercase',
                              fontSize: '11px',
                            }}
                          >
                            {isUnknown ? 'Unknown - reconciliation required' : item.status}
                          </span>
                        </td>
                        <td style={{ padding: '6px 10px' }}>
                          <span
                            data-testid={`item-attempts-${item.id}`}
                            style={{ fontWeight: 600, color: '#475569' }}
                          >
                            {item.attemptCount || 0} / 3
                          </span>
                        </td>
                        <td style={{ padding: '6px 10px', color: operatorPalette.light.muted }}>
                          {item.scheduledFor ? formatUtcSchedule(item.scheduledFor) : 'Immediate'}
                        </td>
                        <td style={{ padding: '6px 10px' }}>
                          {isPublished && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <a
                                data-testid={`external-post-link-${item.id}`}
                                href={extPost?.remoteUrl || extPost?.externalUrl || '#'}
                                target="_blank"
                                rel="noreferrer"
                                style={{
                                  color: '#2563eb',
                                  textDecoration: 'underline',
                                  fontWeight: 500,
                                }}
                              >
                                {extPost?.remoteId || 'Receipt Record'}
                              </a>
                              <span
                                data-testid={`provider-mode-pill-${item.id}`}
                                style={{
                                  padding: '1px 5px',
                                  borderRadius: '3px',
                                  backgroundColor: '#e0e7ff',
                                  color: '#3730a3',
                                  fontSize: '10px',
                                  fontWeight: 600,
                                }}
                              >
                                {providerMode}
                              </span>
                            </div>
                          )}
                          {(isFailed || isUnknown) && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                              <span
                                data-testid={`item-error-${item.id}`}
                                style={{ color: '#dc2626', fontWeight: 500 }}
                              >
                                Reason:{' '}
                                {typeof item.deadLetterReason === 'object' &&
                                item.deadLetterReason !== null
                                  ? item.deadLetterReason.message ||
                                    item.deadLetterReason.error ||
                                    JSON.stringify(item.deadLetterReason)
                                  : item.deadLetterReason || item.lastError || 'Delivery failed'}
                              </span>
                            </div>
                          )}
                          {isFailed && item.nextAttemptAt && (
                            <div>Retry after {new Date(item.nextAttemptAt).toLocaleString()}</div>
                          )}
                          {!isPublished && !isFailed && !isUnknown && (
                            <span
                              style={{ color: operatorPalette.light.muted, fontStyle: 'italic' }}
                            >
                              Awaiting delivery dispatch
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '6px 10px' }}>
                          {isUnknown && (
                            <button
                              data-testid={`reconcile-item-btn-${item.id}`}
                              disabled={isProcessingQueue}
                              onClick={() => void handleDispatchItem(item.id, 'reconcile')}
                            >
                              Reconcile without sending
                            </button>
                          )}
                          {(item.status === 'scheduled' || item.status === 'failed') && (
                            <button
                              data-testid={`dispatch-item-btn-${item.id}`}
                              disabled={isProcessingQueue || (isFailed && !retryAllowed)}
                              onClick={() =>
                                void handleDispatchItem(
                                  item.id,
                                  isFailed ? 'retry-failed' : 'dispatch-item',
                                )
                              }
                              style={{
                                padding: '4px 8px',
                                backgroundColor: '#ffffff',
                                border: '1px solid #cbd5e1',
                                borderRadius: '4px',
                                fontSize: '11px',
                                fontWeight: 600,
                                cursor: isProcessingQueue ? 'wait' : 'pointer',
                                color: '#1e293b',
                              }}
                            >
                              ⚡ Dispatch
                            </button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Main Grid: Composer (Left) & Fidelity Preview / Checklist (Right) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 7fr) minmax(0, 5fr)',
          gap: '24px',
        }}
      >
        {/* Left Column: Composer */}
        <div
          style={{
            backgroundColor: '#ffffff',
            borderRadius: '12px',
            border: '1px solid #e5e7eb',
            padding: '20px',
          }}
        >
          {/* Canonical Base Copy */}
          <div style={{ marginBottom: '20px' }}>
            <label
              style={{
                display: 'block',
                fontWeight: 600,
                fontSize: '14px',
                marginBottom: '6px',
                color: '#374151',
              }}
            >
              Canonical Base Copy (Source Truth)
            </label>
            <textarea
              data-testid="canonical-copy-textarea"
              rows={4}
              value={canonicalPost.baseCopy}
              onChange={(e) => handleBaseCopyChange(e.target.value)}
              placeholder="Compose strategic message here. Un-overridden networks inherit this automatically..."
              style={{
                width: '100%',
                padding: '10px',
                borderRadius: '6px',
                border: '1px solid #d1d5db',
                fontSize: '14px',
                lineHeight: '1.5',
                resize: 'vertical',
                boxSizing: 'border-box',
              }}
            />
          </div>

          {/* Canonical Media & Link */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
              gap: '12px',
              marginBottom: '20px',
            }}
          >
            <div>
              <label
                style={{
                  display: 'block',
                  fontWeight: 500,
                  fontSize: '13px',
                  marginBottom: '4px',
                  color: '#4b5563',
                }}
              >
                Canonical Link URL
              </label>
              <input
                data-testid="canonical-url-input"
                type="text"
                value={canonicalPost.canonicalUrl || ''}
                onChange={(e) =>
                  setCanonicalPost({ ...canonicalPost, canonicalUrl: e.target.value })
                }
                placeholder="https://renegadeparty.org/..."
                style={{
                  width: '100%',
                  padding: '8px',
                  borderRadius: '6px',
                  border: '1px solid #d1d5db',
                  fontSize: '13px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
            <div>
              <label
                style={{
                  display: 'block',
                  fontWeight: 500,
                  fontSize: '13px',
                  marginBottom: '4px',
                  color: '#4b5563',
                }}
              >
                Attached Media URL
              </label>
              <input
                data-testid="image-url-input"
                aria-label="Attached media URL"
                type="text"
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="https://.../image.jpg"
                style={{
                  width: '100%',
                  padding: '8px',
                  borderRadius: '6px',
                  border: '1px solid #d1d5db',
                  fontSize: '13px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
          </div>

          {/* Network-Specific Override Tabs */}
          <div style={{ borderTop: '1px solid #e5e7eb', paddingTop: '16px' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '12px',
              }}
            >
              <div style={{ display: 'flex', gap: '6px', overflowX: 'auto' }}>
                {accounts
                  .filter((a) => selectedAccountIds.includes(a.id))
                  .map((a) => (
                    <button
                      key={a.id}
                      data-testid={`network-tab-${a.network}`}
                      onClick={() => setActiveTabAccountId(a.id)}
                      style={{
                        padding: '6px 12px',
                        borderRadius: '6px',
                        border: 'none',
                        backgroundColor: activeTabAccountId === a.id ? '#2563eb' : '#f3f4f6',
                        color: activeTabAccountId === a.id ? '#ffffff' : '#4b5563',
                        fontWeight: 600,
                        fontSize: '12px',
                        cursor: 'pointer',
                        textTransform: 'uppercase',
                      }}
                    >
                      {a.network}
                    </button>
                  ))}
              </div>

              {/* Override Toggle */}
              {activeVariant && (
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '13px',
                    fontWeight: 500,
                    cursor: 'pointer',
                    color: '#374151',
                  }}
                >
                  <input
                    data-testid="variant-override-checkbox"
                    type="checkbox"
                    checked={activeVariant.isOverridden}
                    onChange={(e) => handleToggleOverride(e.target.checked)}
                  />
                  Customize for {activeAccount.network.toUpperCase()}
                </label>
              )}
            </div>

            {/* Active Variant Editor */}
            {activeVariant && (
              <div>
                <textarea
                  data-testid="variant-copy-textarea"
                  rows={4}
                  value={effectiveCopy}
                  disabled={!activeVariant.isOverridden}
                  onChange={(e) => handleVariantCopyChange(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px',
                    borderRadius: '6px',
                    border: isOverLimit ? '2px solid #ef4444' : '1px solid #d1d5db',
                    backgroundColor: activeVariant.isOverridden ? '#ffffff' : '#f9fafb',
                    fontSize: '14px',
                    lineHeight: '1.5',
                    boxSizing: 'border-box',
                  }}
                />

                {/* Meter Bar */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginTop: '6px',
                    fontSize: '12px',
                  }}
                >
                  <span
                    data-testid="character-count-display"
                    style={{ color: isOverLimit ? '#ef4444' : '#6b7280', fontWeight: 500 }}
                  >
                    {charCount} / {charLimit} characters
                  </span>
                  <span
                    style={{
                      color: activeVariant.isOverridden ? '#2563eb' : '#9ca3af',
                      fontWeight: 500,
                    }}
                  >
                    {activeVariant.isOverridden
                      ? '⚡ Overridden from canonical'
                      : '🔗 Inheriting canonical copy'}
                  </span>
                </div>
                <div
                  style={{
                    width: '100%',
                    height: '4px',
                    backgroundColor: '#e5e7eb',
                    borderRadius: '2px',
                    marginTop: '4px',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${percentUsed}%`,
                      height: '100%',
                      backgroundColor: isOverLimit
                        ? '#ef4444'
                        : percentUsed > 90
                          ? '#f59e0b'
                          : '#10b981',
                      transition: 'width 0.2s ease',
                    }}
                  />
                </div>

                {/* Network Specific Controls */}
                {(activeAccount.network === 'mastodon' ||
                  activeAccount.network === 'activitypub') && (
                  <div style={{ marginTop: '12px' }}>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '12px',
                        fontWeight: 500,
                        color: '#4b5563',
                        marginBottom: '2px',
                      }}
                    >
                      Content Warning / Spoiler Banner
                    </label>
                    <input
                      data-testid="mastodon-cw-input"
                      type="text"
                      value={contentWarning}
                      onChange={(e) => setContentWarning(e.target.value)}
                      placeholder="Optional content warning..."
                      style={{
                        width: '100%',
                        padding: '6px',
                        borderRadius: '4px',
                        border: '1px solid #d1d5db',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                )}

                {activeAccount.network === 'pinterest' && (
                  <div style={{ marginTop: '12px' }}>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '12px',
                        fontWeight: 500,
                        color: '#4b5563',
                        marginBottom: '2px',
                      }}
                    >
                      Destination Board ID (Required)
                    </label>
                    <select
                      aria-label="Destination Board ID"
                      value={pinterestBoardId}
                      onChange={(e) => setPinterestBoardId(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '6px',
                        borderRadius: '4px',
                        border: '1px solid #d1d5db',
                        fontSize: '13px',
                      }}
                    >
                      <option value="board-announcements">Announcements & Releases</option>
                      <option value="board-guides">Design Systems & Architecture</option>
                    </select>
                  </div>
                )}

                {activeAccount.network === 'telegram' && (
                  <div style={{ marginTop: '12px' }}>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '12px',
                        fontWeight: 500,
                        color: '#4b5563',
                        marginBottom: '2px',
                      }}
                    >
                      Telegram Target Channel or Chat ID
                    </label>
                    <input
                      type="text"
                      value={telegramChatId}
                      onChange={(e) => setTelegramChatId(e.target.value)}
                      placeholder="@renegade_channel or -100123456789"
                      style={{
                        width: '100%',
                        padding: '6px',
                        borderRadius: '4px',
                        border: '1px solid #d1d5db',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                )}

                {activeAccount.network === 'discord' && (
                  <div style={{ marginTop: '12px' }}>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '12px',
                        fontWeight: 500,
                        color: '#4b5563',
                        marginBottom: '2px',
                      }}
                    >
                      Discord Webhook URL or Target Channel
                    </label>
                    <input
                      type="text"
                      value={discordWebhookUrl}
                      onChange={(e) => setDiscordWebhookUrl(e.target.value)}
                      placeholder="https://discord.com/api/webhooks/..."
                      style={{
                        width: '100%',
                        padding: '6px',
                        borderRadius: '4px',
                        border: '1px solid #d1d5db',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Fidelity Preview & Validation Checklist */}
        <div>
          {/* Preflight Validation Banner */}
          <div
            data-testid="validation-gate-banner"
            style={{
              backgroundColor: '#ffffff',
              borderRadius: '12px',
              border: '1px solid #e5e7eb',
              padding: '16px',
              marginBottom: '20px',
            }}
          >
            <h3
              style={{ fontSize: '14px', fontWeight: 600, color: '#111827', margin: '0 0 10px 0' }}
            >
              Pre-Flight Validation Gates
            </h3>
            {validationFindings.blockers.length === 0 ? (
              <div
                data-testid="validation-gate-passed"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  color: '#059669',
                  fontSize: '13px',
                  fontWeight: 500,
                }}
              >
                <span>✓</span> Local preview checks passed. Ready for draft review.
              </div>
            ) : (
              <div
                data-testid="validation-gate-blocked"
                style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}
              >
                {validationFindings.blockers.map((blocker, idx) => (
                  <div
                    key={idx}
                    data-testid={`validation-blocker-${idx}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      color: '#dc2626',
                      fontSize: '12px',
                      fontWeight: 500,
                    }}
                  >
                    <span>⚠</span> {blocker}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Live Fidelity Preview Card */}
          <div
            style={{
              backgroundColor: '#ffffff',
              borderRadius: '12px',
              border: '1px solid #e5e7eb',
              padding: '16px',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '12px',
              }}
            >
              <span
                style={{
                  fontSize: '13px',
                  fontWeight: 600,
                  color: '#374151',
                  textTransform: 'uppercase',
                }}
              >
                Local {activeAccount.network.toUpperCase()} Preview
              </span>
              <span style={{ fontSize: '11px', color: '#9ca3af' }}>Client Rendering Fidelity</span>
            </div>

            {/* Simulated Card Container */}
            <div
              style={{
                borderRadius: '8px',
                border: '1px solid #e2e8f0',
                backgroundColor: activeAccount.network === 'x' ? '#000000' : '#ffffff',
                color: activeAccount.network === 'x' ? '#ffffff' : '#0f172a',
                padding: '14px',
                fontSize: '14px',
                lineHeight: '1.4',
              }}
            >
              {/* Header */}
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px' }}
              >
                <div
                  style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: '50%',
                    backgroundColor: '#3b82f6',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#fff',
                    fontWeight: 'bold',
                    fontSize: '14px',
                  }}
                >
                  R
                </div>
                <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <div style={{ fontWeight: 'bold', fontSize: '13px' }}>Renegade CMoS</div>
                  <div
                    style={{
                      fontSize: '11px',
                      color: activeAccount.network === 'x' ? '#71767b' : '#64748b',
                    }}
                  >
                    {activeAccount.handle} · Just now
                  </div>
                </div>
              </div>

              {/* Spoiler Banner for Mastodon / ActivityPub */}
              {(activeAccount.network === 'mastodon' || activeAccount.network === 'activitypub') &&
                contentWarning && (
                  <div
                    style={{
                      padding: '6px 8px',
                      backgroundColor: '#f1f5f9',
                      borderRadius: '4px',
                      marginBottom: '8px',
                      fontSize: '12px',
                      fontWeight: 600,
                      color: '#334155',
                    }}
                  >
                    CW: {contentWarning}
                  </div>
                )}

              {/* Post Body */}
              <div
                data-testid="preview-post-body"
                style={{ whiteSpace: 'pre-wrap', marginBottom: '10px', fontSize: '13px' }}
              >
                {effectiveCopy}
              </div>

              {/* Media Preview */}
              {imageUrl && (
                <div
                  style={{
                    borderRadius: '6px',
                    overflow: 'hidden',
                    border: '1px solid #cbd5e1',
                    marginBottom: '8px',
                  }}
                >
                  <img
                    src={imageUrl}
                    alt="Preview"
                    style={{
                      width: '100%',
                      height: activeAccount.network === 'pinterest' ? '280px' : '180px',
                      objectFit: 'cover',
                      display: 'block',
                    }}
                  />
                </div>
              )}

              {/* Action Bar Simulation */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '8px',
                  justifyContent: 'space-around',
                  paddingTop: '8px',
                  borderTop: '1px solid #f1f5f9',
                  fontSize: '12px',
                  color: operatorPalette.light.muted,
                }}
              >
                <span>💬 Reply</span>
                <span>🔁 Repost</span>
                <span>❤️ Like</span>
                <span>🔗 Share</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      {/* ACQ-01G: network capability & limits reference salvaged from
          the retired /social-studio preview route. */}
      <NetworkReferencePanel />
      {/* SOI-02: inbound capability checks + sync health, fed by
          /api/admin/social/inbound. */}
      <SocialInboundPanel />
      {/* SOI-05: the unified operations inbox — queue, thread,
          composer, notes and team workflows over the SOI-02..04
          runtime, fed by /api/admin/social/inbox. */}
      <div id="social-publishing">
        <SocialPublishingPanel
          selectedDraftId={selectedDraftId || undefined}
          onSelectAccounts={setSelectedAccountIds}
        />
      </div>
      <div id="social-inbox">
        <SocialInboxPanel />
      </div>
      {/* SOI-07: listening streams, observations, alerts and the
          coverage dashboard, fed by /api/admin/social/listening. */}
      <div id="social-streams">
        <SocialListeningPanel />
      </div>
      {/* SOI-09: analytics — platform-reported and first-party
          numbers, labeled separately, unavailable never shown as
          zero — fed by /api/admin/social/analytics. */}
      <div id="social-analytics">
        <SocialAnalyticsPanel />
      </div>
      {/* SOI-10: advocacy — voluntary sharing of approved public
          content and the first-party conversion bridge, fed by
          /api/admin/social/advocacy. */}
      <div id="social-advocacy">
        <SocialAdvocacyPanel />
      </div>
      {/* SOI-13A: assisted X workbench — a view inside this command
          center, not another scheduler. */}
      <AssistedWorkbench />
    </div>
  )
}
