/**
 * CARP-06 — minimal MP4 muxer (ISO-BMFF), no dependencies.
 *
 * Exists because CARP-06 may not adopt a muxing library on its own:
 * package/lockfile changes belong to Agent A, and the Mediabunny
 * adoption decision is recorded in the CARP-06 receipt. This muxer
 * covers exactly the qualified export profile — one AVC video track
 * (avcC supplied by the encoder) plus an optional AAC track (esds
 * supplied by the encoder) — and nothing else. Samples are appended
 * in presentation order; WebCodecs output for this profile carries
 * no B-frame reordering, so DTS == PTS on both tracks and no ctts
 * box is needed.
 *
 * Layout written by `finish()`: ftyp, mdat, moov (movie box last —
 * valid MP4, just not faststart). Each track's samples form a single
 * chunk inside the one mdat; chunk offsets are 64-bit (co64). The
 * muxer is pure — samples in, bytes out — and unit-tested by parsing
 * its own box tree back.
 */

export type MuxSample = {
  data: Uint8Array
  /** Duration in track timescale units. */
  duration: number
  keyframe: boolean
}

type TrackState = {
  kind: 'video' | 'audio'
  timescale: number
  width?: number
  height?: number
  sampleRate?: number
  channels?: number
  codecConfig: Uint8Array // avcC for video, esds payload for audio
  samples: MuxSample[]
}

const u32 = (value: number) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value >>> 0)
  return bytes
}
const u64 = (value: number) => {
  const bytes = new Uint8Array(8)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, Math.floor(value / 2 ** 32))
  view.setUint32(4, value >>> 0)
  return bytes
}
const u16 = (value: number) => {
  const bytes = new Uint8Array(2)
  new DataView(bytes.buffer).setUint16(0, value)
  return bytes
}
const u8 = (value: number) => new Uint8Array([value & 0xff])
const ascii = (text: string) => new Uint8Array([...text].map((char) => char.charCodeAt(0)))
const concat = (parts: Uint8Array[]) => {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}
const box = (type: string, ...parts: Uint8Array[]) => {
  const payload = concat(parts)
  return concat([u32(payload.byteLength + 8), ascii(type), payload])
}
const fullBox = (type: string, version: number, flags: number, ...parts: Uint8Array[]) =>
  box(type, u8(version), u8(flags >> 16), u8(flags >> 8), u8(flags), ...parts)

/** Seconds since 1904-01-01 (the MP4 epoch) for a Unix-ms timestamp. */
const mp4Time = (unixMs: number) => Math.floor(unixMs / 1000) + 2_082_844_800

const IDENTITY_MATRIX = [
  u32(0x00010000),
  u32(0),
  u32(0),
  u32(0),
  u32(0x00010000),
  u32(0),
  u32(0),
  u32(0),
  u32(0x40000000),
]

export class Mp4Muxer {
  private video: TrackState | null = null
  private audio: TrackState | null = null
  private readonly createdMs: number

  constructor(nowMs: number = Date.now()) {
    this.createdMs = nowMs
  }

  addVideoTrack(input: {
    width: number
    height: number
    timescale?: number
    avcC: Uint8Array
  }): void {
    if (this.video) throw new Error('video track already added')
    this.video = {
      kind: 'video',
      timescale: input.timescale ?? 30_000,
      width: input.width,
      height: input.height,
      codecConfig: input.avcC,
      samples: [],
    }
  }

  addAudioTrack(input: {
    sampleRate: number
    channels: number
    timescale?: number
    esds: Uint8Array
  }): void {
    if (this.audio) throw new Error('audio track already added')
    this.audio = {
      kind: 'audio',
      timescale: input.timescale ?? input.sampleRate,
      sampleRate: input.sampleRate,
      channels: input.channels,
      codecConfig: input.esds,
      samples: [],
    }
  }

  addVideoSample(sample: MuxSample): void {
    if (!this.video) throw new Error('no video track')
    this.video.samples.push(sample)
  }

  addAudioSample(sample: MuxSample): void {
    if (!this.audio) throw new Error('no audio track')
    this.audio.samples.push(sample)
  }

  get videoSampleCount(): number {
    return this.video?.samples.length ?? 0
  }

  get sampleBytes(): number {
    const sum = (track: TrackState | null) =>
      track ? track.samples.reduce((total, sample) => total + sample.data.byteLength, 0) : 0
    return sum(this.video) + sum(this.audio)
  }

  private trackDuration(track: TrackState): number {
    return track.samples.reduce((total, sample) => total + sample.duration, 0)
  }

  private sampleTable(track: TrackState, chunkOffset: number): Uint8Array {
    const durations: { count: number; duration: number }[] = []
    for (const sample of track.samples) {
      const last = durations[durations.length - 1]
      if (last && last.duration === sample.duration) last.count += 1
      else durations.push({ count: 1, duration: sample.duration })
    }
    const stts = fullBox(
      'stts',
      0,
      0,
      u32(durations.length),
      ...durations.flatMap((run) => [u32(run.count), u32(run.duration)]),
    )
    const keyframes = track.samples
      .map((sample, index) => (sample.keyframe ? index + 1 : 0))
      .filter((index) => index > 0)
    const stss =
      track.kind === 'video' && keyframes.length !== track.samples.length
        ? [fullBox('stss', 0, 0, u32(keyframes.length), ...keyframes.map(u32))]
        : []
    const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(track.samples.length), u32(1))
    const stsz = fullBox(
      'stsz',
      0,
      0,
      u32(0),
      u32(track.samples.length),
      ...track.samples.map((sample) => u32(sample.data.byteLength)),
    )
    const co64 = fullBox('co64', 0, 0, u32(1), u64(chunkOffset))
    return box('stbl', this.sampleDescription(track), stts, ...stss, stsc, stsz, co64)
  }

  private sampleDescription(track: TrackState): Uint8Array {
    if (track.kind === 'video') {
      const avc1 = box(
        'avc1',
        new Uint8Array(6), // reserved
        u16(1), // data reference index
        u16(0),
        u16(0), // pre-defined / reserved
        u32(0),
        u32(0),
        u32(0), // pre-defined
        u16(track.width ?? 0),
        u16(track.height ?? 0),
        u32(0x00480000),
        u32(0x00480000), // 72 dpi horizontal / vertical
        u32(0), // reserved
        u16(1), // frame count
        new Uint8Array(32), // compressor name
        u16(0x0018), // depth
        u16(0xffff), // pre-defined
        box('avcC', track.codecConfig),
      )
      return fullBox('stsd', 0, 0, u32(1), avc1)
    }
    const mp4a = box(
      'mp4a',
      new Uint8Array(6), // reserved
      u16(1), // data reference index
      u32(0),
      u32(0), // reserved
      u16(track.channels ?? 1),
      u16(16), // sample size
      u16(0),
      u16(0), // reserved
      u32((track.sampleRate ?? 48000) << 16),
      box('esds', track.codecConfig),
    )
    return fullBox('stsd', 0, 0, u32(1), mp4a)
  }

  private trackBox(
    track: TrackState,
    trackId: number,
    movieTimescale: number,
    chunkOffset: number,
  ): Uint8Array {
    const duration = this.trackDuration(track)
    const tkhd = fullBox(
      'tkhd',
      0,
      0x000007, // enabled | in_movie | in_preview
      u32(mp4Time(this.createdMs)),
      u32(mp4Time(this.createdMs)),
      u32(trackId),
      u32(0), // reserved
      u32(Math.round((duration / track.timescale) * movieTimescale)),
      u32(0),
      u32(0), // reserved
      u16(0), // layer
      u16(0), // alternate group
      u16(track.kind === 'audio' ? 0x0100 : 0), // volume
      u16(0), // reserved
      ...IDENTITY_MATRIX,
      u32((track.width ?? 0) << 16),
      u32((track.height ?? 0) << 16),
    )
    const mdhd = fullBox(
      'mdhd',
      0,
      0,
      u32(mp4Time(this.createdMs)),
      u32(mp4Time(this.createdMs)),
      u32(track.timescale),
      u32(duration),
      u16(0x55c4), // 'und' language
      u16(0),
    )
    const hdlr = fullBox(
      'hdlr',
      0,
      0,
      u32(0), // pre-defined
      ascii(track.kind === 'video' ? 'vide' : 'soun'),
      u32(0),
      u32(0),
      u32(0), // reserved
      ascii(track.kind === 'video' ? 'VideoHandler\0' : 'SoundHandler\0'),
    )
    const mediaHeader =
      track.kind === 'video'
        ? fullBox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0))
        : fullBox('smhd', 0, 0, u16(0), u16(0))
    const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)))
    const minf = box('minf', mediaHeader, dinf, this.sampleTable(track, chunkOffset))
    return box('trak', tkhd, box('mdia', mdhd, hdlr, minf))
  }

  /** Serialize the file: ftyp, mdat (64-bit largesize header), moov. */
  finish(): Uint8Array {
    if (!this.video || this.video.samples.length === 0)
      throw new Error('cannot finish an MP4 with no video samples')
    const tracks = [this.video, ...(this.audio ? [this.audio] : [])]
    const ftyp = box(
      'ftyp',
      ascii('isom'),
      u32(0x200),
      ascii('isom'),
      ascii('iso6'),
      ascii('avc1'),
      ascii('mp41'),
    )
    const mdatPayload = concat(
      tracks.flatMap((track) => track.samples.map((sample) => sample.data)),
    )
    const mdatHeader = concat([u32(1), ascii('mdat'), u64(mdatPayload.byteLength + 16)])
    const mdat = concat([mdatHeader, mdatPayload])

    const movieTimescale = 1000
    const videoChunkOffset = ftyp.byteLength + mdatHeader.byteLength
    const audioChunkOffset =
      videoChunkOffset + this.video.samples.reduce((sum, sample) => sum + sample.data.byteLength, 0)
    const mvhd = fullBox(
      'mvhd',
      0,
      0,
      u32(mp4Time(this.createdMs)),
      u32(mp4Time(this.createdMs)),
      u32(movieTimescale),
      u32(
        Math.max(
          ...tracks.map((track) =>
            Math.round((this.trackDuration(track) / track.timescale) * movieTimescale),
          ),
        ),
      ),
      u32(0x00010000), // rate 1.0
      u16(0x0100), // volume
      u16(0), // reserved
      u32(0),
      u32(0), // reserved
      ...IDENTITY_MATRIX,
      u32(0),
      u32(0),
      u32(0),
      u32(0),
      u32(0),
      u32(0), // pre-defined
      u32(tracks.length + 1), // next track id
    )
    const traks = tracks.map((track, index) =>
      this.trackBox(
        track,
        index + 1,
        movieTimescale,
        index === 0 ? videoChunkOffset : audioChunkOffset,
      ),
    )
    return concat([ftyp, mdat, box('moov', mvhd, ...traks)])
  }
}
