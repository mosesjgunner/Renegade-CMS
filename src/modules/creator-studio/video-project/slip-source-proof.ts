import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Payload } from 'payload'
import { loadConfig } from '../../core/config'
import { tryWithExecutionLock } from '../../operations/execution-lock'
import { resolveFfprobeBinary } from '../../media/ffmpeg'
import { editConflict, type Dependency } from '../media-edit-projects'
import { materializeEditSources } from '../media-edit-sources'
import type { SubmissionActor } from '../submission-targets'

const exec = promisify(execFile)
const unsupported = () =>
  editConflict('Slip is available only for short, silent, same-rate MP4 source footage.')

type Stream = {
  codec_type?: string
  codec_name?: string
  width?: number
  height?: number
  duration?: string
  avg_frame_rate?: string
  time_base?: string
}

export async function verifySlipSource(
  payload: Payload,
  actor: SubmissionActor,
  pin: Dependency,
  rate: { num: number; den: number },
) {
  if (pin.mimeType !== 'video/mp4' || pin.size > 32 * 1024 * 1024 || rate.num > 60 * rate.den)
    throw unsupported()
  const proved = await tryWithExecutionLock(payload, 'creator-video-slip-source-probe', () =>
    probeSlipSource(payload, actor, pin, rate),
  )
  if (!proved.acquired) throw editConflict('Another video source is being checked. Retry shortly.')
  return proved.value
}

async function probeSlipSource(
  payload: Payload,
  actor: SubmissionActor,
  pin: Dependency,
  rate: { num: number; den: number },
) {
  const signal = AbortSignal.timeout(10_000)
  const dir = await mkdtemp(path.join(tmpdir(), 'video-slip-proof-'))
  try {
    const files = await materializeEditSources(payload, loadConfig(), actor, [pin], dir, signal)
    const file = files.get(pin.id)
    if (!file) throw unsupported()
    const location = path.join(dir, file.filename)
    const probe = async (fields: string[]) => {
      try {
        const { stdout, stderr } = await exec(
          resolveFfprobeBinary(),
          [
            '-v',
            'error',
            '-protocol_whitelist',
            'file',
            '-enable_drefs',
            '0',
            '-use_absolute_path',
            '0',
            '-f',
            'mov',
            '-threads',
            '1',
            '-max_pixels',
            '2073600',
            ...fields,
            '-of',
            'json',
            location,
          ],
          { signal, maxBuffer: 512 * 1024 },
        )
        if (stderr.trim()) throw unsupported()
        return JSON.parse(stdout)
      } catch {
        throw unsupported()
      }
    }
    const { streams } = (await probe([
      '-show_streams',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,duration,avg_frame_rate,time_base',
    ])) as { streams?: Stream[] }
    const video = streams?.[0]
    const fps = `${rate.num}/${rate.den}`
    if (
      streams?.length !== 1 ||
      video?.codec_type !== 'video' ||
      video.codec_name !== 'h264' ||
      !video.width ||
      !video.height ||
      video.width > 1920 ||
      video.height > 1920 ||
      video.width * video.height > 1920 * 1080 ||
      video.avg_frame_rate !== fps ||
      !Number.isFinite(Number(video.duration)) ||
      Number(video.duration) <= 0 ||
      Number(video.duration) > 30 ||
      !/^\d+\/[1-9]\d*$/.test(video.time_base ?? '')
    )
      throw unsupported()
    const [num, den] = video.time_base!.split('/').map(BigInt)
    if (num <= 0n) throw unsupported()
    // Average rate alone admits VFR. Every decoded presentation timestamp
    // must lie on an evenly spaced integer clock matching the sequence.
    const { frames } = (await probe([
      '-show_frames',
      '-show_entries',
      'frame=best_effort_timestamp',
    ])) as { frames?: { best_effort_timestamp?: number }[] }
    if (!frames?.length || frames.length > 1800) throw unsupported()
    let prior: number | undefined
    for (const { best_effort_timestamp: stamp } of frames) {
      if (!Number.isSafeInteger(stamp) || stamp === undefined) throw unsupported()
      if (
        prior !== undefined &&
        (BigInt(stamp) - BigInt(prior)) * num * BigInt(rate.num) !== den * BigInt(rate.den)
      )
        throw unsupported()
      prior = stamp
    }
    return { rate, frameCount: frames.length, checksum: pin.checksum }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
