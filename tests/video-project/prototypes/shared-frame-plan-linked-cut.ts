import { readVideoProjectDocument } from '../../../src/modules/creator-studio/video-project/project-document'

type Project = Extract<ReturnType<typeof readVideoProjectDocument>, { ok: true }>['document']
type Target = Readonly<{ clipId: string; rightId: string }>

function fail(message: string): never {
  throw new RangeError(message)
}
const read = (input: unknown) => {
  const result = readVideoProjectDocument(input)
  return result.ok ? result.document : fail('Invalid project document')
}
const plainClipKeys = ['id', 'timelineStartFrame', 'durationFrames', 'linkedGroupId', 'mediaRef']
const plainRefKeys = ['mediaId', 'sourceInFrame', 'sourceOutFrame']

/** P1 prototype: strict same-rate CFR linked cut. Does not confer source access or authorize saves. */
export function splitLinkedFixture(
  input: unknown,
  atFrame: number,
  targets: readonly Target[],
  rightGroupId: string,
) {
  const project = read(input)
  const sequence = project.sequences.find((s) => s.id === project.activeSequenceId)!
  if (sequence.rate.num !== 30 || sequence.rate.den !== 1) fail('Expected exact CFR30')
  const entries = sequence.tracks.flatMap((track) => track.clips.map((clip) => ({ track, clip })))
  const occupiedIds = new Set(
    project.sequences.flatMap((seq) =>
      seq.tracks.flatMap((track) => track.clips.map(({ id }) => id)),
    ),
  )
  const occupiedGroups = new Set(
    project.sequences.flatMap((seq) =>
      seq.tracks.flatMap((track) => track.clips.map(({ linkedGroupId }) => linkedGroupId)),
    ),
  )
  const groupId = entries.find(({ clip }) => clip.id === targets[0]?.clipId)?.clip.linkedGroupId
  const selected = new Map(targets.map(({ clipId, rightId }) => [clipId, rightId]))
  if (
    !Number.isSafeInteger(atFrame) ||
    !groupId ||
    !rightGroupId ||
    occupiedGroups.has(rightGroupId) ||
    selected.size !== targets.length
  )
    fail('Invalid linked split selection')
  const members = entries.filter(({ clip }) => clip.linkedGroupId === groupId)
  if (
    members.length < 2 ||
    members.length !== selected.size ||
    !members.some(({ track }) => track.kind === 'video') ||
    !members.some(({ track }) => track.kind === 'audio')
  )
    fail('Select the complete linked sound and picture group')
  for (const { track, clip } of members) {
    const id = selected.get(clip.id)
    if (!id || occupiedIds.has(id)) fail('Invalid split clip identity')
    if (track.locked || (track.kind !== 'video' && track.kind !== 'audio'))
      fail('Track cannot be split')
    occupiedIds.add(id)
    const ref = clip.mediaRef
    const media = project.media.find(({ mediaId }) => mediaId === ref?.mediaId)
    if (
      !media ||
      !('kind' in media) ||
      'vfr' in media ||
      !Number.isSafeInteger(media.durationFrames) ||
      media.durationFrames! < (ref?.sourceOutFrame ?? Infinity)
    )
      fail('Missing source frame bounds')
    if (track.kind === 'video') {
      const rate = 'sourceRate' in media ? media.sourceRate : null
      if (
        media.kind !== 'video' ||
        !rate ||
        typeof rate !== 'object' ||
        !('num' in rate) ||
        rate.num !== 30 ||
        !('den' in rate) ||
        rate.den !== 1
      )
        fail('Missing same-rate picture clock')
    } else if (
      media.kind !== 'audio' ||
      !('durationSamples' in media) ||
      typeof media.durationSamples !== 'number' ||
      !Number.isSafeInteger(media.durationSamples) ||
      media.durationSamples < 1600 * (ref?.sourceOutFrame ?? Infinity)
    ) {
      fail('Missing frame-aligned sound extent')
    }
    if (
      !ref ||
      Object.keys(clip).some((k) => !plainClipKeys.includes(k)) ||
      Object.keys(ref).some((k) => !plainRefKeys.includes(k)) ||
      ref.sourceOutFrame - ref.sourceInFrame !== clip.durationFrames ||
      atFrame <= clip.timelineStartFrame ||
      atFrame >= clip.timelineStartFrame + clip.durationFrames ||
      sequence.transitions?.some((t) => t.leftClipId === clip.id || t.rightClipId === clip.id)
    )
      fail('Linked clip is outside the supported split profile')
  }
  const next: Project = {
    ...project,
    sequences: project.sequences.map((seq) =>
      seq !== sequence
        ? seq
        : {
            ...sequence,
            tracks: sequence.tracks.map((track) => ({
              ...track,
              clips: track.clips.flatMap((clip) => {
                const rightId = selected.get(clip.id)
                if (!rightId) return [clip]
                const leftLength = atFrame - clip.timelineStartFrame
                const ref = clip.mediaRef!
                const out = ref.sourceInFrame + leftLength
                return [
                  {
                    ...clip,
                    durationFrames: leftLength,
                    mediaRef: { ...ref, sourceOutFrame: out },
                  },
                  {
                    ...clip,
                    id: rightId,
                    linkedGroupId: rightGroupId,
                    timelineStartFrame: atFrame,
                    durationFrames: clip.durationFrames - leftLength,
                    mediaRef: { ...ref, sourceInFrame: out },
                  },
                ]
              }),
            })),
          },
    ),
  }
  read(next)
  const before = JSON.stringify(project)
  const applied = JSON.stringify(next)
  return {
    project: next,
    // Prototype checkpoint guard only. Production must use authoritative revision/pin checks.
    undo: (current: unknown) =>
      JSON.stringify(read(current)) === applied
        ? read(JSON.parse(before))
        : fail('Project changed since the linked split'),
  }
}
