'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { StudioOverview } from './StudioOverview'
import { StudioSignInLink } from './StudioSignInLink'
import type { studioOverview } from './studio-overview'
import { useUnsavedWorkGuard } from '@/hooks/useUnsavedWorkGuard'
import {
  classifySurfaceFailure,
  SaveStateIndicator,
  saveHttpError,
  surfaceHttpStatus,
  SurfaceHttpError,
  SurfaceStatePanel,
  useSaveState,
  type SurfaceFailure,
} from '@/modules/admin/forms-kit'

type Workspace = {
  overview: Awaited<ReturnType<typeof studioOverview>>
  handle: string
  space: { id: string; description: string } | null
  drafts: Array<{ id: string; title: string }>
}
function csrf(): Record<string, string> {
  const token = document.cookie
    .split('; ')
    .find((item) => item.startsWith('renegade-member-csrf='))
    ?.split('=')[1]
  return token ? { 'x-member-csrf': decodeURIComponent(token) } : {}
}

/**
 * Local recovery for unsaved writing (UX2-03, finding UX2F-004).
 * Unsaved title/text are mirrored to localStorage, keyed by space and
 * draft, so work survives a closed tab or an accidental navigation and
 * can be offered back when the writer returns to the editor. The stash
 * only ever holds the writer's own unsaved words on their own device;
 * it is removed as soon as the same words are saved to the space.
 */
type RecoveryStash = { title: string; text: string }

function recoveryKey(spaceId: string, draftId: string | undefined): string {
  return `renegade-studio-recovery:${spaceId}:${draftId ?? 'new'}`
}

function readRecovery(spaceId: string, draftId: string | undefined): RecoveryStash | null {
  try {
    const raw = window.localStorage.getItem(recoveryKey(spaceId, draftId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<RecoveryStash>
    if (typeof parsed.title !== 'string' || typeof parsed.text !== 'string') return null
    return { title: parsed.title, text: parsed.text }
  } catch {
    return null
  }
}

function writeRecovery(spaceId: string, draftId: string | undefined, stash: RecoveryStash) {
  try {
    window.localStorage.setItem(recoveryKey(spaceId, draftId), JSON.stringify(stash))
  } catch {
    // Storage can be unavailable (private mode, quota); the confirm
    // guards still protect the work, so a failed stash is not fatal.
  }
}

function clearRecovery(spaceId: string, draftId: string | undefined) {
  try {
    window.localStorage.removeItem(recoveryKey(spaceId, draftId))
  } catch {
    // See writeRecovery.
  }
}

export function CreatorWorkspace({ handle }: { handle?: string }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [message, setMessage] = useState('Loading studio…')
  const [draftId, setDraftId] = useState<string | undefined>()
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  // The last loaded-or-saved state of the editor. Anything in title/text
  // that differs from this snapshot is unsaved work (UX2F-004).
  const [saved, setSaved] = useState<RecoveryStash & { draftId: string | undefined }>({
    draftId: undefined,
    title: '',
    text: '',
  })
  // UX2-FOLLOWUP (UX2F-005 + UXF-011 remainder): the draft save runs
  // through the shared save-state kit (UX2-02) — failures classify
  // (error / offline / conflict) and render the kit's recovery
  // indicator instead of ending at a bare message line. The editor's
  // own snapshot below stays the source of truth for dirty; it is
  // synced into the shared machine by the effect under it.
  const { state: saveState, save: runSave, markDirty, reset: resetSaveState } = useSaveState()
  const saving = saveState.status === 'saving'
  const [loadFailure, setLoadFailure] = useState<SurfaceFailure | null>(null)
  const [saveFailureStatus, setSaveFailureStatus] = useState<number | undefined>()
  const [recovery, setRecovery] = useState<
    (RecoveryStash & { draftId: string | undefined }) | null
  >(null)
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const dirty = draftId !== saved.draftId || title !== saved.title || text !== saved.text
  const { confirmContextSwitch } = useUnsavedWorkGuard(dirty)
  const spaceId = workspace?.space?.id
  // Keep the shared save-state machine in step with the editor's real
  // divergence (the NavigationCenter idiom): edits mark dirty;
  // returning to the saved value clears only the dirty the machine
  // itself recorded — a failure state is never masked by this effect.
  useEffect(() => {
    if (dirty) markDirty()
    else if (saveState.status === 'dirty') resetSaveState()
  }, [dirty, markDirty, resetSaveState, saveState.status])
  // Mirror unsaved work to local recovery. The stash is cleared
  // explicitly — on save, on discard, or when an offered stash turns
  // out to match the saved state — never implicitly, so arriving at a
  // draft cannot delete its own recovery before it is offered.
  useEffect(() => {
    if (!spaceId || !dirty) return
    writeRecovery(spaceId, draftId, { title, text })
  }, [spaceId, draftId, title, text, dirty])
  // Offer a stash back when arriving at a draft whose saved state does
  // not already contain those words.
  const offerRecovery = useCallback(
    (id: string | undefined, loaded: RecoveryStash) => {
      if (!spaceId) return
      const stash = readRecovery(spaceId, id)
      if (stash && stash.title === loaded.title && stash.text === loaded.text) {
        clearRecovery(spaceId, id)
        setRecovery(null)
        return
      }
      setRecovery(stash ? { draftId: id, ...stash } : null)
    },
    [spaceId],
  )
  const load = useCallback(async () => {
    const response = await fetch('/api/creator-studio', { cache: 'no-store' })
    if (response.status === 401)
      throw new SurfaceHttpError(401, 'Please sign in to open your studio.')
    if (!response.ok)
      throw new SurfaceHttpError(
        response.status,
        'Studio access is not available for this account on this site.',
      )
    const data: Workspace = await response.json()
    if (handle && data.handle !== handle) throw new Error('This studio is unavailable.')
    setWorkspace(data)
    setDescription(data.space?.description ?? '')
    setMessage('')
  }, [handle])
  // A failed initial read is a shared surface state (the UX2-02 kit),
  // not a bare status line: the panel rendered below carries the
  // classified failure's real next action — a sign-in link on 401
  // (the UXF-055 studio gate), a retry on a transient failure, and a
  // truthful explanation when no action exists.
  const attemptLoad = useCallback(async () => {
    try {
      await load()
      setLoadFailure(null)
    } catch (error) {
      setLoadFailure(
        classifySurfaceFailure(error, {
          online: typeof navigator === 'undefined' ? true : navigator.onLine,
        }),
      )
      setMessage('')
    }
  }, [load])
  useEffect(() => {
    void attemptLoad()
  }, [attemptLoad])
  async function send(data: object) {
    const response = await fetch('/api/creator-studio', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...csrf() },
      body: JSON.stringify(data),
    })
    if (!response.ok)
      throw saveHttpError(response.status, 'Could not save. Check your access and try again.')
    return response.json()
  }
  async function createSpace() {
    setBusy(true)
    try {
      await send({ action: 'create-space' })
      await load()
      setMessage('Space created.')
    } catch (error) {
      setMessage((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function saveSpace(event: React.FormEvent) {
    event.preventDefault()
    if (!workspace?.space) return
    setBusy(true)
    try {
      await send({ action: 'save-space', spaceId: workspace.space.id, description })
      await load()
      setMessage('Space saved.')
    } catch (error) {
      setMessage((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const openDraft = useCallback(
    async (id: string) => {
      if (
        !confirmContextSwitch(
          'You have unsaved changes that are not saved to your space yet. Open another draft anyway? Your unsaved words stay recoverable on this device.',
        )
      )
        return
      setBusy(true)
      try {
        const response = await fetch(`/api/creator-studio?draft=${encodeURIComponent(id)}`, {
          cache: 'no-store',
        })
        if (!response.ok) throw new Error('Draft unavailable.')
        const draft = await response.json()
        setDraftId(draft.id)
        setTitle(draft.title)
        setText(draft.text)
        setSaved({ draftId: draft.id, title: draft.title, text: draft.text })
        resetSaveState()
        setSaveFailureStatus(undefined)
        setMessage('')
        offerRecovery(draft.id, { title: draft.title, text: draft.text })
      } catch (error) {
        setMessage((error as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [confirmContextSwitch, offerRecovery, resetSaveState],
  )
  const autoOpened = useRef<string | null>(null)
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('draft')
    if (!id || !workspace?.space?.id) {
      if (workspace?.space?.id && autoOpened.current !== workspace.space.id) {
        autoOpened.current = workspace.space.id
        offerRecovery(undefined, { title: '', text: '' })
      }
      return
    }
    const key = `${workspace.space.id}:${id}`
    if (autoOpened.current === key) return
    autoOpened.current = key
    void openDraft(id)
  }, [workspace?.space?.id, openDraft, offerRecovery])
  function startNewDraft() {
    if (
      !confirmContextSwitch(
        'You have unsaved changes that are not saved to your space yet. Start a new draft anyway? Your unsaved words stay recoverable on this device.',
      )
    )
      return
    setDraftId(undefined)
    setTitle('')
    setText('')
    setSaved({ draftId: undefined, title: '', text: '' })
    resetSaveState()
    setSaveFailureStatus(undefined)
    setMessage('')
    offerRecovery(undefined, { title: '', text: '' })
  }
  // The draft save runs through the shared save-state machine: the
  // machine claims "saved" only after the server acknowledges, and a
  // failure lands in its error/offline/conflict state — rendered by
  // SaveStateIndicator below with a real Retry save — instead of
  // ending at a bare message line. The writer's input is never
  // touched on failure, and the recovery stash still holds the words
  // on this device.
  async function performSave() {
    if (!workspace?.space) return
    const space = workspace.space
    setBusy(true)
    const outcome = await runSave(async () => {
      try {
        return (await send({
          action: 'save-draft',
          spaceId: space.id,
          draftId,
          title,
          text,
        })) as { id: string }
      } catch (error) {
        setSaveFailureStatus(surfaceHttpStatus(error))
        throw error
      }
    })
    setBusy(false)
    if (!outcome.ok) {
      if (
        outcome.state.status === 'error' ||
        outcome.state.status === 'offline' ||
        outcome.state.status === 'conflict'
      )
        setMessage('')
      return
    }
    setSaveFailureStatus(undefined)
    const result = outcome.value
    setDraftId(result.id)
    setSaved({ draftId: result.id, title, text })
    clearRecovery(space.id, draftId)
    clearRecovery(space.id, result.id)
    if (recovery && (recovery.draftId === draftId || recovery.draftId === result.id))
      setRecovery(null)
    try {
      await load()
    } catch (error) {
      // The draft itself is saved (the server acknowledged it); only
      // the workspace refetch failed, so report that rather than
      // letting the save claim the failure.
      setMessage((error as Error).message)
      return
    }
    setMessage('Draft saved.')
  }
  function save(event: React.FormEvent) {
    event.preventDefault()
    void performSave()
  }
  const showLoadFailure = !workspace && loadFailure !== null
  return (
    <main className="mx-auto max-w-4xl space-y-6 p-6">
      <h1 className="text-3xl font-bold">My Studio</h1>
      {message && !showLoadFailure && <p role="status">{message}</p>}
      {showLoadFailure && loadFailure && (
        <SurfaceStatePanel
          kind={loadFailure.kind}
          message={loadFailure.message}
          requiresSignIn={loadFailure.requiresSignIn}
          signInHref="/login?reason=signin-required"
          onRetry={loadFailure.kind === 'access-denied' ? undefined : () => void attemptLoad()}
          retryLabel="Retry loading your studio"
          testId="creator-workspace-load-error"
        />
      )}
      {workspace && (
        <>
          <StudioOverview overview={workspace.overview} />
          <div className="flex flex-wrap gap-4">
            <Link className="underline" href="/studio/catalog-release">
              Catalog releases
            </Link>
            <Link className="underline" href="/studio/media-edit">
              Edit and export projects
            </Link>
            <Link className="underline" href="/studio/portability">
              Export my Studio data
            </Link>
          </div>
        </>
      )}
      {workspace && !workspace.space && (
        <section>
          <p>Start a writing draft by opening your personal space.</p>
          <button disabled={busy} onClick={createSpace}>
            Open my writing space
          </button>
        </section>
      )}
      {workspace?.space && (
        <>
          <details>
            <summary>About my space</summary>
            <form onSubmit={saveSpace} className="space-y-2">
              <label className="block">
                About my Space
                <textarea
                  maxLength={2000}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  className="block w-full border p-2"
                />
              </label>
              <button disabled={busy} type="submit">
                Save description
              </button>
            </form>
          </details>
          <section>
            <h2 className="text-xl font-semibold">My drafts</h2>
            <button type="button" onClick={startNewDraft}>
              New draft
            </button>
            <ul>
              {workspace.drafts.map((draft) => (
                <li key={draft.id}>
                  <button type="button" disabled={busy} onClick={() => void openDraft(draft.id)}>
                    {draft.title}
                  </button>
                </li>
              ))}
            </ul>
          </section>
          {recovery && (
            <section className="space-y-2 border p-3">
              <p role="status">
                Unsaved work from an earlier session was found on this device
                {recovery.title ? `: “${recovery.title}”` : ''}. It is not saved to your space yet.
              </p>
              <div className="flex flex-wrap gap-4">
                <button
                  type="button"
                  onClick={() => {
                    setDraftId(recovery.draftId)
                    setTitle(recovery.title)
                    setText(recovery.text)
                    setRecovery(null)
                    setMessage('')
                  }}
                >
                  Restore unsaved work
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (spaceId) clearRecovery(spaceId, recovery.draftId)
                    setRecovery(null)
                  }}
                >
                  Discard recovered work
                </button>
              </div>
            </section>
          )}
          <form onSubmit={save} className="space-y-4">
            <label className="block">
              Title
              <input
                required
                maxLength={200}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                className="block w-full border p-2"
              />
            </label>
            <label className="block">
              Draft
              <textarea
                maxLength={100000}
                rows={16}
                value={text}
                onChange={(event) => setText(event.target.value)}
                className="block w-full border p-2"
              />
            </label>
            {saveState.status === 'error' ||
            saveState.status === 'offline' ||
            saveState.status === 'conflict' ? (
              <div className="space-y-2" data-testid="creator-workspace-save-recovery">
                <SaveStateIndicator
                  state={saveState}
                  onRetry={() => void performSave()}
                  onResolveConflict={() => void attemptLoad()}
                />
                {saveFailureStatus === 401 && (
                  <p role="status">
                    Your session has ended, so this save could not go through. <StudioSignInLink />{' '}
                    to continue — your words stay right here in the editor.
                  </p>
                )}
              </div>
            ) : (
              (saving || dirty || Boolean(saved.title || saved.text)) && (
                <p role="status">
                  {saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'All changes saved'}
                </p>
              )
            )}
            <button disabled={busy} type="submit">
              Save draft
            </button>
          </form>
        </>
      )}
    </main>
  )
}
