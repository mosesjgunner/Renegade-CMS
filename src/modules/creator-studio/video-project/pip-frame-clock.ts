import { buildFramePlan } from './frame-plan'
import type { PictureInPictureLayout } from './picture-in-picture-layout'

/** Use the shared clock only after the existing PIP layout and source checks.
 * This does not widen the silent-only format or replace asset authorization.
 */
export function compilePipFrameClock(layout: PictureInPictureLayout) {
  const ids = ['base', 'inset'] as const
  const plan = buildFramePlan(
    { numerator: 30n, denominator: 1n },
    BigInt(layout.frames),
    ids.map((id) => {
      const item = layout[id]
      if (item.to !== item.from + item.duration) throw new RangeError('Invalid PIP source span')
      return {
        id,
        kind: 'picture',
        clips: [
          {
            id,
            mediaId: item.assetId,
            start: BigInt(item.start),
            end: BigInt(item.start + item.duration),
            sourceIn: BigInt(item.from),
            sourceFrames: BigInt(item.sourceFrames),
          },
        ],
      }
    }),
  )
  const span = (id: (typeof ids)[number]) => {
    const [range] = plan.pictureSpans(id)
    return {
      assetId: range.mediaId,
      start: Number(range.start),
      end: Number(range.end),
      from: Number(range.sourceIn),
      to: Number(range.sourceIn + range.end - range.start),
    }
  }
  return {
    base: span('base'),
    inset: span('inset'),
    at(frame: number) {
      const picture = plan.pictureAt(BigInt(frame))
      const base = picture.find(({ laneId }) => laneId === 'base')
      const inset = picture.find(({ laneId }) => laneId === 'inset')
      if (!base) throw new RangeError('PIP base frame is missing')
      return {
        base: Number(base.sourceFrame),
        inset: inset ? Number(inset.sourceFrame) : undefined,
      }
    },
  }
}
