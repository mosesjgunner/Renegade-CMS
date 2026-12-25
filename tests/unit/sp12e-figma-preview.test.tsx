import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect } from 'vitest'
import { previewFigmaFile } from '@/modules/portability/designer-handoff'
import { validateLayout, renderLayout } from '@/modules/public/page-builder'
import { puckVisualEditor } from '@/modules/presentation/puck-adapter'
import type { PresentationDocument } from '@/modules/presentation/contracts'
import { validateTokens } from '@/modules/presentation/tokens'

const json = readFileSync('tests/fixtures/designer-handoff/figma-synthetic.json', 'utf8')
const target = {
  frameId: '1:0',
  siteId: 'site-a',
  path: '/designer-preview',
  themeId: 'neutral-starter',
}
const preview = (source = json) => previewFigmaFile(source, target)
const sourceObject = () => JSON.parse(json)
const frame = (source: ReturnType<typeof sourceObject>) => source.document.children[0].children[0]

describe('SP-12E bounded Figma local preview', () => {
  it('maps supported content into validated native IR with stable IDs and full source coverage', () => {
    const result = preview()
    expect(preview()).toEqual(result)
    expect(result.source).toMatchObject({
      kind: 'figma-file-json',
      revision: 'fixture-revision-1',
      frameId: '1:0',
    })
    expect(result.source.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(result.coverage).toEqual({
      total: 14,
      mapped: 0,
      approximated: 8,
      unsupported: 5,
      excluded: 1,
    })
    expect(result.report.find((row) => row.sourceId === '1:4')?.reason).toContain('rights review')
    expect(result.report.find((row) => row.sourceId === '1:5')?.reason).toContain('Link')
    expect(result.report.find((row) => row.sourceId === '1:7')?.reason).toContain('flattened')
    expect(result.report.find((row) => row.sourceId === '1:10')?.outcome).toBe('unsupported')
    expect(result.report.some((row) => row.sourceId === '2:1')).toBe(false)
    expect(result.layout.status).toBe('draft')
    expect(result.layout.siteId).toBe('site-a')
    expect(result.layout.blocks.map((block) => block.component)).toEqual([
      'publisher.stack',
      'publisher.flex',
    ])
    expect(validateLayout(result.layout).errors).toEqual([])
    expect(validateTokens(result.proposedTokens)).toEqual(result.proposedTokens)
    expect(result.proposedTokens['typography.display']).toBe('var(--font-serif), Georgia, serif')
    expect(result.proposedTokens['typography.body']).toBe('var(--font-sans), system-ui, sans-serif')
    expect(result.proposedTokens['color.canvas']).toBe('#ffffff')
    expect(JSON.stringify(result)).not.toContain('javascript:alert')
    expect(JSON.stringify(result)).not.toContain('fixture-image-reference')
    expect(JSON.stringify(result)).not.toContain('Private design note')
  })

  it('round-trips the native layout through Puck and renders escaped text without source actions', () => {
    const result = preview()
    const document: PresentationDocument = {
      version: 1,
      siteId: target.siteId,
      theme: { id: target.themeId, version: '1.0.0' },
      template: { id: 'layout', version: '1.0.0' },
      surface: 'layout',
      slots: { main: result.layout.blocks },
    }
    expect(puckVisualEditor.fromEditor(document, puckVisualEditor.toEditor(document))).toEqual(
      document,
    )
    const html = renderToStaticMarkup(renderLayout(result.layout))
    expect(html).toContain('Make your site yours')
    expect(html).toContain('Build once and publish your own content.')
    expect(html).not.toContain('alert(1)')
    expect(result.report.find((row) => row.sourceId === '1:12')?.reason).toContain('safety gate')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('Private design note')
  })

  it('withholds unsafe contrast and unsupported family proposals rather than changing theme defaults', () => {
    const source = sourceObject()
    frame(source).fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }]
    frame(source).children[0].children[0].style.fontFamily = 'Unknown commercial family'
    const result = preview(JSON.stringify(source))
    expect(result.proposedTokens['color.canvas']).toBeUndefined()
    expect(result.proposedTokens['typography.display']).toBeUndefined()
    expect(result.tokenNotes.join(' ')).toContain('contrast')
    expect(result.tokenNotes.join(' ')).toContain('verified local catalog')
  })

  it('rejects huge input, excessive depth, duplicate IDs, malformed children, unknown frame and hostile paths', () => {
    expect(() => preview(' '.repeat(1_048_577))).toThrow('1 MiB')
    const duplicated = sourceObject()
    frame(duplicated).children[0].children[1].id = '1:2'
    expect(() => preview(JSON.stringify(duplicated))).toThrow('Duplicate')
    const deep = sourceObject()
    let child = frame(deep)
    for (let i = 0; i < 13; i++) {
      const next = { id: `deep:${i}`, type: 'FRAME', children: [] }
      child.children.push(next)
      child = next
    }
    expect(() => preview(JSON.stringify(deep))).toThrow('depth limit')
    const many = sourceObject()
    frame(many).children = Array.from({ length: 301 }, (_, i) => ({
      id: `many:${i}`,
      type: 'TEXT',
      characters: 'x',
    }))
    expect(() => preview(JSON.stringify(many))).toThrow('node')
    const malformed = sourceObject()
    frame(malformed).children = '<script>'
    expect(() => preview(JSON.stringify(malformed))).toThrow('children')
    expect(() => previewFigmaFile(json, { ...target, frameId: 'missing' })).toThrow('not found')
    expect(() => previewFigmaFile(json, { ...target, path: '//evil.test' })).toThrow(
      'local destination',
    )
    const hidden = sourceObject()
    frame(hidden).visible = false
    expect(() => preview(JSON.stringify(hidden))).toThrow('visible FRAME')
    const cyclic: { document?: unknown } = {}
    cyclic.document = cyclic
    expect(() => previewFigmaFile(cyclic as unknown as string, target)).toThrow('input limit')
  })
})
