import { describe, expect, it } from 'vitest'
import {
  isPipAvcIdr,
  readPipDecodeWindows,
} from '@/modules/creator-studio/video-project/picture-in-picture-window'

const accessUnit = (kind: number) => [0, 0, 0, 2, kind, 0]
const fixture = (frames: number[], keys: number[], markedIdrs = keys) => ({
  packets: frames.map((frame, i) => ({
    frame,
    key: keys.includes(i),
    offset: i * 6,
    length: 6,
  })),
  bytes: new Uint8Array(frames.flatMap((_, i) => accessUnit(markedIdrs.includes(i) ? 0x65 : 0x41))),
})

describe('IDR-bounded picture-in-picture decode windows', () => {
  it('keeps B-frame decode order and admits a short final group', () => {
    const { bytes, packets } = fixture([0, 3, 1, 2, 5, 4, 6, 8, 7], [0, 6])
    const windows = readPipDecodeWindows(packets, bytes)
    expect(windows?.map(({ first, end }) => [first, end])).toEqual([
      [0, 6],
      [6, 9],
    ])
    expect(windows?.[0].packets.map(({ frame }) => frame)).toEqual([0, 3, 1, 2, 5, 4])
  })

  it('does not treat a sync-marked recovery frame as an IDR', () => {
    const { bytes, packets } = fixture([0, 1, 2, 3], [0, 2], [0])
    expect(readPipDecodeWindows(packets, bytes)).toBeUndefined()
  })

  it('rejects oversize, missing, duplicate, or leaking presentation windows', () => {
    for (const { packets, bytes } of [
      fixture([0, 1, 2, 3, 4, 5, 6], [0]),
      fixture([0, 1, 2], []),
      fixture([0, 2, 2], [0]),
      fixture([0, 3, 1, 2], [0, 2]),
      fixture([0, 1, 3], [0]),
      fixture([0, 2, 1, 4], [0, 3]),
    ]) {
      expect(readPipDecodeWindows(packets, bytes)).toBeUndefined()
    }
  })

  it('checks AVC unit bounds and requires unambiguous IDR-only picture slices', () => {
    const good = new Uint8Array([...accessUnit(6), ...accessUnit(0x65), ...accessUnit(0x65)])
    expect(isPipAvcIdr(good, 0, good.byteLength)).toBe(true)
    for (const bad of [
      new Uint8Array(accessUnit(6)),
      new Uint8Array([...accessUnit(0x65), ...accessUnit(0x41)]),
      new Uint8Array([...accessUnit(0x65), 0]),
      new Uint8Array(accessUnit(0xe5)),
      new Uint8Array([0, 0, 1, 0, 0x65]),
      new Uint8Array([0, 0, 0, 0, 0x65]),
    ]) {
      expect(isPipAvcIdr(bad, 0, bad.byteLength)).toBe(false)
    }
    expect(isPipAvcIdr(good, 1, good.byteLength)).toBe(false)
  })
})
