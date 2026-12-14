import { describe, expect, it } from 'vitest'
import {
  pipFitsDecodedBudget,
  pipFrameTimestamp,
  readPipAvcDescription,
  readPipPackets,
} from '@/modules/creator-studio/video-project/picture-in-picture-index'

const avc = [
  '00000000: 0164 000b ffe1 001c 6764 000b acd9 428d  .d......gd....B.',
  '00000010: b016 a020 2028 0000 0300 0800 0003 01e0  ...  (..........',
  '00000020: 78a1 4cb0 0100 0668 ebe3 cb22 c0fd f8f8  x.L....h..."....',
  '00000030: 00                                       .',
].join('\n')

const packets = [
  { pos: '32', size: '20', pts: 0, dts: -2, flags: 'K__' },
  { pos: '52', size: '20', pts: 3, dts: -1, flags: '___' },
  { pos: '72', size: '16', pts: 1, dts: 0, flags: '___' },
  { pos: '88', size: '16', pts: 2, dts: 1, flags: '___' },
]

describe('picture-in-picture source index', () => {
  it('reads only bounded AVC config records, not injected data or reordered hexdump rows', () => {
    expect(readPipAvcDescription(avc)?.codec).toBe('avc1.64000b')
    expect(readPipAvcDescription(avc)?.description).toHaveLength(49)
    for (const changed of [
      avc.replace('00000010', '00000020'),
      avc.replace('001c 6764', 'fffe 6764'),
      avc.replace('ffe1', 'ffe0'),
      avc.replace('f8f8', 'faf8'),
      avc.slice(0, 29),
    ])
      expect(readPipAvcDescription(changed)).toBeUndefined()
  })

  it('returns indexes in decode order with independently verified presentation identities', () => {
    expect(readPipPackets(packets, '1/30', 4, 104)).toEqual([
      { offset: 32, length: 20, frame: 0, key: true },
      { offset: 52, length: 20, frame: 3, key: false },
      { offset: 72, length: 16, frame: 1, key: false },
      { offset: 88, length: 16, frame: 2, key: false },
    ])
    expect([0, 1, 2, 3].map(pipFrameTimestamp)).toEqual([0, 33333, 66667, 100000])
    expect(
      readPipPackets(
        [...packets].sort((a, b) => a.pts - b.pts),
        '1/30',
        4,
        104,
      ),
    ).toBeUndefined()
  })

  it('refuses invalid first keys, duplicate times, fractional ticks and overlapping/oversize bytes', () => {
    for (const bad of [
      [{ ...packets[0], flags: '___' }, ...packets.slice(1)],
      [...packets.slice(0, 3), { ...packets[3], pts: 3 }],
      [...packets.slice(0, 3), { ...packets[3], pts: 2.1 }],
      [...packets.slice(0, 3), { ...packets[3], pos: '86' }],
      [...packets.slice(0, 3), { ...packets[3], size: '17' }],
    ])
      expect(readPipPackets(bad, '1/30', 4, 104)).toBeUndefined()
    expect(readPipPackets(packets, '1/29', 4, 104)).toBeUndefined()
    expect(readPipPackets(packets, '1/30', 4, 5 * 1024 * 1024)).toBeUndefined()
  })

  it('accounts for both layers under a conservative decoded frame budget', () => {
    expect(
      pipFitsDecodedBudget([
        { width: 160, height: 96, frames: 24 },
        { width: 80, height: 48, frames: 24 },
      ]),
    ).toBe(true)
    const hd = { width: 1280, height: 720, frames: 12 }
    expect(pipFitsDecodedBudget([hd, hd])).toBe(false)
    expect(pipFitsDecodedBudget([{ width: 160, height: 96, frames: 241 }])).toBe(false)
  })
})
