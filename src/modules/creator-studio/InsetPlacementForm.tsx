'use client'

import { useId } from 'react'
import { pipCorners, type PipCorner } from './video-project/picture-in-picture-layout'

export type InsetPlacement = {
  assetId: string
  startFrame: number
  durationFrames: number
  corner: PipCorner
}

export function InsetPlacementForm({
  videos,
  frames,
  disabled,
  onSave,
}: {
  videos: readonly { id: string; title: string }[]
  frames: number
  disabled: boolean
  onSave: (placement: InsetPlacement) => void
}) {
  const help = useId()
  const field = 'rounded border border-current/40 bg-transparent px-3 py-2'
  return (
    <form
      aria-label="Add picture-in-picture"
      aria-describedby={help}
      onSubmit={(event) => {
        event.preventDefault()
        if (disabled) return
        const data = new FormData(event.currentTarget)
        const assetId = String(data.get('source') ?? '')
        const corner = pipCorners.find((item) => item === data.get('corner'))
        const start = String(data.get('start') ?? ''),
          length = String(data.get('length') ?? '')
        if (
          !videos.some(({ id }) => id === assetId) ||
          !corner ||
          !/^\d{1,3}$/.test(start) ||
          !/^\d{1,3}$/.test(length)
        )
          return
        onSave({ assetId, corner, startFrame: Number(start), durationFrames: Number(length) })
      }}
    >
      <fieldset disabled={disabled} className="space-y-2 rounded border border-current/30 p-3">
        <legend className="font-semibold">Add picture-in-picture</legend>
        <p id={help} className="text-sm">
          Use a different silent 30 fps SDR BT.709 MP4. The main clip must match the canvas. Frame 0
          is the start.
        </p>
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1">
            Inset video
            <select name="source" className={field} defaultValue="" required>
              <option value="">Select an inset video</option>
              {videos.map((video) => (
                <option key={video.id} value={video.id}>
                  {video.title}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Inset corner
            <select name="corner" className={field} defaultValue="top-right">
              <option value="top-right">Top right</option>
              <option value="top-left">Top left</option>
              <option value="bottom-right">Bottom right</option>
              <option value="bottom-left">Bottom left</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Inset start frame
            <input
              name="start"
              className={field}
              type="number"
              min={0}
              max={frames - 1}
              step={1}
              defaultValue="0"
              required
            />
          </label>
          <label className="flex flex-col gap-1">
            Inset length in frames
            <input
              name="length"
              className={field}
              type="number"
              min={1}
              max={frames}
              step={1}
              defaultValue={Math.min(6, frames)}
              required
            />
          </label>
        </div>
        <button className={field} type="submit">
          Check and save inset
        </button>
      </fieldset>
    </form>
  )
}
