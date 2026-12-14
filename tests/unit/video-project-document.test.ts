import { describe, expect, it } from 'vitest'
import { readVideoProjectDocument } from '../../src/modules/creator-studio/video-project/project-document'

const date = '2026-12-12T22:00:00Z'
const fixture = () => ({
  schema: 'renegade.videoProject',
  schemaVersion: 2,
  id: 'd4449b8e-b276-43ee-a221-2f12379319af',
  title: 'Video Studio test project',
  createdAt: date,
  updatedAt: date,
  revision: 1,
  activeSequenceId: 'main',
  media: [],
  sequences: [
    {
      id: 'main',
      name: 'Main',
      rate: { num: 30000, den: 1001 },
      width: 1280,
      height: 720,
      tracks: [{ id: 'picture', kind: 'video', clips: [] }],
    },
  ],
  renderPresets: [
    {
      id: 'landscape',
      name: 'Landscape',
      container: 'mp4',
      width: 1280,
      height: 720,
      rate: { num: 30000, den: 1001 },
    },
  ],
  history: {
    cursor: 0,
    versions: [{ revision: 1, hash: 'fixture', createdAt: date, snapshot: {} }],
  },
  metadata: { 'vendor.ext': { keep: [1, 'value'] } },
})

describe('canonical Video Studio v2 project reader', () => {
  it('reads a valid v2 project without rewriting fields or extension data', () => {
    const project = fixture()
    const value = readVideoProjectDocument(JSON.parse(JSON.stringify(project)))
    expect(value).toEqual({ ok: true, document: project })
  })

  it('rejects the wrong format or malformed nested values', () => {
    expect(readVideoProjectDocument({ schemaVersion: 1, recipe: {} }).ok).toBe(false)
    const project = fixture()
    project.sequences[0]!.rate.num = 29.97
    expect(readVideoProjectDocument(project).ok).toBe(false)
    expect(readVideoProjectDocument({ ...fixture(), createdAt: 'yesterday' }).ok).toBe(false)
    expect(readVideoProjectDocument({ ...fixture(), id: 'not-a-uuid' }).ok).toBe(false)
  })

  it('rejects a raw source path instead of accepting it as a media reference', () => {
    expect(
      readVideoProjectDocument({
        ...fixture(),
        media: [
          {
            mediaId: 'media',
            assetId: 'd4449b8e-b276-43ee-a221-2f12379319af',
            kind: 'video',
            path: '/somewhere/file.mp4',
          },
        ],
      }).ok,
    ).toBe(false)
  })

  it('checks sequence references and the history cursor after shape validation', () => {
    const project = fixture()
    project.activeSequenceId = 'missing'
    project.history.cursor = 1
    expect(readVideoProjectDocument(project)).toEqual({
      ok: false,
      issues: [
        { code: 'active-sequence', path: 'activeSequenceId' },
        { code: 'history-cursor', path: 'history.cursor' },
      ],
    })
  })
})
