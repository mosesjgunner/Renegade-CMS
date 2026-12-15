'use client'

import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { InsetPlacementForm, type InsetPlacement } from './InsetPlacementForm'
import { PictureInPicturePreview } from './PictureInPicturePreview'
import { TimelineClipPreview } from './TimelineClipPreview'
import { StudioEditCopyPreview } from './StudioEditCopyPreview'
import { StillCaptionTextEditor } from './StillCaptionTextEditor'
import { TimelineSequencePreview, type PreviewCut } from './TimelineSequencePreview'
import { VideoStillExports } from './VideoStillExports'
import { captureRequest, CreatorRequestError } from './capture-sync'
import type { EditSource } from './media-edit-projects'
import { applyVideoClipMove } from './video-project/timeline-clip-move'
import { applyVideoStillCut } from './video-project/timeline-still-split'
import { soundtrackSamplesPerFrame } from './video-project/soundtrack-wav'
import {
  readInsetCandidate,
  readPictureInPictureLayout,
  readPictureInPictureSoundtrack,
} from './video-project/picture-in-picture-layout'
import { nativeCaptionLayout } from './video-project/native-captions'
import { convertedStillCaptionCues } from './video-project/still-captions'
import { appendTimelineStill, sequenceName } from './video-project/timeline-still'

const query = '?format=video-project-v2'
const mediaEndpoint = '/api/creator-studio/media-edits'
const endpoint = mediaEndpoint + query
const projectURL = (id: string) => endpoint + '&id=' + encodeURIComponent(id)
const field = 'rounded border border-current/40 bg-transparent px-3 py-2'
const button = field + ' disabled:opacity-50'
type Document = Parameters<typeof appendTimelineStill>[0] &
  Record<string, unknown> & {
    id: string
    revision: number
    title: string
    history: { cursor: number; versions: readonly unknown[] }
  }
type ClipTarget = { sequenceId: string; clipId: string }
type EditIntent =
  | { action: 'clip.move'; operation: ClipTarget & { toFrame: number } }
  | { action: 'clip.split'; operation: ClipTarget & { atFrame: number } }

type VerifiedVideoChange =
  | { action: 'source.append-cfr'; operation: { assetId: string } }
  | {
      action: 'source.append-edit-window' | 'source.append-long-edit-window'
      operation: { assetId: string; startFrame: number; endFrame: number }
    }
  | { action: 'picture-in-picture.add'; operation: InsetPlacement }
  | { action: 'picture-in-picture.remove' }
  | { action: 'soundtrack.add'; operation: { assetId: string; startFrame: number } }
  | { action: 'caption.text'; operation: { cueId: string; text: string } }
  | { action: 'caption.timing'; operation: { cueId: string; startFrame: number; endFrame: number } }
  | { action: 'caption.add'; operation: { text: string; startFrame: number; endFrame: number } }
  | { action: 'caption.remove'; operation: { cueId: string } }
  | Extract<EditIntent, { action: 'clip.split' }>
  | { action: 'clip.slip'; operation: ClipTarget & { deltaFrames: number } }
  | {
      action: 'clip.trim'
      operation: ClipTarget & { edge: 'head' | 'tail'; deltaFrames: number; mode: 'trim' }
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
  const [draft, setDraft] = useState<Parameters<typeof appendTimelineStill>[0]>()
  const [editIntent, setEditIntent] = useState<EditIntent>()
  const [sources, setSources] = useState<EditSource[]>()
  const [sourceError, setSourceError] = useState('')
  const [assetId, setAssetId] = useState('')
  const [videoId, setVideoId] = useState('')
  const [clipError, setClipError] = useState('')
  const [clipNotice, setClipNotice] = useState('')
  const [previewId, setPreviewId] = useState<string>()
  const [copyPreviewId, setCopyPreviewId] = useState<string>()
  const [sequencePreview, setSequencePreview] = useState(false)
  const [pipPreview, setPipPreview] = useState(false)
  const timeline = draft ?? project
  const active = timeline?.sequences.find((item) => item.id === timeline.activeSequenceId)
  const dirty =
    Boolean(draft) || title !== (project?.title ?? '') || sequence !== sequenceName(project)
  const images = sources?.filter(({ kind }) => kind === 'image')
  const wavFiles = sources?.filter(
    ({ kind, mimeType }) => kind === 'audio' && mimeType === 'audio/wav',
  )
  const videos = sources?.filter(
    ({ kind, mimeType }) => kind === 'video' && mimeType === 'video/mp4',
  )
  const movingClipCount =
    active?.tracks
      .flatMap((track) => track.clips)
      .filter((clip) =>
        timeline?.media.some(
          (item) =>
            item.mediaId === clip.mediaRef?.mediaId && 'kind' in item && item.kind === 'video',
        ),
      ).length ?? 0
  const hasMovingFootage = movingClipCount > 0
  const hasLongPreviewSource = active?.tracks.some(({ clips }) =>
    clips.some(({ mediaRef }) =>
      timeline?.media.some(
        (item) =>
          item.mediaId === mediaRef?.mediaId &&
          'kind' in item &&
          item.kind === 'video' &&
          'durationFrames' in item &&
          typeof item.durationFrames === 'number' &&
          item.durationFrames > 360 &&
          'width' in item &&
          item.width === 1280 &&
          'height' in item &&
          item.height === 720,
      ),
    ),
  )
  const hasSoundtrack = active?.tracks.some((track) => track.kind === 'audio') ?? false
  const singleSoundtrack =
    active?.tracks.length === 2 &&
    active.tracks[1].kind === 'audio' &&
    active.tracks[1].clips.length === 1
  const pipExport = useMemo(
    () => (timeline ? readPictureInPictureLayout(timeline) : undefined),
    [timeline],
  )
  const pipSoundExport = useMemo(
    () => (timeline ? readPictureInPictureSoundtrack(timeline) : undefined),
    [timeline],
  )
  const insetCandidate = timeline ? readInsetCandidate(timeline) : undefined
  const insetVideos = videos?.filter(({ id }) => id !== insetCandidate?.assetId)
  const nativeCaptions = timeline ? nativeCaptionLayout(timeline) : undefined
  const hasNativeCaptions = Boolean(nativeCaptions?.cues.length)
  const supportsMovingExport =
    active &&
    (active.tracks.length === 1 || singleSoundtrack || hasNativeCaptions) &&
    active.tracks[0].kind === 'video' &&
    active.tracks[0].clips.length <= 2
  const hasCaptions = Boolean(
    timeline &&
      'captionTracks' in timeline &&
      Array.isArray(timeline.captionTracks) &&
      timeline.captionTracks.length,
  )
  const canExportLongCut =
    hasLongPreviewSource &&
    active &&
    'width' in active &&
    active.width === 1280 &&
    'height' in active &&
    active.height === 720 &&
    active.rate.num === 30 &&
    active.rate.den === 1 &&
    active.tracks.length === 1 &&
    active.tracks[0].kind === 'video' &&
    active.tracks[0].clips.length === 1 &&
    !active.markers?.length &&
    active.tracks[0].clips[0].timelineStartFrame === 0 &&
    active.tracks[0].clips[0].durationFrames <= 60 &&
    timeline?.media.length === 1 &&
    timeline.sequences.length === 1
  const movingPreview =
    supportsMovingExport &&
    hasMovingFootage &&
    active?.tracks[0].clips.length === 2 &&
    !hasCaptions &&
    !hasSoundtrack
  const canAddSoundtrack =
    Boolean(pipExport) ||
    (active?.tracks.length === 1 &&
      active.tracks[0].kind === 'video' &&
      active.tracks[0].clips.length > 0 &&
      active.tracks[0].clips.length <= 2 &&
      active.rate.num === 30 &&
      active.rate.den === 1 &&
      !active.markers?.length &&
      !hasCaptions)
  const stillCaptionPreview =
    !hasMovingFootage &&
    hasCaptions &&
    active?.tracks[0].kind === 'video' &&
    active.tracks[0].clips.length >= 1 &&
    active.tracks[0].clips.length <= 2
  const soundClip = singleSoundtrack ? active.tracks[1].clips[0] : undefined
  const soundRef = soundClip?.mediaRef
  const soundMedia = timeline?.media.find(({ mediaId }) => mediaId === soundRef?.mediaId)
  const supportedSoundtrack =
    soundClip &&
    soundRef &&
    soundMedia &&
    'kind' in soundMedia &&
    soundMedia.kind === 'audio' &&
    'assetId' in soundMedia &&
    typeof soundMedia.assetId === 'string' &&
    'checksum' in soundMedia &&
    typeof soundMedia.checksum === 'string' &&
    /^sha256:[a-f0-9]{64}$/.test(soundMedia.checksum) &&
    'durationFrames' in soundMedia &&
    typeof soundMedia.durationFrames === 'number' &&
    'durationSamples' in soundMedia &&
    soundMedia.durationSamples === soundMedia.durationFrames * soundtrackSamplesPerFrame &&
    'audioChannels' in soundMedia &&
    soundMedia.audioChannels === 1 &&
    wavFiles?.some(({ id }) => id === soundMedia.assetId) &&
    Object.keys(soundClip).every((key) =>
      ['id', 'timelineStartFrame', 'durationFrames', 'mediaRef'].includes(key),
    ) &&
    soundRef.sourceOutFrame <= soundMedia.durationFrames &&
    soundRef.sourceOutFrame - soundRef.sourceInFrame === soundClip.durationFrames &&
    !hasCaptions &&
    active?.rate.num === 30 &&
    active.rate.den === 1 &&
    !active.markers?.length &&
    Object.keys(active.tracks[1]).every((key) =>
      ['id', 'name', 'kind', 'locked', 'clips'].includes(key),
    ) &&
    active.tracks[0].kind === 'video' &&
    Object.keys(active.tracks[0]).every((key) =>
      ['id', 'name', 'kind', 'locked', 'clips'].includes(key),
    ) &&
    active.tracks[0].clips.length >= 1 &&
    active.tracks[0].clips.length <= 2
      ? {
          assetId: soundMedia.assetId,
          checksum: soundMedia.checksum,
          sourceFrames: soundMedia.durationFrames,
          start: soundClip.timelineStartFrame,
          from: soundRef.sourceInFrame,
          to: soundRef.sourceOutFrame,
        }
      : undefined
  const previewCuts =
    (movingPreview || stillCaptionPreview || supportedSoundtrack || hasNativeCaptions) &&
    timeline?.sequences.length === 1 &&
    !active?.transitions?.length
      ? (active?.tracks[0].clips.flatMap((clip): PreviewCut[] => {
          if (
            !clip.mediaRef ||
            Object.keys(clip).some(
              (key) => !['id', 'timelineStartFrame', 'durationFrames', 'mediaRef'].includes(key),
            )
          )
            return []
          const { mediaId, sourceInFrame, sourceOutFrame } = clip.mediaRef
          const media = timeline.media.find((row) => row.mediaId === mediaId)
          const source =
            media && 'assetId' in media && sources?.find((row) => row.id === media.assetId)
          if (!source || sourceOutFrame - sourceInFrame !== clip.durationFrames) return []
          const { kind, mimeType } = source
          if (
            (kind !== 'image' && kind !== 'video') ||
            (kind === 'image'
              ? !['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)
              : mimeType !== 'video/mp4')
          )
            return []
          const camera =
            supportedSoundtrack &&
            kind === 'video' &&
            media &&
            'checksum' in media &&
            typeof media.checksum === 'string' &&
            /^sha256:[a-f0-9]{64}$/.test(media.checksum) &&
            typeof media.durationFrames === 'number' &&
            media.durationFrames <= 240 &&
            sourceOutFrame <= media.durationFrames
              ? { checksum: media.checksum, sourceFrames: media.durationFrames }
              : undefined
          return [
            {
              kind,
              camera,
              assetId: source.id,
              title: source.title,
              start: clip.timelineStartFrame,
              from: sourceInFrame,
              to: sourceOutFrame,
            },
          ]
        }) ?? [])
      : []
  const previewEnd = Math.max(0, ...previewCuts.map((cut) => cut.start + cut.to - cut.from))
  const previewFrames = active?.durationFrames ?? previewEnd
  const previewWidth = active && 'width' in active ? Number(active.width) : 0
  const previewHeight = active && 'height' in active ? Number(active.height) : 0
  const previewCaptions =
    timeline && previewCuts.length === active?.tracks[0].clips.length
      ? hasNativeCaptions
        ? nativeCaptions?.cues
        : stillCaptionPreview
          ? convertedStillCaptionCues(timeline, previewFrames)
          : undefined
      : undefined
  const editableCaptions = nativeCaptions?.cues ?? previewCaptions
  const previewSoundtrack =
    !dirty &&
    !conflict &&
    !saving &&
    supportedSoundtrack &&
    previewCuts.length === active?.tracks[0].clips.length &&
    previewCuts.every(
      (cut, index) =>
        (cut.kind === 'image' || cut.camera) &&
        (!index ||
          cut.start >=
            previewCuts[index - 1].start + previewCuts[index - 1].to - previewCuts[index - 1].from),
    ) &&
    supportedSoundtrack.start + supportedSoundtrack.to - supportedSoundtrack.from <= previewEnd
      ? supportedSoundtrack
      : undefined
  const canPreviewSequence =
    ((previewCuts.length === 2 && movingPreview) ||
      Boolean(previewCaptions || previewSoundtrack)) &&
    previewEnd <= previewFrames &&
    previewFrames <= 240 &&
    previewWidth > 0 &&
    previewHeight > 0
  const ready = Boolean(project)
  useEffect(() => {
    if (!ready) return
    let current = true
    captureRequest<{ sources: EditSource[] }>(mediaEndpoint)
      .then(({ sources }) => {
        if (current) setSources(sources)
      })
      .catch(() => {
        if (current) setSourceError('Could not load your media. Reload to retry.')
      })
    return () => {
      current = false
    }
  }, [ready])

  useEffect(() => {
    if (!projectId) return
    let current = true
    captureRequest<Document>(projectURL(projectId))
      .then((opened) => {
        if (!current) return
        setProject(opened)
        setTitle(opened.title)
        setSequence(sequenceName(opened))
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

  function changeClips(
    next: ReturnType<typeof appendTimelineStill>,
    notice: string,
    intent?: EditIntent,
  ) {
    if (!next) {
      setClipNotice('')
      setClipError('That change is not available for this timeline.')
      return
    }
    setDraft(next)
    setEditIntent(draft ? undefined : intent)
    setClipError('')
    setClipNotice(notice)
  }

  async function restore(direction: 'undo' | 'redo') {
    if (!project || dirty || saving || conflict) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const next = await captureRequest<Document>(projectURL(project.id), 'POST', {
        action: direction,
        revision: project.revision,
      })
      setProject(next)
      setTitle(next.title)
      setSequence(sequenceName(next))
      setClipError('')
      setClipNotice('')
      setNotice(`Saved revision ${next.revision}.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not restore that version.')
    } finally {
      setSaving(false)
    }
  }

  async function saveVerifiedVideoChange(change: VerifiedVideoChange) {
    if (!project || dirty || saving || conflict) return
    setSaving(true)
    setClipError('')
    setClipNotice('')
    setNotice('')
    try {
      const next = await captureRequest<Document | { preparation: 'queued' | 'failed' }>(
        projectURL(project.id),
        'POST',
        {
          ...change,
          revision: project.revision,
        },
      )
      if ('preparation' in next) {
        if (next.preparation === 'queued')
          setClipNotice('Preparing the editing copy. Choose Check and add cut again in a moment.')
        else
          setClipError(
            'Could not prepare this cut. Check that the source matches the supported format.',
          )
        return
      }
      setProject(next)
      setTitle(next.title)
      setSequence(sequenceName(next))
      if (
        change.action === 'source.append-cfr' ||
        change.action === 'source.append-edit-window' ||
        change.action === 'source.append-long-edit-window'
      )
        setVideoId('')
      setNotice(`Saved revision ${next.revision}.`)
    } catch (cause) {
      setClipError(cause instanceof Error ? cause.message : 'Could not save that video change.')
    } finally {
      setSaving(false)
    }
  }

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
      // A lone edit is replayable from the saved revision. For a mixed
      // draft, preserve every edit by saving the complete checkpoint instead.
      const operation =
        project && title === project.title && sequence === sequenceName(project)
          ? editIntent
          : undefined
      const next = await (project
        ? captureRequest<Document>(
            projectURL(project.id),
            'POST',
            operation
              ? { ...operation, revision: project.revision }
              : {
                  action: 'save',
                  revision: project.revision,
                  document: {
                    ...project,
                    ...draft,
                    history: undefined,
                    title: title.trim(),
                    sequences: timeline!.sequences.map((item) =>
                      item.id === project.activeSequenceId
                        ? { ...item, name: sequence.trim() }
                        : item,
                    ),
                  },
                },
          )
        : captureRequest<Document>(endpoint, 'POST', {
            action: 'create',
            document: blankProject(title.trim(), sequence.trim()),
          }))
      setProject(next)
      setDraft(undefined)
      setEditIntent(undefined)
      setClipNotice('')
      setClipError('')
      setTitle(next.title)
      setSequence(sequenceName(next))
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
        Create a private v2 timeline and edit clips by frame. Export short still timelines or up to
        two supported image or MP4 clips on one track. Preview a source clip or play a supported
        two-clip timeline. Existing projects stay in the media editor.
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
      {project && (
        <div className="flex flex-wrap gap-2" aria-label="Saved timeline history">
          <button
            className={button}
            type="button"
            disabled={dirty || saving || conflict || project.history.cursor <= 0}
            onClick={() => void restore('undo')}
          >
            Undo last save
          </button>
          <button
            className={button}
            type="button"
            disabled={
              dirty ||
              saving ||
              conflict ||
              project.history.cursor >= project.history.versions.length - 1
            }
            onClick={() => void restore('redo')}
          >
            Redo last save
          </button>
          {dirty && (
            <p className="w-full text-sm">Save your edits before using saved timeline history.</p>
          )}
        </div>
      )}
      {timeline && active && (
        <section aria-label="Timeline clips" className="space-y-3">
          <h2 className="font-semibold">Timeline clips</h2>
          <label className="flex flex-col gap-1">
            Your images
            <select
              className={field}
              value={assetId}
              disabled={saving || !images?.length}
              onChange={(event) => setAssetId(event.target.value)}
            >
              <option value="">
                {!images
                  ? 'Loading images…'
                  : images.length
                    ? 'Select an image'
                    : 'No images available'}
              </option>
              {images?.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.title}
                </option>
              ))}
            </select>
          </label>
          <button
            className={button}
            type="button"
            disabled={saving || !assetId || Boolean(pipExport)}
            onClick={() => {
              if (!images?.some(({ id }) => id === assetId)) return
              changeClips(
                appendTimelineStill(timeline, assetId, crypto.randomUUID()),
                'Image added. Save to keep this change.',
              )
            }}
          >
            Add image to timeline
          </button>
          {Boolean(videos?.length) && (
            <div className="space-y-2">
              <label className="flex flex-col gap-1">
                Your MP4 videos
                <select
                  className={field}
                  value={videoId}
                  disabled={saving || dirty || conflict}
                  onChange={(event) => setVideoId(event.target.value)}
                >
                  <option value="">Select a video</option>
                  {videos?.map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.title}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-sm">
                Use a short private H.264 MP4 at this timeline’s frame rate, silent or with one
                aligned 48 kHz AAC-LC track.
                {dirty && ' Save your other changes first.'}
              </p>
              <button
                className={button}
                type="button"
                disabled={!videoId || saving || dirty || conflict || Boolean(pipExport)}
                onClick={() => {
                  if (videos?.some(({ id }) => id === videoId))
                    void saveVerifiedVideoChange({
                      action: 'source.append-cfr',
                      operation: { assetId: videoId },
                    })
                }}
              >
                Check and add video
              </button>
            </div>
          )}
          {Boolean(videos?.length) &&
            active.rate.num === 30 &&
            active.rate.den === 1 &&
            active.tracks.length === 1 &&
            active.tracks[0].kind === 'video' &&
            !active.tracks[0].locked &&
            !active.tracks[0].clips.length && (
              <form
                aria-label="Add a high-resolution cut"
                className="space-y-2 rounded border border-current/20 p-3"
                onSubmit={(event) => {
                  event.preventDefault()
                  const fields = new FormData(event.currentTarget)
                  const rawStart = String(fields.get('highResStart') ?? '')
                  const rawEnd = String(fields.get('highResEnd') ?? '')
                  const longer = fields.get('longerSource') === 'on'
                  const startFrame = Number(rawStart)
                  const endFrame = Number(rawEnd)
                  if (
                    !videos?.some(({ id }) => id === videoId) ||
                    !/^\d{1,4}$/.test(rawStart) ||
                    !/^\d{1,4}$/.test(rawEnd) ||
                    endFrame > (longer ? 2160 : 360) ||
                    endFrame <= startFrame ||
                    endFrame - startFrame > 60
                  ) {
                    setClipError('Select a video and a range of one to 60 source frames.')
                    return
                  }
                  void saveVerifiedVideoChange({
                    action: longer ? 'source.append-long-edit-window' : 'source.append-edit-window',
                    operation: { assetId: videoId, startFrame, endFrame },
                  })
                }}
              >
                <p className="text-sm">
                  For the video selected above: take up to two seconds from a short, silent 30 fps
                  H.264 MP4, up to 4K. This saves the cut against your original; use an editing copy
                  to preview it. A matching 3840×2160 cut can export to 720p from the original. For
                  longer clips, use local 720p H.264 MP4 at a constant 30 fps, up to 72 seconds.
                  Footage can be silent or have one aligned 48 kHz AAC-LC track. A single cut can
                  export to 720p from the original.
                </p>
                <fieldset
                  className="flex flex-wrap items-end gap-2"
                  disabled={!videoId || saving || dirty || conflict}
                >
                  <label className="flex items-center gap-2">
                    <input name="longerSource" type="checkbox" />
                    Longer footage
                  </label>
                  <label className="flex flex-col gap-1">
                    Cut start frame
                    <input
                      name="highResStart"
                      type="number"
                      min={0}
                      max={2159}
                      step={1}
                      defaultValue={0}
                      required
                      className={field}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    Cut end frame (not included)
                    <input
                      name="highResEnd"
                      type="number"
                      min={1}
                      max={2160}
                      step={1}
                      defaultValue={60}
                      required
                      className={field}
                    />
                  </label>
                  <button className={button} type="submit">
                    Check and add cut
                  </button>
                </fieldset>
              </form>
            )}
          {canAddSoundtrack && Boolean(wavFiles?.length) && (
            <form
              aria-label="Add soundtrack"
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault()
                const fields = new FormData(event.currentTarget)
                const assetId = String(fields.get('soundtrackAsset') ?? '')
                const startFrame = String(fields.get('soundtrackStart') ?? '')
                if (!wavFiles?.some(({ id }) => id === assetId) || !/^\d{1,3}$/.test(startFrame))
                  return
                void saveVerifiedVideoChange({
                  action: 'soundtrack.add',
                  operation: { assetId, startFrame: Number(startFrame) },
                })
              }}
            >
              <fieldset disabled={saving || dirty || conflict} className="space-y-2">
                <legend className="font-semibold">Add a separate soundtrack</legend>
                <p className="text-sm">
                  A short mono 48 kHz, 16-bit PCM WAV must fit within the picture. The soundtrack is
                  heard in the exported MP4, not in the editor preview.
                </p>
                <label className="flex flex-col gap-1">
                  Soundtrack WAV
                  <select className={field} name="soundtrackAsset" defaultValue="" required>
                    <option value="">Select a WAV</option>
                    {wavFiles?.map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  Soundtrack start frame
                  <input
                    className={field}
                    name="soundtrackStart"
                    type="number"
                    min={0}
                    max={239}
                    step={1}
                    defaultValue={0}
                    required
                  />
                </label>
                <button className={button} type="submit">
                  Check and add soundtrack
                </button>
              </fieldset>
            </form>
          )}
          <ol className="space-y-2">
            {active.tracks.flatMap((track) =>
              track.clips.map((clip) => {
                const media = timeline.media.find((item) => item.mediaId === clip.mediaRef?.mediaId)
                const asset =
                  media && 'assetId' in media
                    ? sources?.find(({ id }) => id === media.assetId)
                    : undefined
                const label = asset?.title ?? clip.id
                return (
                  <li key={clip.id} className="space-y-1 rounded border border-current/20 p-2">
                    <p>
                      {track.kind === 'audio' && 'Soundtrack: '}
                      {label} · Frame {clip.timelineStartFrame} · {clip.durationFrames} frames
                    </p>
                    {asset?.kind === 'video' && clip.mediaRef && !hasSoundtrack && (
                      <>
                        <button
                          type="button"
                          className={button}
                          aria-expanded={previewId === clip.id}
                          onClick={() => {
                            setSequencePreview(false)
                            setPipPreview(false)
                            setCopyPreviewId(undefined)
                            setPreviewId(previewId === clip.id ? undefined : clip.id)
                          }}
                        >
                          {previewId === clip.id ? 'Close clip preview' : 'Preview clip'}
                        </button>
                        {previewId === clip.id && (
                          <TimelineClipPreview
                            key={JSON.stringify([
                              asset.id,
                              active.rate,
                              clip.mediaRef,
                              clip.timelineStartFrame,
                            ])}
                            assetId={asset.id}
                            sourceInFrame={clip.mediaRef.sourceInFrame}
                            sourceOutFrame={clip.mediaRef.sourceOutFrame}
                            timelineStartFrame={clip.timelineStartFrame}
                            rate={active.rate}
                          />
                        )}
                      </>
                    )}
                    {project &&
                      !dirty &&
                      !saving &&
                      !conflict &&
                      asset?.kind === 'video' &&
                      asset.mimeType === 'video/mp4' &&
                      track.kind === 'video' &&
                      active.rate.num === 30 &&
                      active.rate.den === 1 &&
                      clip.mediaRef &&
                      clip.durationFrames <= 60 &&
                      Object.keys(clip).every((key) =>
                        ['id', 'timelineStartFrame', 'durationFrames', 'mediaRef'].includes(key),
                      ) && (
                        <>
                          <button
                            type="button"
                            className={button}
                            aria-expanded={copyPreviewId === clip.id}
                            onClick={() => {
                              setSequencePreview(false)
                              setPipPreview(false)
                              setPreviewId(undefined)
                              setCopyPreviewId(copyPreviewId === clip.id ? undefined : clip.id)
                            }}
                          >
                            {copyPreviewId === clip.id ? 'Close editing copy' : 'Open editing copy'}
                          </button>
                          {copyPreviewId === clip.id && (
                            <StudioEditCopyPreview
                              key={project.id + ':' + project.revision + ':' + clip.id}
                              projectUrl={projectURL(project.id)}
                              revision={project.revision}
                              clipId={clip.id}
                            />
                          )}
                        </>
                      )}
                    {asset && track.kind !== 'audio' && !pipExport && (
                      <form
                        className="flex flex-wrap items-end gap-2"
                        onSubmit={(event) => {
                          event.preventDefault()
                          const value = new FormData(event.currentTarget).get('frame')
                          if (typeof value !== 'string' || !value.trim()) return
                          const moved = applyVideoClipMove(timeline, active.id, {
                            type: 'clip.move',
                            payload: { clipId: clip.id, toFrame: Number(value) },
                          })
                          if (!moved.ok) {
                            setClipNotice('')
                            setClipError(
                              'That position is not available. Choose a free whole frame on the track.',
                            )
                          } else if (moved.document !== timeline) {
                            changeClips(moved.document, 'Clip moved. Save to keep this change.', {
                              action: 'clip.move',
                              operation: {
                                sequenceId: active.id,
                                clipId: clip.id,
                                toFrame: Number(value),
                              },
                            })
                          }
                        }}
                      >
                        <label className="flex flex-col gap-1">
                          Start frame
                          <input
                            key={clip.timelineStartFrame}
                            className={field}
                            name="frame"
                            type="number"
                            min={0}
                            step={1}
                            defaultValue={clip.timelineStartFrame}
                            required
                            disabled={saving || track.locked}
                          />
                        </label>
                        <button className={button} disabled={saving || track.locked}>
                          Move clip
                        </button>
                      </form>
                    )}
                    {!pipExport &&
                      (asset?.kind === 'image' || asset?.kind === 'video') &&
                      clip.durationFrames > 1 && (
                        <form
                          className="flex flex-wrap items-end gap-2"
                          onSubmit={(event) => {
                            event.preventDefault()
                            const value = new FormData(event.currentTarget).get('splitFrame')
                            if (typeof value !== 'string' || !value.trim()) return
                            const atFrame = Number(value)
                            if (asset.kind === 'video') {
                              void saveVerifiedVideoChange({
                                action: 'clip.split',
                                operation: { sequenceId: active.id, clipId: clip.id, atFrame },
                              })
                              return
                            }
                            const next = applyVideoStillCut(timeline, active.id, {
                              type: 'clip.split',
                              payload: {
                                clipId: clip.id,
                                atFrame,
                                rightClipId: crypto.randomUUID(),
                              },
                            })
                            if (!next.ok) {
                              setClipNotice('')
                              setClipError(
                                'Choose a whole frame inside an unlocked plain still clip.',
                              )
                              return
                            }
                            changeClips(next.document, 'Still split. Save to keep both halves.', {
                              action: 'clip.split',
                              operation: { sequenceId: active.id, clipId: clip.id, atFrame },
                            })
                          }}
                        >
                          <label className="flex flex-col gap-1">
                            Split frame
                            <input
                              key={clip.timelineStartFrame + ':' + clip.durationFrames}
                              className={field}
                              name="splitFrame"
                              type="number"
                              min={clip.timelineStartFrame + 1}
                              max={clip.timelineStartFrame + clip.durationFrames - 1}
                              step={1}
                              defaultValue={
                                clip.timelineStartFrame + Math.floor(clip.durationFrames / 2)
                              }
                              required
                              disabled={saving || track.locked || (asset.kind === 'video' && dirty)}
                            />
                          </label>
                          <button
                            className={button}
                            disabled={
                              saving ||
                              track.locked ||
                              (asset.kind === 'video' && (dirty || conflict))
                            }
                          >
                            {asset.kind === 'video' ? 'Check, split and save video' : 'Split still'}
                          </button>
                        </form>
                      )}
                    {asset?.kind === 'video' && !pipExport && clip.durationFrames > 1 && (
                      <form
                        aria-label="Trim video"
                        className="flex flex-wrap items-end gap-2"
                        onSubmit={(event) => {
                          event.preventDefault()
                          const fields = new FormData(event.currentTarget)
                          const edge = fields.get('trimEdge')
                          const value = fields.get('trimFrames')
                          const amount = Number(value)
                          if (
                            (edge !== 'head' && edge !== 'tail') ||
                            !Number.isSafeInteger(amount) ||
                            amount < 1 ||
                            amount >= clip.durationFrames ||
                            amount > 1800
                          )
                            return
                          void saveVerifiedVideoChange({
                            action: 'clip.trim',
                            operation: {
                              sequenceId: active.id,
                              clipId: clip.id,
                              edge,
                              deltaFrames: edge === 'head' ? amount : -amount,
                              mode: 'trim',
                            },
                          })
                        }}
                      >
                        <label className="flex flex-col gap-1">
                          Trim from
                          <select
                            name="trimEdge"
                            className={field}
                            disabled={saving || track.locked || dirty || conflict}
                          >
                            <option value="head">Start</option>
                            <option value="tail">End</option>
                          </select>
                        </label>
                        <label className="flex flex-col gap-1">
                          Frames to remove
                          <input
                            key={clip.timelineStartFrame + ':' + clip.durationFrames}
                            className={field}
                            name="trimFrames"
                            type="number"
                            min={1}
                            max={Math.min(1800, clip.durationFrames - 1)}
                            step={1}
                            defaultValue={1}
                            required
                            disabled={saving || track.locked || dirty || conflict}
                          />
                        </label>
                        <button
                          className={button}
                          disabled={saving || track.locked || dirty || conflict}
                        >
                          Check, trim and save video
                        </button>
                        <p className="w-full text-sm">
                          Removes frames without moving the other clips.
                          {dirty && ' Save your other changes first.'}
                        </p>
                      </form>
                    )}
                    {asset?.kind === 'video' && clip.mediaRef && !hasSoundtrack && !pipExport && (
                      <form
                        aria-label="Shift video source"
                        className="flex flex-wrap items-end gap-2"
                        onSubmit={(event) => {
                          event.preventDefault()
                          const fields = new FormData(event.currentTarget)
                          const direction = fields.get('slipDirection')
                          const amount = Number(fields.get('slipFrames'))
                          if (
                            (direction !== 'earlier' && direction !== 'later') ||
                            !Number.isSafeInteger(amount) ||
                            amount < 1 ||
                            amount > 1800
                          )
                            return
                          void saveVerifiedVideoChange({
                            action: 'clip.slip',
                            operation: {
                              sequenceId: active.id,
                              clipId: clip.id,
                              deltaFrames: direction === 'earlier' ? -amount : amount,
                            },
                          })
                        }}
                      >
                        <p className="w-full text-sm">
                          Source frames {clip.mediaRef.sourceInFrame} through{' '}
                          {clip.mediaRef.sourceOutFrame - 1}. Choose different source frames without
                          moving or resizing the clip.
                          {dirty && ' Save your other changes first.'}
                        </p>
                        <label className="flex flex-col gap-1">
                          Shift direction
                          <select
                            name="slipDirection"
                            className={field}
                            defaultValue="later"
                            disabled={saving || track.locked || dirty || conflict}
                          >
                            <option value="earlier">Earlier source frames</option>
                            <option value="later">Later source frames</option>
                          </select>
                        </label>
                        <label className="flex flex-col gap-1">
                          Frames to shift
                          <input
                            className={field}
                            name="slipFrames"
                            type="number"
                            min={1}
                            max={1800}
                            step={1}
                            defaultValue={1}
                            required
                            disabled={saving || track.locked || dirty || conflict}
                          />
                        </label>
                        <button
                          className={button}
                          disabled={saving || track.locked || dirty || conflict}
                        >
                          Check, shift and save video
                        </button>
                      </form>
                    )}
                  </li>
                )
              }),
            )}
          </ol>
          {(sourceError || clipError) && <p role="alert">{clipError || sourceError}</p>}
          {clipNotice && <p role="status">{clipNotice}</p>}
        </section>
      )}
      {project && insetCandidate && Boolean(insetVideos?.length) && (
        <InsetPlacementForm
          key={'inset-placement:' + project.id + ':' + project.revision}
          videos={insetVideos!}
          frames={insetCandidate.clip.durationFrames}
          disabled={dirty || saving || conflict}
          onSave={(operation) =>
            void saveVerifiedVideoChange({ action: 'picture-in-picture.add', operation })
          }
        />
      )}
      {project && pipExport && (
        <div className="space-y-2">
          <p>
            Inset appears from frame {pipExport.inset.start} through{' '}
            {pipExport.inset.start + pipExport.inset.duration - 1}.
          </p>
          <button
            type="button"
            className={button}
            disabled={dirty || saving || conflict}
            onClick={() => {
              setPipPreview(false)
              void saveVerifiedVideoChange({ action: 'picture-in-picture.remove' })
            }}
          >
            Remove saved inset
          </button>
          <p className="text-sm">
            Remove the inset before changing the main clip. Removing the inset does not delete its
            video. Undo last save to bring it back.
          </p>
        </div>
      )}
      {project &&
        pipExport &&
        !dirty &&
        !saving &&
        !conflict &&
        (pipPreview ? (
          <PictureInPicturePreview
            key={'inset-preview:' + project.id + ':' + project.revision}
            layout={pipExport}
            projectURL={projectURL(project.id)}
            revision={project.revision}
            onClose={() => setPipPreview(false)}
          />
        ) : (
          <button
            type="button"
            className={button}
            onClick={() => {
              setPreviewId(undefined)
              setCopyPreviewId(undefined)
              setSequencePreview(false)
              setPipPreview(true)
            }}
          >
            Open two-layer preview
          </button>
        ))}
      {canPreviewSequence &&
        active &&
        (sequencePreview ? (
          <TimelineSequencePreview
            key={JSON.stringify([
              project?.id,
              project?.revision,
              previewSoundtrack,
              previewCuts,
              previewFrames,
              previewCaptions,
              active.rate,
              previewWidth,
              previewHeight,
            ])}
            cuts={previewCuts}
            captions={previewCaptions}
            soundtrack={previewSoundtrack}
            frames={previewFrames}
            secondsPerFrame={active.rate.den / active.rate.num}
            width={previewWidth}
            height={previewHeight}
            onClose={() => setSequencePreview(false)}
          />
        ) : (
          <button
            type="button"
            className={button}
            onClick={() => {
              setPreviewId(undefined)
              setCopyPreviewId(undefined)
              setPipPreview(false)
              setSequencePreview(true)
            }}
          >
            Open timeline preview
          </button>
        ))}
      {project && editableCaptions && (
        <StillCaptionTextEditor
          key={project.id + ':' + project.revision}
          cues={editableCaptions}
          frames={nativeCaptions?.frames ?? previewFrames}
          canRemoveLast={Boolean(nativeCaptions)}
          disabled={dirty || saving || conflict}
          onSave={(cueId, text) =>
            saveVerifiedVideoChange({
              action: 'caption.text',
              operation: { cueId, text },
            })
          }
          onSaveTiming={(cueId, startFrame, endFrame) =>
            saveVerifiedVideoChange({
              action: 'caption.timing',
              operation: { cueId, startFrame, endFrame },
            })
          }
          onAdd={(text, startFrame, endFrame) =>
            saveVerifiedVideoChange({
              action: 'caption.add',
              operation: { text, startFrame, endFrame },
            })
          }
          onRemove={(cueId) =>
            saveVerifiedVideoChange({ action: 'caption.remove', operation: { cueId } })
          }
        />
      )}
      {hasCaptions && (
        <p className="text-sm">
          {previewCaptions
            ? 'Preview captions on the timeline. The MP4 contains a selectable caption track.'
            : 'The timeline preview doesn’t support this caption layout.'}
        </p>
      )}
      {hasSoundtrack && (
        <p>
          {canPreviewSequence && previewSoundtrack
            ? 'Play the saved soundtrack in the timeline preview or export it as MP4.'
            : 'The soundtrack mix is available in the exported MP4. In-editor mix playback is not available for this timeline.'}
        </p>
      )}
      {hasLongPreviewSource && !canExportLongCut && (
        <p>
          Longer-source cuts can be previewed here. Export is not available for this preview mode.
        </p>
      )}
      {!hasLongPreviewSource &&
        hasMovingFootage &&
        !supportsMovingExport &&
        !pipExport &&
        !pipSoundExport && (
          <p>Timelines with video can export at most two clips on one picture track.</p>
        )}
      {project &&
        (canExportLongCut ||
          (!hasLongPreviewSource &&
            (!hasMovingFootage || supportsMovingExport || pipExport || pipSoundExport))) && (
          <VideoStillExports
            moving={hasMovingFootage || hasSoundtrack}
            pictureInPicture={Boolean(pipExport || pipSoundExport)}
            key={project.id}
            url={projectURL(project.id)}
            revision={project.revision}
            disabled={
              dirty || saving || conflict || !active?.tracks.some((track) => track.clips.length)
            }
            buttonClass={button}
          />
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
