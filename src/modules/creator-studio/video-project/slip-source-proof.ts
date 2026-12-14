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
  editConflict(
    'Use short H.264 MP4 footage at the sequence frame rate, with no sound or one aligned 48 kHz AAC-LC track.',
  )

type Stream = {
  codec_type?: string
  codec_name?: string
  profile?: string
  channels?: number
  sample_rate?: string
  width?: number
  height?: number
  duration?: string
  start_pts?: number
  duration_ts?: number
  avg_frame_rate?: string
  time_base?: string
  pix_fmt?: string
  color_range?: string
  color_space?: string
  color_transfer?: string
  color_primaries?: string
  sample_aspect_ratio?: string
  side_data_list?: readonly { rotation?: number }[]
}

type Rate = { num: number; den: number }
type PictureTiming = {
  video: Stream
  ticks: bigint[]
  num: bigint
  den: bigint
  lastDuration?: number
  audio?: Stream
}

export async function verifySlipSource(
  payload: Payload,
  actor: SubmissionActor,
  pin: Dependency,
  rate: Rate,
) {
  const { frameCount, checksum } = await verifyCfrSource(payload, actor, pin, rate)
  return { rate, frameCount, checksum }
}

export async function verifyCfrSource(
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
    true,
    unsupported,
    ({ video, ticks, num, den, audio }) => {
      if (video.avg_frame_rate !== `${rate.num}/${rate.den}`) throw unsupported()
      for (let i = 1; i < ticks.length; i++) {
        if ((ticks[i] - ticks[i - 1]) * num * BigInt(rate.num) !== den * BigInt(rate.den))
          throw unsupported()
      }
      const expectedSamples = Math.round((ticks.length * rate.den * 48_000) / rate.num)
      if (
        audio &&
        (ticks[0] !== 0n ||
          video.start_pts !== 0 ||
          audio.start_pts !== 0 ||
          audio.time_base !== '1/48000' ||
          !Number.isSafeInteger(audio.duration_ts) ||
          audio.duration_ts! <= 0 ||
          Math.abs(audio.duration_ts! - expectedSamples) > 1024)
      )
        throw unsupported()
      return {
        frameCount: ticks.length,
        checksum: pin.checksum,
        audioChannels: audio?.channels,
        picture: {
          width: video.width,
          height: video.height,
          isUnrotatedBt709:
            ticks[0] === 0n &&
            video.pix_fmt === 'yuv420p' &&
            video.color_range === 'tv' &&
            video.color_space === 'bt709' &&
            video.color_transfer === 'bt709' &&
            video.color_primaries === 'bt709' &&
            (video.sample_aspect_ratio === '1:1' || video.sample_aspect_ratio === 'N/A') &&
            !(video.side_data_list ?? []).some(
              ({ rotation }) => rotation !== undefined && rotation !== 0,
            ),
        },
      }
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
  return withOwnedPictureTiming(payload, actor, pin, rate, false, unsupportedVfr, (timing) => {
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
  allowAudio: boolean,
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
    probeOwnedPicture(payload, actor, pin, allowAudio, unsupported, inspect),
  )
  if (!proof.acquired) throw editConflict('Another video source is being checked. Retry shortly.')
  return proof.value
}

async function probeOwnedPicture<T>(
  payload: Payload,
  actor: SubmissionActor,
  pin: Dependency,
  allowAudio: boolean,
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
      'stream=codec_type,codec_name,profile,channels,sample_rate,width,height,duration,start_pts,duration_ts,avg_frame_rate,time_base,pix_fmt,color_range,color_space,color_transfer,color_primaries,sample_aspect_ratio:stream_side_data=rotation',
    ])) as { streams?: Stream[] }
    const video = streams?.find(({ codec_type }) => codec_type === 'video')
    const audio = streams?.find(({ codec_type }) => codec_type === 'audio')
    if (
      streams?.length !== (audio ? 2 : 1) ||
      (audio &&
        (!allowAudio ||
          audio.codec_name !== 'aac' ||
          audio.profile !== 'LC' ||
          audio.sample_rate !== '48000' ||
          (audio.channels !== 1 && audio.channels !== 2))) ||
      !video ||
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
      '-select_streams',
      'v:0',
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
    if (audio) {
      // Container duration alone cannot prove that decoding preserves the clock.
      const decoded = (await probe([
        '-select_streams',
        'a:0',
        '-show_frames',
        '-show_entries',
        'frame=best_effort_timestamp,nb_samples,channels',
      ])) as {
        frames?: { best_effort_timestamp?: number; nb_samples?: number; channels?: number }[]
      }
      if (!decoded.frames?.length || decoded.frames.length > 1500) throw unsupported()
      let next = 0
      for (const frame of decoded.frames) {
        const count = frame.nb_samples
        if (
          frame.best_effort_timestamp !== next ||
          frame.channels !== audio.channels ||
          !Number.isSafeInteger(count) ||
          count! < 1 ||
          count! > 1024
        )
          throw unsupported()
        next += count!
      }
      if (!Number.isSafeInteger(audio.duration_ts) || Math.abs(next - audio.duration_ts!) > 1024)
        throw unsupported()
    }
    return inspect({
      video,
      ticks,
      num,
      den,
      audio,
      lastDuration: frames[frames.length - 1].duration,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
