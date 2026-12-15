import { describe, expect, it } from 'vitest'
import { qualifyLongEditAudioClock } from '@/modules/creator-studio/video-project/long-edit-audio-clock'

const frames = 390
const samples = frames * 1600
function aligned(channels: 1 | 2) {
  const count = Math.ceil(samples / 1024)
  return {
    streams: [
      {
        codec_type: 'audio',
        codec_name: 'aac',
        profile: 'LC',
        codec_tag_string: 'mp4a',
        sample_rate: '48000',
        time_base: '1/48000',
        start_pts: 0,
        duration_ts: samples,
        nb_frames: String(count + 1),
        channels,
        channel_layout: channels === 1 ? 'mono' : 'stereo',
      },
    ],
    packets: [
      {
        pts: -1024,
        dts: -1024,
        duration: 1024,
        flags: 'KD_',
        side_data_list: [
          { side_data_type: 'Skip Samples', skip_samples: 1024, discard_padding: 0 },
        ],
      },
      ...Array.from({ length: count }, (_, i) => ({
        pts: i * 1024,
        dts: i * 1024,
        duration: Math.min(1024, samples - i * 1024),
        flags: 'K__',
      })),
    ],
  }
}
describe('qualification of longer edit audio', () => {
  it('accepts contiguous mono and stereo on the exact 48 kHz picture grid', () => {
    expect(qualifyLongEditAudioClock(aligned(1), frames)).toBe(1)
    expect(qualifyLongEditAudioClock(aligned(2), frames)).toBe(2)
  })
  it('refuses an offset, internal gap or shortened duration even when the other clocks agree', () => {
    const offset = aligned(1)
    offset.streams[0].start_pts = 1
    const gapped = aligned(1)
    gapped.packets[100].pts++
    gapped.packets[100].dts++
    const shortened = aligned(1)
    shortened.packets.at(-1)!.duration--
    expect(qualifyLongEditAudioClock(offset, frames)).toBeUndefined()
    expect(qualifyLongEditAudioClock(gapped, frames)).toBeUndefined()
    expect(qualifyLongEditAudioClock(shortened, frames)).toBeUndefined()
  })
  it('rejects extra audio streams and incompatible priming', () => {
    const extra = aligned(1)
    extra.streams.push(extra.streams[0])
    const priming = aligned(2)
    const firstPacket = priming.packets[0]
    if (!('side_data_list' in firstPacket) || !firstPacket.side_data_list) {
      throw new Error('Priming fixture is missing its skip-samples metadata')
    }
    firstPacket.side_data_list[0].skip_samples--
    expect(qualifyLongEditAudioClock(extra, frames)).toBeUndefined()
    expect(qualifyLongEditAudioClock(priming, frames)).toBeUndefined()
  })
})
