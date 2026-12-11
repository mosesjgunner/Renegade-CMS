import { describe, expect, it } from 'vitest'

import {
  containerTmpCommand,
  parseContainerTmpOutput,
  pipelineTmpPrefixFor,
} from '../../src/modules/operations/container-tmp'
import { PIPELINE_TMP_PREFIXES } from '../../src/modules/operations/tmp-accounting'

describe('PERF-14 per-container tmp accounting', () => {
  it('matches the longest pipeline prefix (video-probe is not video)', () => {
    expect(pipelineTmpPrefixFor('renegade-video-probe-ab12')).toBe('renegade-video-probe-')
    expect(pipelineTmpPrefixFor('renegade-video-ab12')).toBe('renegade-video-')
    expect(pipelineTmpPrefixFor('unrelated-dir')).toBeNull()
  })

  it('builds an enumeration command covering every pipeline prefix', () => {
    const command = containerTmpCommand()
    for (const prefix of PIPELINE_TMP_PREFIXES) {
      expect(command).toContain(`/tmp/${prefix}*`)
    }
    expect(command).toContain('du -sk')
    expect(command).toContain('[ -e "$d" ]')
  })

  it('parses du output into per-prefix accounts with KiB-to-byte conversion', () => {
    const account = parseContainerTmpOutput(
      'worker',
      [
        '128\t/tmp/renegade-video-aaa',
        '4\t/tmp/renegade-video-probe-bbb',
        '8 /tmp/room-check-ccc',
      ].join('\n'),
    )
    expect(account.service).toBe('worker')
    expect(account.approximate).toBe(true)
    expect(account.totalEntries).toBe(3)
    expect(account.totalBytes).toBe((128 + 4 + 8) * 1024)
    expect(account.byPrefix).toEqual([
      { prefix: 'renegade-video-', entries: 1, bytes: 128 * 1024 },
      { prefix: 'renegade-video-probe-', entries: 1, bytes: 4 * 1024 },
      { prefix: 'room-check-', entries: 1, bytes: 8 * 1024 },
    ])
    expect(account.unparsed).toBe(0)
  })

  it('counts malformed and non-pipeline lines as unparsed instead of throwing', () => {
    const account = parseContainerTmpOutput(
      'web',
      ['garbage line', '12\t/tmp/someone-elses-dir', '', '16\t/tmp/renegade-peaks-x'].join('\n'),
    )
    expect(account.totalEntries).toBe(1)
    expect(account.unparsed).toBe(2)
    expect(account.byPrefix).toEqual([{ prefix: 'renegade-peaks-', entries: 1, bytes: 16 * 1024 }])
  })

  it('returns an empty account for empty output', () => {
    const account = parseContainerTmpOutput('web', '')
    expect(account.totalEntries).toBe(0)
    expect(account.totalBytes).toBe(0)
    expect(account.byPrefix).toEqual([])
  })
})
