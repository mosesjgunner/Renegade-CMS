'use client'

import { useId, useState } from 'react'
import { isPlainStillCaptionText, type StillCaptionCue } from './video-project/still-captions'

const frameRange = ({ startFrame, endFrame }: StillCaptionCue) =>
  'Frames ' + startFrame + '–' + (endFrame - 1)

export function StillCaptionTextEditor({
  cues,
  disabled,
  onSave,
}: {
  cues: readonly StillCaptionCue[]
  disabled: boolean
  onSave: (cueId: string, text: string) => Promise<void>
}) {
  const helpId = useId()
  const captionId = useId()
  const [cueId, setCueId] = useState(cues[0]?.id)
  const [draft, setDraft] = useState<string>()
  const [invalid, setInvalid] = useState(false)
  const cue = cues.find((item) => item.id === cueId)
  if (!cue) return null
  const text = draft ?? cue.text
  const modified = text !== cue.text
  const buttonClass = 'min-h-10 rounded border border-current px-3 disabled:opacity-50'
  const fieldClass = 'rounded border border-current/40 bg-transparent px-3 py-2'

  return (
    <form
      aria-label="Edit caption text"
      className="rounded border border-current/20 p-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (disabled || !modified) return
        if (!isPlainStillCaptionText(text)) {
          setInvalid(true)
          return
        }
        void onSave(cue.id, text)
      }}
    >
      <fieldset disabled={disabled} className="space-y-2">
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
      </fieldset>
    </form>
  )
}
