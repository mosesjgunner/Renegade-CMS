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
import { createVfrConform } from './vfr-conform'

const exec = promisify(execFile)
const unsupported = () =>
  editConflict('Slip is available only for short, silent, same-rate MP4 source footage.')

type Stream = {
  codec_type?: string
  codec_name?: string
  width?: number
  height?: number
  duration?: string
  start_pts?: number
  duration_ts?: number
  avg_frame_rate?: string
  time_base?: string
}

type Rate = { num: number; den: number }
type PictureTiming = {
  video: Stream
  ticks: bigint[]
  num: bigint
  den: bigint
  lastDuration?: number
}

export async function verifySlipSource(
  payload: Payload,
  actor: SubmissionActor,
  pin: Dependency,
  rate: Rate,
) {
  return withOwnedPictureTiming(
    payload,
    actor,
    pin,
    rate,
    unsupported,
    ({ video, ticks, num, den }) => {
      if (video.avg_frame_rate !== `${rate.num}/${rate.den}`) throw unsupported()
      for (let i = 1; i < ticks.length; i++) {
        if ((ticks[i] - ticks[i - 1]) * num * BigInt(rate.num) !== den * BigInt(rate.den))
          throw unsupported()
      }
      return { rate, frameCount: ticks.length, checksum: pin.checksum }
    },
  )
}

const unsupportedVfr = () =>
  editConflict('Conform needs short, silent MP4 footage with a measurable presentation timeline.')

/** Internal only; the caller does not supply timestamps or a frame map. */
export async function readOwnedVfrConform(
  payload: Payload,
  actor: SubmissionActor,
  pin: Dependency,
  rate: Rate,
) {
  return withOwnedPictureTiming(payload, actor, pin, rate, unsupportedVfr, (timing) => {
    const { video, ticks, num, den, lastDuration } = timing
    if (
      !Number.isSafeInteger(video.start_pts) ||
      !Number.isSafeInteger(video.duration_ts) ||
      !Number.isSafeInteger(lastDuration) ||
      lastDuration! <= 0 ||
      ticks.length < 3 ||
      !ticks.slice(2).some((tick, i) => tick - ticks[i + 1] !== ticks[1] - ticks[0])
    )
      throw unsupportedVfr()
    const end = BigInt(video.start_pts!) + BigInt(video.duration_ts!)
    if (
      BigInt(video.start_pts!) !== ticks[0] ||
      end !== ticks[ticks.length - 1] + BigInt(lastDuration!) ||
      (end - ticks[0]) * num > 30n * den
    )
      throw unsupportedVfr()
    return Object.freeze({
      checksum: pin.checksum,
      sourceEnd: Object.freeze({ ticks: end - ticks[0], numerator: num, denominator: den }),
      sourceFrameCount: ticks.length,
      conform: createVfrConform(
        ticks,
        end,
        { numerator: num, denominator: den },
        { numerator: BigInt(rate.num), denominator: BigInt(rate.den) },
        1800,
      ),
    })
  })
}

async function withOwnedPictureTiming<T>(
  payload: Payload,
  actor: SubmissionActor,
  pin: Dependency,
  rate: Rate,
  unsupported: () => Error,
  inspect: (timing: PictureTiming) => T,
): Promise<T> {
  if (
    pin.mimeType !== 'video/mp4' ||
    pin.size > 32 * 1024 * 1024 ||
    !Number.isSafeInteger(rate.num) ||
    !Number.isSafeInteger(rate.den) ||
    rate.num <= 0 ||
    rate.den <= 0 ||
    BigInt(rate.num) > 60n * BigInt(rate.den)
  )
    throw unsupported()
  const proof = await tryWithExecutionLock(payload, 'creator-video-slip-source-probe', () =>
    probeOwnedPicture(payload, actor, pin, unsupported, inspect),
  )
  if (!proof.acquired) throw editConflict('Another video source is being checked. Retry shortly.')
  return proof.value
}

async function probeOwnedPicture<T>(
  payload: Payload,
  actor: SubmissionActor,
  pin: Dependency,
  unsupported: () => Error,
  inspect: (timing: PictureTiming) => T,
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
      'stream=codec_type,codec_name,width,height,duration,start_pts,duration_ts,avg_frame_rate,time_base',
    ])) as { streams?: Stream[] }
    const video = streams?.[0]
    if (
      streams?.length !== 1 ||
      video?.codec_type !== 'video' ||
      video.codec_name !== 'h264' ||
      !video.width ||
      !video.height ||
      video.width > 1920 ||
      video.height > 1920 ||
      video.width * video.height > 1920 * 1080 ||
      !Number.isFinite(Number(video.duration)) ||
      Number(video.duration) <= 0 ||
      Number(video.duration) > 30 ||
      !/^\d+\/[1-9]\d*$/.test(video.time_base ?? '')
    )
      throw unsupported()
    const [num, den] = video.time_base!.split('/').map(BigInt)
    if (num <= 0n) throw unsupported()
    const { frames } = (await probe([
      '-show_frames',
      '-show_entries',
      'frame=best_effort_timestamp,duration',
    ])) as { frames?: { best_effort_timestamp?: number; duration?: number }[] }
    if (!frames?.length || frames.length > 1800) throw unsupported()
    const ticks = frames.map(({ best_effort_timestamp: stamp }) => {
      if (!Number.isSafeInteger(stamp) || stamp === undefined) throw unsupported()
      return BigInt(stamp)
    })
    if (ticks.some((tick, i) => i > 0 && tick <= ticks[i - 1])) throw unsupported()
    return inspect({ video, ticks, num, den, lastDuration: frames[frames.length - 1].duration })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
