'use client'

import { useId, useState } from 'react'
import {
  canExportPlainStillCaptionCues,
  isPlainStillCaptionText,
  stillCaptionInsertionIndex,
  type StillCaptionCue,
} from './video-project/still-captions'

const frameRange = ({ startFrame, endFrame }: StillCaptionCue) =>
  'Frames ' + startFrame + '–' + (endFrame - 1)

function firstFreeRange(cues: readonly StillCaptionCue[], frames: number) {
  let start = 0
  for (const cue of cues) {
    if (cue.startFrame > start) return { start, end: cue.startFrame }
    start = cue.endFrame
  }
  return start < frames ? { start, end: frames } : undefined
}

export function StillCaptionTextEditor({
  cues,
  frames,
  disabled,
  onSave,
  onSaveTiming,
  onAdd,
  onRemove,
  canRemoveLast = false,
}: {
  cues: readonly StillCaptionCue[]
  frames: number
  disabled: boolean
  onSave: (cueId: string, text: string) => Promise<void>
  onSaveTiming: (cueId: string, startFrame: number, endFrame: number) => Promise<void>
  onAdd: (text: string, startFrame: number, endFrame: number) => Promise<void>
  onRemove: (cueId: string) => Promise<void>
  canRemoveLast?: boolean
}) {
  const helpId = useId()
  const removeHelpId = useId()
  const captionId = useId()
  const startId = useId()
  const endId = useId()
  const timingHelpId = useId()
  const addTextId = useId()
  const addStartId = useId()
  const addEndId = useId()
  const addHelpId = useId()
  const [cueId, setCueId] = useState(cues[0]?.id)
  const [draft, setDraft] = useState<string>()
  const [invalid, setInvalid] = useState(false)
  const [startDraft, setStartDraft] = useState<string>()
  const [endDraft, setEndDraft] = useState<string>()
  const [invalidTiming, setInvalidTiming] = useState(false)
  const [newText, setNewText] = useState('')
  const [newStartDraft, setNewStartDraft] = useState<string>()
  const [newEndDraft, setNewEndDraft] = useState<string>()
  const [addError, setAddError] = useState('')
  const cue = cues.find((item) => item.id === cueId)
  const text = draft ?? cue?.text ?? ''
  const modified = Boolean(cue && text !== cue.text)
  const start = startDraft ?? String(cue?.startFrame ?? '')
  const end = endDraft ?? String(cue?.endFrame ?? '')
  const timingModified = Boolean(
    cue && (start !== String(cue.startFrame) || end !== String(cue.endFrame)),
  )
  const free = firstFreeRange(cues, frames)
  const defaultStart = free ? String(free.start) : ''
  const defaultEnd = free ? String(free.end) : ''
  const newStart = newStartDraft ?? defaultStart
  const newEnd = newEndDraft ?? defaultEnd
  const adding = newText !== '' || newStart !== defaultStart || newEnd !== defaultEnd
  function discardNewCaption() {
    setNewText('')
    setNewStartDraft(undefined)
    setNewEndDraft(undefined)
    setAddError('')
  }
  function discardTiming() {
    setStartDraft(undefined)
    setEndDraft(undefined)
    setInvalidTiming(false)
  }
  const buttonClass = 'min-h-10 rounded border border-current px-3 disabled:opacity-50'
  const fieldClass = 'rounded border border-current/40 bg-transparent px-3 py-2'

  return (
    <div className="space-y-2">
      {cue && (
        <>
          <form
            aria-label="Edit caption text"
            className="rounded border border-current/20 p-3"
            onSubmit={(event) => {
              event.preventDefault()
              if (disabled || adding || timingModified || !modified) return
              if (!isPlainStillCaptionText(text)) {
                setInvalid(true)
                return
              }
              void onSave(cue.id, text)
            }}
          >
            <fieldset disabled={disabled || adding || timingModified} className="space-y-2">
              <legend className="font-semibold">Edit caption text</legend>
              <label className="flex flex-col gap-1">
                Select caption
                <select
                  className={fieldClass}
                  value={cue.id}
                  disabled={modified}
                  onChange={(event) => {
                    setCueId(event.target.value)
                    setDraft(undefined)
                    setInvalid(false)
                    discardTiming()
                  }}
                >
                  {cues.map((item, index) => (
                    <option key={item.id} value={item.id}>
                      {index + 1}. {frameRange(item)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex flex-col gap-1">
                <label htmlFor={captionId}>Caption text</label>
                <textarea
                  id={captionId}
                  className={fieldClass}
                  value={text}
                  rows={2}
                  aria-describedby={helpId}
                  aria-invalid={invalid || undefined}
                  onChange={(event) => {
                    setDraft(event.target.value)
                    setInvalid(false)
                  }}
                />
              </div>
              <p id={helpId} className="text-sm">
                {frameRange(cue)}. Edit the words only. Timing stays the same.
              </p>
              {invalid && (
                <p role="alert">
                  Use plain caption text on one line, up to 500 characters, without markup.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={buttonClass} disabled={!modified}>
                  Save caption
                </button>
                {modified && (
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => {
                      setDraft(undefined)
                      setInvalid(false)
                    }}
                  >
                    Discard caption edit
                  </button>
                )}
              </div>
              <div className="space-y-1">
                <button
                  type="button"
                  className={buttonClass}
                  aria-describedby={removeHelpId}
                  disabled={modified || (!canRemoveLast && cues.length < 2)}
                  onClick={() => {
                    if (
                      !disabled &&
                      !modified &&
                      !timingModified &&
                      !adding &&
                      (canRemoveLast || cues.length > 1)
                    )
                      void onRemove(cue.id)
                  }}
                >
                  Remove selected caption
                </button>
                <p id={removeHelpId} className="text-sm">
                  {!canRemoveLast && cues.length < 2
                    ? 'This track must keep at least one caption.'
                    : 'Removes only the selected caption. Use Undo last save to bring it back.'}
                </p>
              </div>
            </fieldset>
          </form>
          <form
            aria-label="Edit caption timing"
            className="rounded border border-current/20 p-3"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (disabled || adding || modified || !timingModified) return
              const startFrame = /^(?:0|[1-9]\d*)$/.test(start) ? Number(start) : NaN
              const endFrame = /^(?:0|[1-9]\d*)$/.test(end) ? Number(end) : NaN
              const next = cues.map((item) =>
                item.id === cue.id ? { ...item, startFrame, endFrame } : item,
              )
              if (!canExportPlainStillCaptionCues(next, frames)) {
                setInvalidTiming(true)
                return
              }
              void onSaveTiming(cue.id, startFrame, endFrame)
            }}
          >
            <fieldset disabled={disabled || adding || modified} className="space-y-2">
              <legend className="font-semibold">Edit caption timing</legend>
              <div className="flex flex-wrap gap-3">
                <div className="flex flex-col gap-1">
                  <label htmlFor={startId}>Caption start frame</label>
                  <input
                    id={startId}
                    type="number"
                    step="1"
                    min="0"
                    max={frames - 1}
                    className={fieldClass}
                    value={start}
                    aria-describedby={timingHelpId}
                    aria-invalid={invalidTiming || undefined}
                    onChange={(event) => {
                      setStartDraft(event.target.value)
                      setInvalidTiming(false)
                    }}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={endId}>Caption end frame (exclusive)</label>
                  <input
                    id={endId}
                    type="number"
                    step="1"
                    min="1"
                    max={frames}
                    className={fieldClass}
                    value={end}
                    aria-describedby={timingHelpId}
                    aria-invalid={invalidTiming || undefined}
                    onChange={(event) => {
                      setEndDraft(event.target.value)
                      setInvalidTiming(false)
                    }}
                  />
                </div>
              </div>
              <p id={timingHelpId} className="text-sm">
                For the selected caption, start is the first visible frame. End is the first frame
                without it.
              </p>
              {invalidTiming && (
                <p role="alert">
                  Choose whole frames inside this timeline without overlapping or reordering
                  captions.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={buttonClass} disabled={!timingModified}>
                  Save timing
                </button>
                {timingModified && (
                  <button type="button" className={buttonClass} onClick={discardTiming}>
                    Discard timing edit
                  </button>
                )}
              </div>
            </fieldset>
          </form>
        </>
      )}
      {free ? (
        <form
          aria-label="Add caption"
          className="rounded border border-current/20 p-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (disabled || modified || timingModified) return
            const startFrame = /^(?:0|[1-9]\d*)$/.test(newStart) ? Number(newStart) : NaN
            const endFrame = /^(?:0|[1-9]\d*)$/.test(newEnd) ? Number(newEnd) : NaN
            if (!isPlainStillCaptionText(newText)) {
              setAddError(
                'Use plain caption text on one line, up to 500 characters, without markup.',
              )
              return
            }
            if (
              stillCaptionInsertionIndex(cues, { startFrame, endFrame, text: newText }, frames) ===
              undefined
            ) {
              setAddError('Choose a free caption range inside this timeline.')
              return
            }
            void onAdd(newText, startFrame, endFrame)
          }}
        >
          <fieldset disabled={disabled || modified || timingModified} className="space-y-2">
            <legend className="font-semibold">Add caption</legend>
            <div className="flex flex-col gap-1">
              <label htmlFor={addTextId}>New caption text</label>
              <textarea
                id={addTextId}
                aria-describedby={addHelpId}
                className={fieldClass}
                rows={2}
                value={newText}
                onChange={(event) => {
                  setNewText(event.target.value)
                  setAddError('')
                }}
              />
            </div>
            <div className="flex flex-wrap gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor={addStartId}>New caption start frame</label>
                <input
                  id={addStartId}
                  aria-describedby={addHelpId}
                  className={fieldClass}
                  type="number"
                  step="1"
                  min="0"
                  max={frames - 1}
                  value={newStart}
                  onChange={(event) => {
                    setNewStartDraft(event.target.value)
                    setAddError('')
                  }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={addEndId}>New caption end frame (exclusive)</label>
                <input
                  id={addEndId}
                  aria-describedby={addHelpId}
                  className={fieldClass}
                  type="number"
                  step="1"
                  min="1"
                  max={frames}
                  value={newEnd}
                  onChange={(event) => {
                    setNewEndDraft(event.target.value)
                    setAddError('')
                  }}
                />
              </div>
            </div>
            <p id={addHelpId} className="text-sm">
              Start is the first visible frame. End is the first frame without the caption.
            </p>
            {addError && <p role="alert">{addError}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={buttonClass} disabled={!newText}>
                Add caption
              </button>
              {adding && (
                <button type="button" className={buttonClass} onClick={discardNewCaption}>
                  Discard new caption
                </button>
              )}
            </div>
          </fieldset>
        </form>
      ) : (
        <p className="text-sm">
          Existing captions cover all frames. Shorten one before adding another.
        </p>
      )}
    </div>
  )
}
