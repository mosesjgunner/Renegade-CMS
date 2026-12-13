'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { StudioOverview } from './StudioOverview'
import type { studioOverview } from './studio-overview'
import { useUnsavedWorkGuard } from '@/hooks/useUnsavedWorkGuard'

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
  const [saving, setSaving] = useState(false)
  const [recovery, setRecovery] = useState<
    (RecoveryStash & { draftId: string | undefined }) | null
  >(null)
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const dirty = draftId !== saved.draftId || title !== saved.title || text !== saved.text
  const { confirmContextSwitch } = useUnsavedWorkGuard(dirty)
  const spaceId = workspace?.space?.id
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
    if (response.status === 401) throw new Error('Please sign in to open your studio.')
    if (!response.ok)
      throw new Error('Studio access is not available for this account on this site.')
    const data: Workspace = await response.json()
    if (handle && data.handle !== handle) throw new Error('This studio is unavailable.')
    setWorkspace(data)
    setDescription(data.space?.description ?? '')
    setMessage('')
  }, [handle])
  useEffect(() => {
    void load().catch((error: Error) => setMessage(error.message))
  }, [load])
  async function send(data: object) {
    const response = await fetch('/api/creator-studio', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...csrf() },
      body: JSON.stringify(data),
    })
    if (!response.ok) throw new Error('Could not save. Check your access and try again.')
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
        setMessage('')
        offerRecovery(draft.id, { title: draft.title, text: draft.text })
      } catch (error) {
        setMessage((error as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [confirmContextSwitch, offerRecovery],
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
    setMessage('')
    offerRecovery(undefined, { title: '', text: '' })
  }
  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!workspace?.space) return
    setBusy(true)
    setSaving(true)
    try {
      const result = await send({
        action: 'save-draft',
        spaceId: workspace.space.id,
        draftId,
        title,
        text,
      })
      setDraftId(result.id)
      setSaved({ draftId: result.id, title, text })
      clearRecovery(workspace.space.id, draftId)
      clearRecovery(workspace.space.id, result.id)
      if (recovery && (recovery.draftId === draftId || recovery.draftId === result.id))
        setRecovery(null)
      await load()
      setMessage('Draft saved.')
    } catch (error) {
      setMessage((error as Error).message)
    } finally {
      setBusy(false)
      setSaving(false)
    }
  }
  return (
    <main className="mx-auto max-w-4xl space-y-6 p-6">
      <h1 className="text-3xl font-bold">My Studio</h1>
      {message && <p role="status">{message}</p>}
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
            {(saving || dirty || Boolean(saved.title || saved.text)) && (
              <p role="status">
                {saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'All changes saved'}
              </p>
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
