'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { captureRequest, CreatorRequestError } from './capture-sync'

const query = '?format=video-project-v2'
const endpoint = '/api/creator-studio/media-edits' + query
const projectURL = (id: string) => endpoint + '&id=' + encodeURIComponent(id)
const field = 'rounded border border-current/40 bg-transparent px-3 py-2'
const button = field + ' disabled:opacity-50'
type Document = Record<string, unknown> & {
  id: string
  revision: number
  title: string
  activeSequenceId: string
  sequences: (Record<string, unknown> & { id: string; name: string })[]
}

function blankProject(title: string, name: string) {
  const rate = { num: 30, den: 1 }
  const size = { width: 1280, height: 720 }
  return {
    schema: 'renegade.videoProject',
    schemaVersion: 2,
    title,
    activeSequenceId: 'main',
    media: [],
    sequences: [
      {
        id: 'main',
        name,
        rate,
        ...size,
        tracks: [{ id: 'video', kind: 'video', clips: [] }],
      },
    ],
    renderPresets: [{ id: 'wide', name: 'Wide', container: 'mp4', rate, ...size }],
  }
}

export function VideoCheckpointWorkspace({ projectId }: { projectId?: string }) {
  const [project, setProject] = useState<Document>()
  const [title, setTitle] = useState('')
  const [sequence, setSequence] = useState('Main')
  const [loading, setLoading] = useState(Boolean(projectId))
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const active = project?.sequences.find((item) => item.id === project.activeSequenceId)
  const dirty = title !== (project?.title ?? '') || sequence !== (active?.name ?? 'Main')

  useEffect(() => {
    if (!projectId) return
    let current = true
    captureRequest<Document>(projectURL(projectId))
      .then((opened) => {
        if (!current) return
        setProject(opened)
        setTitle(opened.title)
        setSequence(
          opened.sequences.find((item) => item.id === opened.activeSequenceId)?.name ?? '',
        )
      })
      .catch(() => {
        if (current) setError('Could not open this timeline. Check your access or reload to retry.')
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [projectId])

  useEffect(() => {
    if (!dirty) return
    const protectDraft = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', protectDraft)
    return () => window.removeEventListener('beforeunload', protectDraft)
  }, [dirty])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (
      saving ||
      conflict ||
      loading ||
      (projectId && !project) ||
      !title.trim() ||
      !sequence.trim()
    )
      return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const next = await (project
        ? captureRequest<Document>(projectURL(project.id), 'POST', {
            action: 'save',
            revision: project.revision,
            document: {
              ...project,
              history: undefined,
              title: title.trim(),
              sequences: project.sequences.map((item) =>
                item.id === project.activeSequenceId ? { ...item, name: sequence.trim() } : item,
              ),
            },
          })
        : captureRequest<Document>(endpoint, 'POST', {
            action: 'create',
            document: blankProject(title.trim(), sequence.trim()),
          }))
      setProject(next)
      setTitle(next.title)
      setSequence(sequence.trim())
      if (!project)
        window.history.replaceState(null, '', query + '&project=' + encodeURIComponent(next.id))
      setNotice(`Saved revision ${next.revision}.`)
    } catch (cause) {
      if (project && cause instanceof CreatorRequestError && cause.status === 409) {
        setConflict(true)
        setError(
          'This timeline changed or could not be verified. Your edits are still here. Open the saved copy in another tab before making changes.',
        )
      } else {
        setError(cause instanceof Error ? cause.message : 'Could not save. Please retry.')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="max-w-xl space-y-4">
      <p>
        Save a new private v2 timeline and name its main sequence. Clip editing and export are not
        available in this preview. Existing projects stay in the media editor.
      </p>
      {loading && <p role="status">Opening timeline…</p>}
      {(!projectId || project) && (
        <form onSubmit={save} className="space-y-3">
          <label className="flex flex-col gap-1">
            Project title
            <input
              className={field}
              value={title}
              maxLength={200}
              required
              disabled={saving}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            Sequence name
            <input
              className={field}
              value={sequence}
              maxLength={200}
              required
              disabled={saving}
              onChange={(event) => setSequence(event.target.value)}
            />
          </label>
          <button
            className={button}
            disabled={saving || conflict || !dirty || !title.trim() || !sequence.trim()}
          >
            {saving ? 'Saving…' : project ? 'Save timeline' : 'Create timeline'}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {conflict && project && (
        <a
          className="underline"
          href={query + '&project=' + encodeURIComponent(project.id)}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open saved timeline in a new tab
        </a>
      )}
      <p role="status">{notice}</p>
    </section>
  )
}
