'use client'

import { resolveTheme } from './contracts'
import { compareBuilderDrafts } from './builder-draft-state'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'

import { VisualEditor } from '../presentation/VisualEditor'
import { ConversionReviewPanel } from '../presentation/ConversionReviewPanel'
import { DesignerHandoffPanel } from '../presentation/DesignerHandoffPanel'
import { NativeDesignPanel } from '../presentation/NativeDesignPanel'
import { AiDesignPanel } from '../presentation/AiDesignPanel'
import { filterStudioLists } from '../guided/finder'
import {
  BUILDER_SHORTCUTS,
  NOVICE_TASKS,
  type GuidanceMode,
  type NoviceTask,
} from '../guided/guidance'
import type { RevisionHistorySummary } from '../guided/history'
import { type LayoutBlock, type PageLayout, type TemplateInheritanceMode } from './page-builder'

type StudioOverview = {
  site?: { id: string; name: string; visibility?: string } | null
  pages: Array<{
    id: string
    name?: string
    path: string
    status: string
    revision: number
    themeId: string
    templateId?: string
    templateMode?: string
    templateVersion?: number
  }>
  templates: Array<{
    id: string
    name: string
    path: string
    status: string
    revision: number
    isRetired: boolean
    category: string
    usageCount: number
  }>
  globals: Array<{
    id: string
    name: string
    slot: string
    status: string
    revision: number
  }>
  patterns: Array<{
    id: string
    name: string
    category: string
    revision: number
  }>
  activeTheme: {
    id: string
    label: string
    version: string
  }
  /** The site package's derived responsive policy (SITE-02 PX-06);
   * null until the overview lands or when no theme state exists. */
  responsivePolicy?: 'core-responsive-v1' | 'core-responsive-v2' | null
  previewPresets: Array<{
    id: string
    label: string
    width: number
  }>
}

function toLayout(row: Record<string, unknown>): PageLayout {
  return {
    version: Number(row.layoutVersion ?? 1) as PageLayout['version'],
    id: String(row.id),
    siteId:
      typeof row.site === 'string' ? row.site : String((row.site as { id?: unknown })?.id ?? ''),
    spaceId: typeof row.space === 'string' ? row.space : undefined,
    name: typeof row.name === 'string' ? row.name : undefined,
    path: String(row.path),
    status: row.status === 'published' ? 'published' : 'draft',
    themeId: resolveTheme(String(row.themeId ?? '')).id,
    surface: (row.surface as PageLayout['surface']) ?? 'page',
    slot:
      row.slot === 'header' ||
      row.slot === 'footer' ||
      row.slot === 'announcement' ||
      row.slot === 'cta'
        ? row.slot
        : 'main',
    templateId: typeof row.templateId === 'string' ? row.templateId : undefined,
    templateVersion: typeof row.templateVersion === 'number' ? row.templateVersion : undefined,
    templateMode: row.templateMode as TemplateInheritanceMode,
    isRetired: row.isRetired === true,
    category: typeof row.category === 'string' ? row.category : undefined,
    blocks: Array.isArray(row.blocks) ? (row.blocks as PageLayout['blocks']) : [],
    unknownBlocks: Array.isArray(row.unknownBlocks)
      ? (row.unknownBlocks as PageLayout['blocks'])
      : [],
    revision: Number(row.revision ?? 1),
    publishedRevision:
      typeof row.publishedRevision === 'number' ? row.publishedRevision : undefined,
  }
}

export function BuilderShell({ layoutId }: { layoutId: string }) {
  const [layout, setLayout] = useState<PageLayout | null>(null)
  const [message, setMessage] = useState('Loading draft canvas…')
  const edits = useRef(0)
  const saving = useRef(false)
  const failedSave = useRef<PageLayout | null>(null)
  const accountAtOpen = useRef<string | null>(null)
  const [requiresSignIn, setRequiresSignIn] = useState(false)
  const [manualSaveOnly, setManualSaveOnly] = useState(false)
  const [lastSaved, setLastSaved] = useState<string>()
  const [visibility, setVisibility] = useState<string>()
  const [publishReview, setPublishReview] = useState<{
    layout: PageLayout
    revision: number
    edits: number
  } | null>(null)
  const [restoreReview, setRestoreReview] = useState(false)
  const publishTrigger = useRef<HTMLButtonElement>(null)
  const publishHeading = useRef<HTMLHeadingElement>(null)
  const [editorEpoch, setEditorEpoch] = useState(0)
  const [busy, setBusy] = useState(false)
  const [publishingNow, setPublishingNow] = useState(false)
  const [dirty, setDirty] = useState(false)
  const designApplyEdits = useRef(0)
  const [conflict, setConflict] = useState<PageLayout | null>(null)
  const [conflictVisibility, setConflictVisibility] = useState<string>()
  const [serverRevision, setServerRevision] = useState(0)

  // Studio navigation & presets state
  const [activeTab, setActiveTab] = useState<
    'canvas' | 'pages' | 'templates' | 'globals' | 'patterns'
  >('canvas')
  const [overview, setOverview] = useState<StudioOverview | null>(null)
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'tablet' | 'mobile'>('desktop')

  // Modal / action state
  const [newPatternName, setNewPatternName] = useState('')
  const [rollbackRev, setRollbackRev] = useState<number | ''>('')
  const [newPagePath, setNewPagePath] = useState('')
  const [newPageName, setNewPageName] = useState('')
  const [selectedTemplateId, setSelectedTemplateId] = useState('')
  const [selectedInheritanceMode, setSelectedInheritanceMode] =
    useState<TemplateInheritanceMode>('inherited')

  // SITE-02 PX-14 — guidance mode, task guide, studio finder,
  // shortcuts dialog, and the browsable revision-history list.
  const [guidanceMode, setGuidanceMode] = useState<GuidanceMode>(() => {
    if (typeof window === 'undefined') return 'guided'
    return window.localStorage.getItem('renegade-builder-guidance') === 'advanced'
      ? 'advanced'
      : 'guided'
  })
  const [guideOpen, setGuideOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [finderQuery, setFinderQuery] = useState('')
  const finderRef = useRef<HTMLInputElement>(null)
  const historyDetailsRef = useRef<HTMLDetailsElement>(null)
  const [historyEntries, setHistoryEntries] = useState<RevisionHistorySummary[] | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)

  const switchGuidanceMode = (mode: GuidanceMode) => {
    setGuidanceMode(mode)
    try {
      window.localStorage.setItem('renegade-builder-guidance', mode)
    } catch {
      // Storage unavailable (private mode): the mode still applies
      // for this session.
    }
  }

  const fetchHistory = useCallback(() => {
    void fetch(`/api/layouts/${layoutId}/history`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('unavailable'))))
      .then((data: { entries?: RevisionHistorySummary[] }) => {
        setHistoryEntries(Array.isArray(data.entries) ? data.entries : [])
        setHistoryError(null)
      })
      .catch(() => {
        setHistoryEntries(null)
        setHistoryError('Revision history is unavailable right now.')
      })
  }, [layoutId])

  const refreshOverview = useCallback((siteId: string) => {
    void fetch(`/api/layouts/overview?siteId=${encodeURIComponent(siteId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setOverview(data as StudioOverview)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    let active = true
    accountAtOpen.current = null
    void fetch('/api/users/me', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (active && data?.user?.id) accountAtOpen.current = String(data.user.id)
      })
      .catch(() => undefined)
    void fetch(`/api/page-layouts/${layoutId}`)
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((row: Record<string, unknown>) => {
        if (!active) return
        const loaded = toLayout(row)
        setVisibility(typeof row.visibility === 'string' ? row.visibility : undefined)
        setLastSaved(typeof row.updatedAt === 'string' ? row.updatedAt : undefined)
        setLayout(loaded)
        setServerRevision(loaded.revision)
        setDirty(false)
        setMessage('Draft changes stay private until explicitly published.')
        if (loaded.siteId) refreshOverview(loaded.siteId)
      })
      .catch(() => {
        if (active) setMessage('You do not have access to this layout or it is unavailable.')
      })
    return () => {
      active = false
    }
  }, [layoutId, refreshOverview])

  useEffect(() => {
    if (publishReview) publishHeading.current?.focus()
  }, [publishReview])

  const applyDraft = useCallback((next: PageLayout) => {
    edits.current += 1
    setLayout(next)
    setDirty(true)
    setPublishReview(null)
    setMessage('Unsaved draft changes.')
  }, [])

  const save = useCallback(
    async (next: PageLayout, publish = false) => {
      if (saving.current) return
      saving.current = true
      const savedEdits = edits.current
      setBusy(true)
      setPublishingNow(publish)
      try {
        if (requiresSignIn && (publish || !accountAtOpen.current)) {
          setMessage('The original account could not be verified. This draft has not been saved.')
          return
        }
        const response = await fetch(`/api/layouts/${next.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            layout: next,
            publish,
            expectedRevision: serverRevision,
            expectedEditorId: requiresSignIn ? accountAtOpen.current : undefined,
          }),
        })
        const body = (await response.json()) as {
          layout?: Record<string, unknown>
          current?: Record<string, unknown>
          error?: string
          details?: string[]
        }
        if (response.status === 401 || response.status === 403) {
          if (response.status === 401) setRequiresSignIn(true)
          setManualSaveOnly(true)
          failedSave.current = next
          setMessage(
            response.status === 401
              ? 'Session ended. Sign in as the original account in another tab, then choose Save Draft here.'
              : 'Your account cannot save this draft. No changes were saved.',
          )
          return
        }
        if (response.status === 409 && body.current) {
          setConflictVisibility(
            typeof body.current.visibility === 'string' ? body.current.visibility : undefined,
          )
          setConflict(toLayout(body.current))
          setManualSaveOnly(true)
          setMessage('A newer server draft exists. Your edits are still in this tab.')
          return
        }
        if (!response.ok || !body.layout) {
          setManualSaveOnly(true)
          failedSave.current = next
        }
        if (response.ok && body.layout) {
          setRequiresSignIn(false)
          setManualSaveOnly(false)
          setLastSaved(
            typeof body.layout.updatedAt === 'string' ? body.layout.updatedAt : undefined,
          )
          setVisibility(
            typeof body.layout.visibility === 'string' ? body.layout.visibility : undefined,
          )
          failedSave.current = null
          const saved = toLayout(body.layout)
          if (edits.current === savedEdits) {
            setLayout(saved)
            setDirty(false)
          }
          setServerRevision(saved.revision)
          if (saved.siteId) refreshOverview(saved.siteId)
        }
        setMessage(
          response.ok && body.layout
            ? publish
              ? 'Published successfully. Your site and page visibility settings still apply.'
              : 'Draft saved. The published version did not change.'
            : [body.error ?? 'Could not save this layout.', ...(body.details ?? [])].join(' '),
        )
      } catch {
        failedSave.current = next
        setManualSaveOnly(true)
        setMessage('Network error while saving layout. Your changes are unsaved; retry Save Draft.')
      } finally {
        saving.current = false
        setPublishingNow(false)
        setBusy(false)
      }
    },
    [serverRevision, refreshOverview, requiresSignIn],
  )

  useEffect(() => {
    if (
      !layout ||
      !dirty ||
      busy ||
      conflict ||
      manualSaveOnly ||
      publishReview ||
      failedSave.current === layout
    )
      return
    const timer = window.setTimeout(() => void save(layout, false), 1200)
    return () => window.clearTimeout(timer)
  }, [layout, dirty, busy, conflict, manualSaveOnly, publishReview, save])

  // PX-14: the studio lists, filtered by the finder query.
  const filteredOverview = overview
    ? filterStudioLists(
        {
          pages: overview.pages,
          templates: overview.templates,
          globals: overview.globals,
          patterns: overview.patterns,
        },
        finderQuery,
      )
    : null

  // PX-14: shell keyboard shortcuts — exactly the ones the shortcuts
  // dialog lists. Ctrl/⌘+K focuses the finder (switching to the Pages
  // tab from the canvas); Ctrl/⌘+S saves the current draft; Esc
  // closes the shortcuts dialog.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && shortcutsOpen) {
        setShortcutsOpen(false)
        return
      }
      if (!(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        if (activeTab === 'canvas') setActiveTab('pages')
        window.requestAnimationFrame(() => finderRef.current?.focus())
      } else if (key === 's') {
        event.preventDefault()
        if (layout && !busy && !conflict) void save(layout, false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeTab, shortcutsOpen, layout, busy, conflict, save])

  // PX-14: run a novice task's shell action (the guide teaches; the
  // user still performs every edit themselves).
  const runTaskAction = (task: NoviceTask) => {
    const action = task.action
    if (action.type === 'tab') {
      setActiveTab(action.tab)
    } else if (action.type === 'viewport') {
      setPreviewViewport(action.viewport)
      setActiveTab('canvas')
    } else if (action.type === 'panel' && action.panel === 'history') {
      const details = historyDetailsRef.current
      if (details) {
        details.open = true
        fetchHistory()
        details.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    }
    // 'link' actions render as real anchors in the guide panel.
  }

  useEffect(() => {
    if (!dirty) return
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    const navigate = (event: MouseEvent) => {
      const anchor = (event.target as Element).closest('a')
      if (
        anchor &&
        anchor.target !== '_blank' &&
        !window.confirm('Leave with unsaved layout changes?')
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('beforeunload', unload)
    document.addEventListener('click', navigate, true)
    return () => {
      window.removeEventListener('beforeunload', unload)
      document.removeEventListener('click', navigate, true)
    }
  }, [dirty])

  // Pattern saving
  const handleSavePattern = async () => {
    if (!layout || !newPatternName.trim()) return
    setBusy(true)
    try {
      const res = await fetch('/api/layouts/patterns', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          siteId: layout.siteId,
          name: newPatternName.trim(),
          themeId: layout.themeId,
          blocks: layout.blocks,
        }),
      })
      if (res.ok) {
        setMessage(`Pattern "${newPatternName}" saved!`)
        setNewPatternName('')
        refreshOverview(layout.siteId)
        setActiveTab('patterns')
      } else {
        setMessage('Failed to save pattern.')
      }
    } catch {
      setMessage('Error saving pattern.')
    } finally {
      setBusy(false)
    }
  }

  // Insert pattern
  const handleInsertPattern = async (patternId: string, mode: 'snapshot' | 'linked') => {
    if (!layout) return
    setBusy(true)
    try {
      const res = await fetch('/api/layouts/patterns', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'instantiate',
          siteId: layout.siteId,
          patternId,
          mode,
        }),
      })
      const data = (await res.json()) as { blocks?: LayoutBlock[] }
      if (res.ok && Array.isArray(data.blocks)) {
        const nextBlocks = [...layout.blocks, ...data.blocks]
        const updated = { ...layout, blocks: nextBlocks, revision: layout.revision + 1 }
        applyDraft(updated)
        setActiveTab('canvas')
        setMessage(`Pattern inserted as ${mode}.`)
      }
    } catch {
      setMessage('Error inserting pattern.')
    } finally {
      setBusy(false)
    }
  }

  // Rollback layout to target revision
  const handleRollback = async () => {
    if (!layout || dirty || busy || conflict || typeof rollbackRev !== 'number') return
    setRestoreReview(false)
    setBusy(true)
    try {
      const res = await fetch(`/api/layouts/${layout.id}/rollback`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targetRevision: rollbackRev,
          expectedRevision: serverRevision,
          publish: false,
        }),
      })
      const data = (await res.json()) as { layout?: Record<string, unknown>; error?: string }
      if (res.ok && data.layout) {
        const rolledBack = toLayout(data.layout)
        setEditorEpoch((value) => value + 1)
        setLayout(rolledBack)
        setServerRevision(rolledBack.revision)
        setDirty(false)
        setLastSaved(typeof data.layout.updatedAt === 'string' ? data.layout.updatedAt : undefined)
        setMessage(
          `Rolled back to revision ${rollbackRev} as a draft. The published version did not change.`,
        )
        setRollbackRev('')
        setActiveTab('canvas')
        fetchHistory()
      } else {
        setMessage(data.error ?? 'Rollback failed.')
      }
    } catch {
      setMessage('Error during rollback.')
    } finally {
      setBusy(false)
    }
  }

  // Create page from template
  const handleCreatePageFromTemplate = async () => {
    if (!layout || !newPagePath.trim() || !newPageName.trim()) return
    setBusy(true)
    try {
      const res = await fetch('/api/layouts/templates', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: selectedTemplateId ? 'create-page' : 'create-blank-page',
          siteId: layout.siteId,
          path: newPagePath.startsWith('/') ? newPagePath : `/${newPagePath}`,
          name: newPageName.trim(),
          themeId: layout.themeId,
          templateId: selectedTemplateId || undefined,
          templateMode: selectedInheritanceMode,
        }),
      })
      const data = (await res.json()) as { page?: Record<string, unknown>; error?: string }
      if (res.ok && data.page) {
        setMessage(
          `Draft page "${newPageName}" created. Open it from Site Pages to edit or preview.`,
        )
        setNewPagePath('')
        setNewPageName('')
        refreshOverview(layout.siteId)
        setActiveTab('pages')
      } else {
        setMessage(data.error ?? 'Failed to create page.')
      }
    } catch {
      setMessage('Error creating page from template.')
    } finally {
      setBusy(false)
    }
  }

  // Retire template
  const handleRetireTemplate = async (templateId: string) => {
    if (!layout) return
    setBusy(true)
    try {
      const res = await fetch('/api/layouts/templates', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'retire',
          siteId: layout.siteId,
          templateId,
        }),
      })
      if (res.ok) {
        setMessage('Template retired.')
        refreshOverview(layout.siteId)
      }
    } finally {
      setBusy(false)
    }
  }

  if (!layout) {
    return (
      <main className="max-w-4xl mx-auto px-6 py-24 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-stone-100 dark:bg-stone-800 flex items-center justify-center mx-auto text-xl">
          🎨
        </div>
        <h2 className="text-xl font-bold text-stone-900 dark:text-stone-100">{message}</h2>
        <p className="text-xs text-stone-500 font-mono">Layout ID: {layoutId}</p>
        <div className="pt-4">
          <Link href="/" className="btn btn-secondary text-xs">
            &larr; Return to Home
          </Link>
        </div>
      </main>
    )
  }

  return (
    <main className="min-h-screen flex flex-col bg-stone-100 dark:bg-stone-950">
      {/* Studio Top Navigation & Control Bar */}
      <div className="glass-panel border-b border-stone-200 dark:border-stone-800 px-6 py-3 flex flex-wrap items-center justify-between gap-4 sticky top-16 z-40">
        <div className="flex items-center gap-4">
          <Link
            href={`/admin/collections/page-layouts/${layout.id}`}
            className="text-xs text-stone-500 hover:text-stone-900 dark:hover:text-stone-100"
          >
            &larr; Back to Page (admin)
          </Link>
          <div className="flex items-center gap-2">
            <span className="font-bold text-sm text-stone-900 dark:text-stone-100">
              {layout.name || layout.path}
            </span>
            <span
              className={`badge text-[10px] ${
                layout.status === 'published' ? 'badge-brand' : 'badge-neutral'
              }`}
            >
              {layout.status}
            </span>
            <span className="badge badge-neutral text-[10px] capitalize">
              {layout.surface ?? 'page'} : {layout.slot ?? 'main'}
            </span>
            <span className="font-mono text-xs text-stone-500">Rev #{layout.revision}</span>
          </div>
        </div>

        {/* Studio Navigator Tabs */}
        <div
          data-testid="studio-navigator"
          className="flex items-center gap-1 bg-stone-200 dark:bg-stone-800 p-1 rounded-xl text-xs"
        >
          <button
            type="button"
            onClick={() => setActiveTab('canvas')}
            className={`px-3 py-1 rounded-lg font-medium transition-all ${
              activeTab === 'canvas'
                ? 'bg-white dark:bg-stone-900 shadow-sm text-stone-900 dark:text-stone-100'
                : 'text-stone-600 dark:text-stone-400 hover:text-stone-900'
            }`}
          >
            Canvas
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('pages')}
            className={`px-3 py-1 rounded-lg font-medium transition-all ${
              activeTab === 'pages'
                ? 'bg-white dark:bg-stone-900 shadow-sm text-stone-900 dark:text-stone-100'
                : 'text-stone-600 dark:text-stone-400 hover:text-stone-900'
            }`}
          >
            Pages {overview?.pages ? `(${overview.pages.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('templates')}
            className={`px-3 py-1 rounded-lg font-medium transition-all ${
              activeTab === 'templates'
                ? 'bg-white dark:bg-stone-900 shadow-sm text-stone-900 dark:text-stone-100'
                : 'text-stone-600 dark:text-stone-400 hover:text-stone-900'
            }`}
          >
            Templates {overview?.templates ? `(${overview.templates.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('globals')}
            className={`px-3 py-1 rounded-lg font-medium transition-all ${
              activeTab === 'globals'
                ? 'bg-white dark:bg-stone-900 shadow-sm text-stone-900 dark:text-stone-100'
                : 'text-stone-600 dark:text-stone-400 hover:text-stone-900'
            }`}
          >
            Globals {overview?.globals ? `(${overview.globals.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('patterns')}
            className={`px-3 py-1 rounded-lg font-medium transition-all ${
              activeTab === 'patterns'
                ? 'bg-white dark:bg-stone-900 shadow-sm text-stone-900 dark:text-stone-100'
                : 'text-stone-600 dark:text-stone-400 hover:text-stone-900'
            }`}
          >
            Patterns {overview?.patterns ? `(${overview.patterns.length})` : ''}
          </button>
        </div>

        {/* Controls & Actions */}
        <div className="flex items-center gap-3">
          {/* PX-14: guidance mode toggle (progressive disclosure) */}
          <div
            className="flex items-center gap-1 border border-stone-300 dark:border-stone-700 rounded-lg p-0.5 bg-white dark:bg-stone-900"
            role="group"
            aria-label="Builder guidance mode"
          >
            <button
              type="button"
              aria-pressed={guidanceMode === 'guided'}
              onClick={() => switchGuidanceMode('guided')}
              className={`px-2 py-0.5 text-[10px] rounded ${guidanceMode === 'guided' ? 'bg-stone-200 dark:bg-stone-800 font-bold' : ''}`}
            >
              Guided
            </button>
            <button
              type="button"
              aria-pressed={guidanceMode === 'advanced'}
              onClick={() => switchGuidanceMode('advanced')}
              className={`px-2 py-0.5 text-[10px] rounded ${guidanceMode === 'advanced' ? 'bg-stone-200 dark:bg-stone-800 font-bold' : ''}`}
            >
              Advanced
            </button>
          </div>
          <button
            type="button"
            aria-expanded={guideOpen}
            onClick={() => setGuideOpen((open) => !open)}
            className="btn btn-secondary text-xs px-3 py-1.5"
          >
            🧭 Task guide
          </button>
          <button
            type="button"
            aria-expanded={shortcutsOpen}
            onClick={() => setShortcutsOpen((open) => !open)}
            className="btn btn-secondary text-xs px-3 py-1.5"
          >
            ⌨ Shortcuts
          </button>
          <label className="text-xs flex items-center gap-1">
            <span className="text-stone-500">Theme:</span>
            <select
              aria-label="Compatible theme"
              value={layout.themeId}
              onChange={(event) => {
                applyDraft({
                  ...layout,
                  themeId: resolveTheme(event.target.value).id,
                  revision: layout.revision + 1,
                })
              }}
              className="text-xs bg-white dark:bg-stone-900 border border-stone-300 dark:border-stone-700 rounded px-2 py-1"
            >
              <option value="neutral-starter">Neutral Starter</option>
              <option value="renegade-party">Renegade Party</option>
            </select>
          </label>

          {/* Responsive Preview Controls */}
          <div className="flex items-center gap-1 border border-stone-300 dark:border-stone-700 rounded-lg p-0.5 bg-white dark:bg-stone-900">
            <button
              type="button"
              aria-label="Desktop preview"
              aria-pressed={previewViewport === 'desktop'}
              onClick={() => setPreviewViewport('desktop')}
              className={`px-2 py-0.5 text-[10px] rounded ${previewViewport === 'desktop' ? 'bg-stone-200 dark:bg-stone-800 font-bold' : ''}`}
            >
              Desktop
            </button>
            <button
              type="button"
              aria-label="Tablet preview"
              aria-pressed={previewViewport === 'tablet'}
              onClick={() => setPreviewViewport('tablet')}
              className={`px-2 py-0.5 text-[10px] rounded ${previewViewport === 'tablet' ? 'bg-stone-200 dark:bg-stone-800 font-bold' : ''}`}
            >
              Tablet
            </button>
            <button
              type="button"
              aria-label="Mobile preview"
              aria-pressed={previewViewport === 'mobile'}
              onClick={() => setPreviewViewport('mobile')}
              className={`px-2 py-0.5 text-[10px] rounded ${previewViewport === 'mobile' ? 'bg-stone-200 dark:bg-stone-800 font-bold' : ''}`}
            >
              Mobile
            </button>
          </div>

          <Link
            href={`/builder/${layout.id}/preview?viewport=${previewViewport}`}
            target="_blank"
            aria-disabled={dirty || busy || !!conflict}
            onClick={(event) => {
              if (dirty || busy || conflict) {
                event.preventDefault()
                setMessage('Save your draft before opening its preview.')
              }
            }}
            className="btn btn-secondary text-xs px-3 py-1.5"
          >
            Preview Draft ({previewViewport})
          </Link>

          <span
            role="status"
            aria-live="polite"
            className="text-xs text-stone-600 dark:text-stone-400 font-mono"
          >
            {message}
          </span>
          {dirty ? <span className="text-xs font-medium">Unsaved changes</span> : null}
          {lastSaved && Number.isFinite(Date.parse(lastSaved)) ? (
            <span className="text-xs">
              Last saved: <time dateTime={lastSaved}>{new Date(lastSaved).toLocaleString()}</time>
            </span>
          ) : null}
          {requiresSignIn ? (
            <Link href="/login" target="_blank" rel="noreferrer">
              Sign in in a new tab
            </Link>
          ) : null}
          <button
            type="button"
            disabled={busy || !!conflict}
            onClick={() => void save(layout, false)}
            className="btn btn-secondary text-xs px-3.5 py-1.5"
          >
            {busy ? 'Saving...' : 'Save Draft'}
          </button>
          <button
            type="button"
            ref={publishTrigger}
            disabled={busy || !!conflict || requiresSignIn || manualSaveOnly || !!publishReview}
            onClick={() =>
              setPublishReview({ layout, revision: serverRevision, edits: edits.current })
            }
            className="btn btn-primary text-xs px-4 py-1.5"
          >
            {publishingNow ? 'Publishing...' : 'Publish Live'}
          </button>
        </div>
      </div>

      {/* PX-14: novice task guide */}
      {guideOpen ? (
        <section
          aria-label="Task guide"
          className="border-b border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-6 py-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-stone-900 dark:text-stone-100">
              What do you want to do?
            </h2>
            <button
              type="button"
              onClick={() => setGuideOpen(false)}
              className="btn btn-secondary text-xs"
            >
              Close guide
            </button>
          </div>
          <p className="text-xs text-stone-500 mt-1">
            Plain-language walkthroughs for the everyday jobs. The guide points you to the right
            surface — you make every change yourself, and drafts never go live until you publish.
            {guidanceMode === 'guided'
              ? ' You are in Guided mode: advanced fields (like Interactions) are hidden until you switch to Advanced.'
              : ' You are in Advanced mode: every field is offered.'}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 mt-3">
            {NOVICE_TASKS.map((task) => (
              <article
                key={task.id}
                className="rounded-xl border border-stone-200 dark:border-stone-800 p-4 space-y-2"
              >
                <h3 className="text-xs font-bold text-stone-900 dark:text-stone-100">
                  {task.title}
                </h3>
                <p className="text-xs text-stone-500">{task.summary}</p>
                <ol className="list-decimal pl-4 space-y-1 text-xs text-stone-600 dark:text-stone-400">
                  {task.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                {task.action.type === 'link' ? (
                  <a href={task.action.href} className="btn btn-secondary text-xs">
                    {task.actionLabel}
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => runTaskAction(task)}
                    className="btn btn-secondary text-xs"
                  >
                    {task.actionLabel}
                  </button>
                )}
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {/* PX-14: keyboard shortcuts dialog — lists only wired shortcuts */}
      {shortcutsOpen ? (
        <section
          role="dialog"
          aria-label="Keyboard shortcuts"
          className="border-b border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-6 py-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-stone-900 dark:text-stone-100">
              Keyboard shortcuts
            </h2>
            <button
              type="button"
              onClick={() => setShortcutsOpen(false)}
              className="btn btn-secondary text-xs"
            >
              Close
            </button>
          </div>
          <ul className="mt-2 space-y-1 text-xs text-stone-600 dark:text-stone-400">
            {BUILDER_SHORTCUTS.map((shortcut) => (
              <li key={shortcut.keys} className="flex items-center gap-3">
                <kbd className="font-mono bg-stone-100 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 rounded px-2 py-0.5 text-[11px]">
                  {shortcut.keys}
                </kbd>
                <span>{shortcut.description}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* PX-14: studio finder (visible on the list tabs) */}
      {activeTab !== 'canvas' ? (
        <div className="border-b border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-6 py-3 flex items-center gap-3">
          <label
            className="text-xs font-medium text-stone-600 dark:text-stone-400"
            htmlFor="studio-finder"
          >
            Find
          </label>
          <input
            id="studio-finder"
            ref={finderRef}
            type="search"
            value={finderQuery}
            onChange={(event) => setFinderQuery(event.target.value)}
            placeholder="Search pages, templates, globals, patterns… (Ctrl/⌘+K)"
            className="text-xs border border-stone-300 dark:border-stone-700 rounded-lg p-2 bg-transparent flex-1 max-w-md"
          />
          {finderQuery && filteredOverview ? (
            <span role="status" className="text-xs text-stone-500">
              Pages {filteredOverview.counts.pages.shown}/{filteredOverview.counts.pages.total} ·
              Templates {filteredOverview.counts.templates.shown}/
              {filteredOverview.counts.templates.total} · Globals{' '}
              {filteredOverview.counts.globals.shown}/{filteredOverview.counts.globals.total} ·
              Patterns {filteredOverview.counts.patterns.shown}/
              {filteredOverview.counts.patterns.total}
            </span>
          ) : null}
        </div>
      ) : null}

      {publishReview ? (
        <section
          aria-labelledby="review-publication-title"
          className="border-b px-6 py-4 space-y-2"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setPublishReview(null)
              window.requestAnimationFrame(() => publishTrigger.current?.focus())
            }
          }}
        >
          <h2 ref={publishHeading} tabIndex={-1} id="review-publication-title">
            Review publication
          </h2>
          <p>
            Site:{' '}
            {overview?.site?.id === layout.siteId ? overview.site.name : 'Site details unavailable'}
          </p>
          <p>
            Path: {publishReview.layout.path} · Page visibility: {visibility ?? 'Not verified'}
          </p>
          <p>
            Site visibility:{' '}
            {overview?.site?.id === layout.siteId
              ? (overview.site.visibility ?? 'Not verified')
              : 'Not verified'}
          </p>
          <p>
            Applies now, not on a schedule. This replaces the published version of this layout; it
            does not change who can view the site. The server still checks publication blockers.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !!conflict || !visibility || overview?.site?.id !== layout.siteId}
            onClick={() => {
              if (
                publishReview.revision !== serverRevision ||
                publishReview.edits !== edits.current
              ) {
                setPublishReview(null)
                setMessage('The draft changed. Review publication again.')
                return
              }
              setPublishReview(null)
              void save(publishReview.layout, true)
            }}
          >
            Confirm publish
          </button>{' '}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setPublishReview(null)
              window.requestAnimationFrame(() => publishTrigger.current?.focus())
            }}
          >
            Cancel publication
          </button>
          {!visibility || overview?.site?.id !== layout.siteId ? (
            <p role="status">
              Publication is unavailable until this site and page visibility can be checked.
            </p>
          ) : null}
        </section>
      ) : null}

      {conflict ? (
        <div
          role="alert"
          className="border-b border-amber-300 bg-amber-50 px-6 py-3 text-sm text-amber-950 flex items-center justify-between"
        >
          <span>
            Save conflict: server revision {conflict.revision} is newer. Your edits remain in this
            tab only. Your draft has {layout.blocks.length} blocks; the server draft has{' '}
            {conflict.blocks.length}. Reloading uses the server draft and discards this tab’s
            changes.
          </span>
          <details>
            <summary>Compare draft blocks</summary>
            {Object.entries(compareBuilderDrafts(layout.blocks, conflict.blocks)).map(
              ([group, names]) => (
                <p key={group}>
                  {group === 'localOnly'
                    ? 'Only in this tab'
                    : group === 'serverOnly'
                      ? 'Only in server draft'
                      : 'Changed or reordered'}
                  : {names.length ? names.slice(0, 10).join(', ') : 'None'}
                  {names.length > 10 ? ` and ${names.length - 10} more` : ''}
                </p>
              ),
            )}
          </details>
          <button
            type="button"
            className="underline font-medium"
            onClick={() => {
              setEditorEpoch((value) => value + 1)
              setLayout(conflict)
              setVisibility(conflictVisibility)
              setServerRevision(conflict.revision)
              setConflict(null)
              setDirty(false)
              setManualSaveOnly(false)
              setLastSaved(undefined)
            }}
          >
            Reload server version
          </button>
          <button
            type="button"
            className="underline font-medium"
            onClick={() => {
              setServerRevision(conflict.revision)
              setLayout({ ...layout, unknownBlocks: conflict.unknownBlocks })
              setVisibility(conflictVisibility)
              setConflict(null)
              setDirty(true)
              setManualSaveOnly(true)
              setMessage(
                'Your edits are still unsaved. Save Draft will replace the working server draft, not the published version.',
              )
            }}
          >
            Keep my edits for an explicit save
          </button>
        </div>
      ) : null}

      {(!layout.surface || layout.surface === 'page') &&
      (!layout.slot || layout.slot === 'main') &&
      !layout.isRetired ? (
        <NativeDesignPanel
          key={'native-design:' + layoutId}
          layout={layout}
          responsivePolicy={overview?.responsivePolicy ?? undefined}
          canApply={!busy && !conflict && !requiresSignIn}
          onApply={(next) => {
            applyDraft(next)
            setEditorEpoch((value) => value + 1)
          }}
        />
      ) : null}

      {(!layout.surface || layout.surface === 'page') &&
      (!layout.slot || layout.slot === 'main') &&
      !layout.isRetired ? (
        <AiDesignPanel
          key={'ai-design:' + layoutId}
          layout={layout}
          disabled={dirty || busy || !!conflict || requiresSignIn}
          onApplying={(applying) => {
            if (applying) designApplyEdits.current = edits.current
            setBusy(applying)
          }}
          onApplied={async () => {
            const response = await fetch('/api/page-layouts/' + encodeURIComponent(layoutId), {
              cache: 'no-store',
            })
            if (!response.ok) {
              setMessage('AI draft was saved. Reload the editor before editing again.')
              setManualSaveOnly(true)
              return
            }
            const row = (await response.json()) as Record<string, unknown>
            const saved = toLayout(row)
            if (designApplyEdits.current !== edits.current) {
              setConflict(saved)
              setMessage(
                'AI draft saved on the server. Your newer local edits were preserved; resolve the draft conflict.',
              )
              return
            }
            setEditorEpoch((value) => value + 1)
            setLayout(saved)
            setServerRevision(saved.revision)
            setDirty(false)
            setLastSaved(typeof row.updatedAt === 'string' ? row.updatedAt : undefined)
            setPublishReview(null)
            setMessage('AI proposal saved as draft. Review the page before publishing.')
            refreshOverview(saved.siteId)
            fetchHistory()
          }}
        />
      ) : null}

      {(!layout.surface || layout.surface === 'page') &&
      (!layout.slot || layout.slot === 'main') ? (
        <DesignerHandoffPanel
          key={`designer:${layoutId}:${serverRevision}`}
          layoutId={layoutId}
          revision={serverRevision}
          canApply={!dirty && !busy && !conflict && !requiresSignIn}
          onApplying={(applying) => {
            if (applying) designApplyEdits.current = edits.current
            setBusy(applying)
          }}
          onApplied={(row, applied) => {
            const saved = toLayout(row)
            if (designApplyEdits.current !== edits.current) {
              setConflict(saved)
              setMessage(
                'Design applied on the server. Your newer local edits were preserved; resolve the draft conflict.',
              )
              return
            }
            setEditorEpoch((value) => value + 1)
            setLayout(saved)
            setServerRevision(saved.revision)
            setDirty(false)
            setLastSaved(typeof row.updatedAt === 'string' ? row.updatedAt : undefined)
            setPublishReview(null)
            setMessage(
              applied
                ? 'Design applied to draft. Review conversion items before publishing.'
                : 'This exact design was already applied. No duplicate blocks created.',
            )
            fetchHistory()
          }}
        />
      ) : null}
      <ConversionReviewPanel
        key={`conversion-review:${layoutId}:${serverRevision}`}
        layoutId={layoutId}
        blocks={(layout.blocks ?? []).map((block) => ({
          id: block.id,
          component: block.component,
        }))}
        onLocate={(item) =>
          setMessage(
            `Conversion region ${item.location} (${item.blockName ?? 'freeform'}) maps to block ${item.targetIds.join(', ') || '—'} in this draft.`,
          )
        }
      />

      {(layout.unknownBlocks?.length ?? 0) > 0 ? (
        <div
          role="status"
          className="border-b border-rose-300 bg-rose-50 px-6 py-3 text-sm text-rose-950"
        >
          Repair required: {layout.unknownBlocks?.length} section(s) use removed or incompatible
          components. Their data is preserved and public rendering uses a safe unavailable-section
          fallback.
        </div>
      ) : null}

      <details
        className="px-6 py-3"
        ref={historyDetailsRef}
        onToggle={(event) => {
          if ((event.target as HTMLDetailsElement).open) fetchHistory()
        }}
      >
        <summary>Revision history and rollback</summary>
        {/* PX-14: browsable revision history (summaries only — the
            stored block payloads are never sent to this list). */}
        <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-6 space-y-4 mt-3">
          <h3 className="text-sm font-bold text-stone-900 dark:text-stone-100">Revision history</h3>
          {historyError ? (
            <p role="alert" className="text-xs text-rose-700">
              {historyError}
            </p>
          ) : historyEntries === null ? (
            <p role="status" className="text-xs text-stone-500">
              Loading revision history…
            </p>
          ) : historyEntries.length === 0 ? (
            <p className="text-xs text-stone-500">No earlier revisions are recorded yet.</p>
          ) : (
            <ul className="divide-y divide-stone-100 dark:divide-stone-800">
              {historyEntries.map((entry) => (
                <li key={entry.revision} className="py-2 flex flex-wrap items-center gap-3 text-xs">
                  <span className="font-mono font-bold">Rev #{entry.revision}</span>
                  <span className="capitalize">{entry.action.replace(/-/g, ' ')}</span>
                  {entry.savedAt && Number.isFinite(Date.parse(entry.savedAt)) ? (
                    <time dateTime={entry.savedAt}>{new Date(entry.savedAt).toLocaleString()}</time>
                  ) : null}
                  <span className="text-stone-500">{entry.blockCount} section(s)</span>
                  {entry.isCurrent ? (
                    <span className="badge badge-brand text-[10px]">Current draft</span>
                  ) : null}
                  {entry.isPublished ? (
                    <span className="badge badge-neutral text-[10px]">Published</span>
                  ) : null}
                  {!entry.isCurrent ? (
                    <button
                      type="button"
                      disabled={busy || dirty || !!conflict}
                      onClick={() => {
                        setRollbackRev(entry.revision)
                        setRestoreReview(true)
                      }}
                      className="btn btn-secondary btn-xs"
                    >
                      Restore as draft
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {dirty ? (
            <p className="text-xs text-stone-500">
              Save or resolve the working draft before restoring a revision.
            </p>
          ) : null}
        </div>
        {/* Rollback Current Layout Form */}
        <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-6 space-y-4">
          <h3 className="text-sm font-bold text-stone-900 dark:text-stone-100">
            Rollback Current Document
          </h3>
          <p className="text-xs text-stone-500">
            Restore this layout to a previous revision number from its audit trail.
          </p>
          <div className="flex items-center gap-3">
            <input
              type="number"
              min={1}
              max={layout.revision - 1}
              aria-label="Target revision number"
              placeholder="Target Revision Number"
              value={rollbackRev}
              onChange={(e) => setRollbackRev(e.target.value ? Number(e.target.value) : '')}
              className="text-xs border border-stone-300 dark:border-stone-700 rounded-lg p-2 bg-transparent w-48"
            />
            <button
              type="button"
              disabled={
                busy ||
                dirty ||
                !!conflict ||
                typeof rollbackRev !== 'number' ||
                rollbackRev < 1 ||
                rollbackRev >= serverRevision
              }
              onClick={() => setRestoreReview(true)}
              className="btn btn-secondary text-xs"
            >
              Rollback Revision
            </button>
            {dirty ? <p>Save or resolve the working draft before restoring a revision.</p> : null}
            {restoreReview ? (
              <div role="group" aria-label="Review revision restore">
                <p>
                  Restore revision {rollbackRev} as a new working draft? The published version will
                  remain unchanged.
                </p>
                <button
                  type="button"
                  disabled={busy || dirty || !!conflict}
                  onClick={() => void handleRollback()}
                >
                  Confirm draft restore
                </button>{' '}
                <button type="button" onClick={() => setRestoreReview(false)}>
                  Cancel restore
                </button>
              </div>
            ) : null}
          </div>
        </div>{' '}
      </details>

      {/* Pages Navigator Panel */}
      {activeTab === 'pages' ? (
        <div className="max-w-5xl mx-auto w-full p-8 space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold text-stone-900 dark:text-stone-100">Site Pages</h2>
            <button
              type="button"
              onClick={() => setActiveTab('canvas')}
              className="btn btn-secondary text-xs"
            >
              Back to Canvas
            </button>
          </div>
          <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 overflow-hidden shadow-sm">
            <table className="w-full text-left text-xs">
              <thead className="bg-stone-50 dark:bg-stone-800 text-stone-600 dark:text-stone-400 border-b border-stone-200 dark:border-stone-700">
                <tr>
                  <th className="p-4">Path</th>
                  <th className="p-4">Title / Name</th>
                  <th className="p-4">Status</th>
                  <th className="p-4">Template Mode</th>
                  <th className="p-4">Revision</th>
                  <th className="p-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
                {filteredOverview?.pages.map((p) => (
                  <tr key={p.id} className="hover:bg-stone-50/50 dark:hover:bg-stone-800/50">
                    <td className="p-4 font-mono font-medium">{p.path}</td>
                    <td className="p-4">{p.name || '—'}</td>
                    <td className="p-4">
                      <span
                        className={`badge text-[10px] ${p.status === 'published' ? 'badge-brand' : 'badge-neutral'}`}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="p-4">
                      {p.templateId ? (
                        <span className="badge badge-neutral text-[10px] capitalize">
                          {p.templateMode || 'inherited'} (v{p.templateVersion ?? 1})
                        </span>
                      ) : (
                        <span className="text-stone-400">—</span>
                      )}
                    </td>
                    <td className="p-4 font-mono">#{p.revision}</td>
                    <td className="p-4 text-right space-x-2">
                      <a href={`/builder/${p.id}`} className="btn btn-secondary btn-xs">
                        Open
                      </a>
                      <a
                        href={`/builder/${p.id}/preview`}
                        target="_blank"
                        className="btn btn-secondary btn-xs"
                      >
                        Preview
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* Templates Navigator Panel */}
      {activeTab === 'templates' ? (
        <div className="max-w-5xl mx-auto w-full p-8 space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xl font-bold text-stone-900 dark:text-stone-100">
                Reusable Page Templates
              </h2>
              <p className="text-xs text-stone-500">
                Create new pages from templates with inherited, explicit, or detached composition.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('canvas')}
              className="btn btn-secondary text-xs"
            >
              Back to Canvas
            </button>
          </div>

          {/* New Page from Template Form */}
          <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-6 space-y-4">
            <h3 className="text-sm font-bold text-stone-900 dark:text-stone-100">
              Create a draft page
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
              <input
                type="text"
                aria-label="New page title"
                placeholder="Page Title (e.g. Schedule)"
                value={newPageName}
                onChange={(e) => setNewPageName(e.target.value)}
                className="text-xs border border-stone-300 dark:border-stone-700 rounded-lg p-2 bg-transparent"
              />
              <input
                type="text"
                aria-label="New page path"
                placeholder="Path (e.g. /schedule)"
                value={newPagePath}
                onChange={(e) => setNewPagePath(e.target.value)}
                className="text-xs border border-stone-300 dark:border-stone-700 rounded-lg p-2 bg-transparent"
              />
              <select
                aria-label="Starting point for new page"
                value={selectedTemplateId}
                onChange={(e) => setSelectedTemplateId(e.target.value)}
                className="text-xs border border-stone-300 dark:border-stone-700 rounded-lg p-2 bg-transparent"
              >
                <option value="">Blank page</option>
                {overview?.templates
                  .filter((t) => !t.isRetired)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} (v{t.revision})
                    </option>
                  ))}
              </select>
              <select
                aria-label="Template inheritance"
                disabled={!selectedTemplateId}
                value={selectedInheritanceMode}
                onChange={(e) =>
                  setSelectedInheritanceMode(e.target.value as TemplateInheritanceMode)
                }
                className="text-xs border border-stone-300 dark:border-stone-700 rounded-lg p-2 bg-transparent"
              >
                <option value="inherited">Inherited (Draft syncs)</option>
                <option value="explicit">Explicitly applied</option>
                <option value="detached">Detached (One-time clone)</option>
              </select>
            </div>
            <button
              type="button"
              disabled={busy || !newPageName.trim() || !newPagePath.trim()}
              onClick={() => void handleCreatePageFromTemplate()}
              className="btn btn-primary text-xs"
            >
              Create Page
            </button>
          </div>

          {/* Templates Table */}
          <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 overflow-hidden shadow-sm">
            <table className="w-full text-left text-xs">
              <thead className="bg-stone-50 dark:bg-stone-800 text-stone-600 dark:text-stone-400 border-b border-stone-200 dark:border-stone-700">
                <tr>
                  <th className="p-4">Name</th>
                  <th className="p-4">Category</th>
                  <th className="p-4">Status</th>
                  <th className="p-4">Version</th>
                  <th className="p-4">Used By</th>
                  <th className="p-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
                {filteredOverview?.templates.map((t) => (
                  <tr key={t.id} className="hover:bg-stone-50/50 dark:hover:bg-stone-800/50">
                    <td className="p-4 font-medium">{t.name}</td>
                    <td className="p-4">{t.category}</td>
                    <td className="p-4">
                      {t.isRetired ? (
                        <span className="badge badge-error text-[10px]">Retired</span>
                      ) : (
                        <span className="badge badge-brand text-[10px]">Active</span>
                      )}
                    </td>
                    <td className="p-4 font-mono">v{t.revision}</td>
                    <td className="p-4 font-mono">{t.usageCount} page(s)</td>
                    <td className="p-4 text-right space-x-2">
                      <a href={`/builder/${t.id}`} className="btn btn-secondary btn-xs">
                        Edit
                      </a>
                      {!t.isRetired ? (
                        <button
                          type="button"
                          onClick={() => void handleRetireTemplate(t.id)}
                          className="btn btn-secondary btn-xs"
                        >
                          Retire
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* Globals Navigator Panel */}
      {activeTab === 'globals' ? (
        <div className="max-w-5xl mx-auto w-full p-8 space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xl font-bold text-stone-900 dark:text-stone-100">
                Global Regions
              </h2>
              <p className="text-xs text-stone-500">
                Manage site-wide headers, footers, announcements, and call-to-actions with rollback.
                Every region below appears on every page of the site — editing one changes the whole
                site at once, so review the preview before publishing.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('canvas')}
              className="btn btn-secondary text-xs"
            >
              Back to Canvas
            </button>
          </div>

          <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 overflow-hidden shadow-sm">
            <table className="w-full text-left text-xs">
              <thead className="bg-stone-50 dark:bg-stone-800 text-stone-600 dark:text-stone-400 border-b border-stone-200 dark:border-stone-700">
                <tr>
                  <th className="p-4">Region</th>
                  <th className="p-4">Slot</th>
                  <th className="p-4">Status</th>
                  <th className="p-4">Revision</th>
                  <th className="p-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
                {filteredOverview?.globals.map((g) => (
                  <tr key={g.id} className="hover:bg-stone-50/50 dark:hover:bg-stone-800/50">
                    <td className="p-4 font-medium">
                      {g.name}
                      <span className="block text-[10px] font-normal text-stone-500">
                        Shown on every page
                      </span>
                    </td>
                    <td className="p-4 font-mono uppercase">{g.slot}</td>
                    <td className="p-4">
                      <span
                        className={`badge text-[10px] ${g.status === 'published' ? 'badge-brand' : 'badge-neutral'}`}
                      >
                        {g.status}
                      </span>
                    </td>
                    <td className="p-4 font-mono">#{g.revision}</td>
                    <td className="p-4 text-right space-x-2">
                      <a href={`/builder/${g.id}`} className="btn btn-secondary btn-xs">
                        Edit
                      </a>
                      <a
                        href={`/builder/${g.id}/preview`}
                        target="_blank"
                        className="btn btn-secondary btn-xs"
                      >
                        Preview
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* Patterns Navigator Panel */}
      {activeTab === 'patterns' ? (
        <div className="max-w-5xl mx-auto w-full p-8 space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xl font-bold text-stone-900 dark:text-stone-100">
                Reusable Patterns
              </h2>
              <p className="text-xs text-stone-500">
                Insert saved component trees into your layout as independent snapshots or linked
                instances.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('canvas')}
              className="btn btn-secondary text-xs"
            >
              Back to Canvas
            </button>
          </div>

          {/* Save Current Blocks as Pattern */}
          <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-6 space-y-4">
            <h3 className="text-sm font-bold text-stone-900 dark:text-stone-100">
              Save Current Canvas as Reusable Pattern
            </h3>
            <div className="flex items-center gap-3">
              <input
                type="text"
                placeholder="Pattern Name (e.g. Callout + Features)"
                value={newPatternName}
                onChange={(e) => setNewPatternName(e.target.value)}
                className="text-xs border border-stone-300 dark:border-stone-700 rounded-lg p-2 bg-transparent flex-1 max-w-sm"
              />
              <button
                type="button"
                disabled={busy || !newPatternName.trim()}
                onClick={() => void handleSavePattern()}
                className="btn btn-primary text-xs"
              >
                Save as Pattern
              </button>
            </div>
          </div>

          {/* Patterns List */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredOverview?.patterns.map((pt) => (
              <div
                key={pt.id}
                className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-5 space-y-3 shadow-sm"
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm text-stone-900 dark:text-stone-100">
                    {pt.name}
                  </span>
                  <span className="badge badge-neutral text-[10px]">v{pt.revision}</span>
                </div>
                <p className="text-xs text-stone-500">Category: {pt.category}</p>
                <div className="pt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleInsertPattern(pt.id, 'snapshot')}
                    className="btn btn-secondary text-xs flex-1"
                  >
                    Insert Snapshot
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleInsertPattern(pt.id, 'linked')}
                    className="btn btn-primary text-xs flex-1"
                  >
                    Insert Linked
                  </button>
                </div>
              </div>
            ))}
            {(filteredOverview?.patterns.length ?? 0) === 0 ? (
              <p className="text-xs text-stone-500 col-span-3">
                {finderQuery
                  ? 'No patterns match your search.'
                  : 'No saved patterns yet. Save one above!'}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Puck Editor Canvas Container */}
      {activeTab === 'canvas' ? (
        <div className="flex-1">
          <VisualEditor
            key={editorEpoch}
            layout={layout}
            responsivePolicy={overview?.responsivePolicy ?? undefined}
            guidanceMode={guidanceMode}
            onChange={applyDraft}
            onPublish={(next) => {
              if (busy || conflict || requiresSignIn || manualSaveOnly) return
              setPublishReview({ layout: next, revision: serverRevision, edits: edits.current })
            }}
          />
        </div>
      ) : null}
    </main>
  )
}
