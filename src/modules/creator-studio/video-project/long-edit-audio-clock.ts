import { longEditProxyMaxFrames } from './long-edit-proxy-window'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export const longEditSamplesPerFrame = 1600
const packetSamples = 1024

/** Accept one contiguous 48 kHz AAC-LC track on this bounded CFR30 profile.
 * FFprobe must describe the same private materialized bytes as the picture. */
export function qualifyLongEditAudioClock(probe: unknown, videoFrames: number) {
  if (
    !Number.isSafeInteger(videoFrames) ||
    videoFrames <= 360 ||
    videoFrames > longEditProxyMaxFrames
  )
    return
  const samples = videoFrames * longEditSamplesPerFrame
  const count = Math.ceil(samples / packetSamples)
  if (
    !isRecord(probe) ||
    !Array.isArray(probe.streams) ||
    probe.streams.length !== 1 ||
    !Array.isArray(probe.packets) ||
    probe.packets.length !== count + 1
  )
    return
  const [audio] = probe.streams
  if (!isRecord(audio)) return
  const channels =
    audio.channels === 1 && audio.channel_layout === 'mono'
      ? 1
      : audio.channels === 2 && audio.channel_layout === 'stereo'
        ? 2
        : undefined
  if (
    !channels ||
    audio.codec_type !== 'audio' ||
    audio.codec_name !== 'aac' ||
    audio.codec_tag_string !== 'mp4a' ||
    audio.profile !== 'LC' ||
    audio.sample_rate !== '48000' ||
    audio.time_base !== '1/48000' ||
    audio.start_pts !== 0 ||
    audio.duration_ts !== samples ||
    audio.nb_frames !== String(count + 1)
  )
    return
  const [priming] = probe.packets
  if (
    !isRecord(priming) ||
    priming.pts !== -packetSamples ||
    priming.dts !== -packetSamples ||
    priming.duration !== packetSamples ||
    priming.flags !== 'KD_' ||
    !Array.isArray(priming.side_data_list) ||
    priming.side_data_list.length !== 1
  )
    return
  const [skip] = priming.side_data_list
  if (
    !isRecord(skip) ||
    skip.side_data_type !== 'Skip Samples' ||
    skip.skip_samples !== packetSamples ||
    skip.discard_padding !== 0
  )
    return
  for (let index = 0; index < count; index++) {
    const pts = index * packetSamples
    const packet = probe.packets[index + 1]
    if (
      !isRecord(packet) ||
      packet.pts !== pts ||
      packet.dts !== pts ||
      packet.duration !== Math.min(packetSamples, samples - pts) ||
      packet.flags !== 'K__' ||
      packet.side_data_list !== undefined
    )
      return
  }
  return channels
}
