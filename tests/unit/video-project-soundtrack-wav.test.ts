import { describe, expect, it } from 'vitest'
import {
  soundtrackMaxFrames,
  soundtrackPcm,
  soundtrackSamplesPerFrame,
} from '../../src/modules/creator-studio/video-project/soundtrack-wav'

function fixture(samples = soundtrackSamplesPerFrame, metadata?: Buffer) {
  const format = Buffer.alloc(24)
  format.write('fmt ')
  format.writeUInt32LE(16, 4)
  format.writeUInt16LE(1, 8)
  format.writeUInt16LE(1, 10)
  format.writeUInt32LE(48_000, 12)
  format.writeUInt32LE(96_000, 16)
  format.writeUInt16LE(2, 20)
  format.writeUInt16LE(16, 22)
  const data = Buffer.alloc(8 + samples * 2, 0x23)
  data.write('data')
  data.writeUInt32LE(samples * 2, 4)
  const header = Buffer.from('RIFF_XXXWAVE')
  const wave = Buffer.concat([header, format, ...(metadata ? [metadata] : []), data])
  wave.writeUInt32LE(wave.length - 8, 4)
  return wave
}

describe('bounded Video Studio soundtrack PCM', () => {
  it('returns exactly the original PCM (with or without padded INFO metadata)', () => {
    const list = Buffer.from('LIST_XXXINFOx\0')
    list.writeUInt32LE(5, 4)
    for (const wave of [fixture(), fixture(undefined, list)]) {
      const result = soundtrackPcm(wave)
      expect(result?.frames).toBe(1)
      expect(result?.pcm).toEqual(Buffer.alloc(soundtrackSamplesPerFrame * 2, 0x23))
      const unpooled = new Uint8Array(wave.length + 2)
      unpooled.set(wave, 1)
      expect(soundtrackPcm(unpooled.subarray(1, -1))?.pcm).toEqual(
        new Uint8Array(soundtrackSamplesPerFrame * 2).fill(0x23),
      )
    }
  })

  it('refuses partial frames and audio beyond the profile cap', () => {
    expect(soundtrackPcm(fixture(0))).toBeUndefined()
    expect(soundtrackPcm(fixture(soundtrackSamplesPerFrame - 1))).toBeUndefined()
    expect(soundtrackPcm(fixture(soundtrackSamplesPerFrame * soundtrackMaxFrames))?.frames).toBe(
      soundtrackMaxFrames,
    )
    expect(
      soundtrackPcm(fixture(soundtrackSamplesPerFrame * (soundtrackMaxFrames + 1))),
    ).toBeUndefined()
  })

  it('rejects mismatched chunks, encodings, layouts, and truncated input', () => {
    const malformed = [
      (wav: Buffer) => wav.write('RIFX'),
      (wav: Buffer) => wav.writeUInt16LE(3, 20),
      (wav: Buffer) => wav.writeUInt16LE(2, 22),
      (wav: Buffer) => wav.writeUInt32LE(44_100, 24),
      (wav: Buffer) => wav.writeUInt16LE(8, 34),
      (wav: Buffer) => wav.writeUInt32LE(0xffffffff, 40),
      (wav: Buffer) => wav.write('JUNK', 36),
    ]
    for (const change of malformed) {
      const wave = fixture()
      change(wave)
      expect(soundtrackPcm(wave)).toBeUndefined()
    }
    expect(soundtrackPcm(fixture().subarray(0, -1))).toBeUndefined()
  })
})
