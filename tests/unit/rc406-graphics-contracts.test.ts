import { describe, expect, it } from 'vitest'

import {
  assertGraphicDocument,
  GRAPHIC_LIMITS,
  type GraphicDocument,
  type GraphicLayer,
} from '../../src/modules/media/contracts'
import { isRegisteredCollection } from '../../src/modules/public/registered-collections'

const validLayer = (overrides: Partial<GraphicLayer> = {}): GraphicLayer => ({
  id: 'template',
  name: 'og',
  opacity: 1,
  recipe: {
    version: 1,
    edits: [{ type: 'text', value: 'Headline', x: 60, y: 60, font: 'Brand Sans', color: '#fff' }],
  },
  ...overrides,
})

const validDocument = (layers: GraphicLayer[]): GraphicDocument => ({
  id: 'graphic-1',
  sourceMediaAssetId: 'asset-1',
  sourceRevision: 'sha256:abc',
  layers,
})

describe('RC4-06 hardened assertGraphicDocument', () => {
  it('passes a valid document, including every known edit type', () => {
    expect(() =>
      assertGraphicDocument(
        validDocument([
          validLayer({
            recipe: {
              version: 1,
              edits: [
                { type: 'crop', x: 0, y: 0, width: 10, height: 10, rotation: 90 },
                { type: 'text', value: 'Hi', x: 1, y: 2, font: 'Brand Sans', color: '#000' },
                { type: 'shape', shape: 'circle', x: 0, y: 0, width: 5, height: 5, color: '#fff' },
                { type: 'brand-overlay', brandKitId: 'brand', assetId: 'logo', opacity: 0.5 },
                { type: 'adjust', exposure: 10, contrast: -5, blur: 2, filter: 'warm' },
                { type: 'redaction', x: 0, y: 0, width: 3, height: 3 },
              ],
            },
          }),
        ]),
      ),
    ).not.toThrow()
  })

  it('passes the exact layer createGraphicDerivative mints', () => {
    expect(() => assertGraphicDocument(validDocument([validLayer()]))).not.toThrow()
  })

  it('denies an unknown edit type', () => {
    const layer = validLayer({
      recipe: {
        version: 1,
        edits: [{ type: 'warp' } as never],
      },
    })
    expect(() => assertGraphicDocument(validDocument([layer]))).toThrow(/unknown edit type/)
  })

  it('denies an oversized layer count', () => {
    const layers = Array.from({ length: GRAPHIC_LIMITS.maxLayers + 1 }, (_, index) =>
      validLayer({ id: `layer-${index}` }),
    )
    expect(() => assertGraphicDocument(validDocument(layers))).toThrow(/at most 50 layers/)
  })

  it('denies a NaN coordinate (which slipped past the old range check)', () => {
    const layer = validLayer({
      recipe: {
        version: 1,
        edits: [{ type: 'text', value: 'Hi', x: Number.NaN, y: 0, font: 'F', color: '#000' }],
      },
    })
    expect(() => assertGraphicDocument(validDocument([layer]))).toThrow(/finite number/)
  })

  it('denies overlong text, an oversized edits array, and a wrong recipe version', () => {
    const longText = validLayer({
      recipe: {
        version: 1,
        edits: [
          {
            type: 'text',
            value: 'x'.repeat(GRAPHIC_LIMITS.maxTextLength + 1),
            x: 0,
            y: 0,
            font: 'F',
            color: '#000',
          },
        ],
      },
    })
    expect(() => assertGraphicDocument(validDocument([longText]))).toThrow(/text value/)

    const manyEdits = validLayer({
      recipe: {
        version: 1,
        edits: Array.from({ length: GRAPHIC_LIMITS.maxEditsPerRecipe + 1 }, () => ({
          type: 'redaction' as const,
          x: 0,
          y: 0,
          width: 1,
          height: 1,
        })),
      },
    })
    expect(() => assertGraphicDocument(validDocument([manyEdits]))).toThrow(/at most 50 edits/)

    const wrongVersion = validLayer({ recipe: { version: 2 as never, edits: [] } })
    expect(() => assertGraphicDocument(validDocument([wrongVersion]))).toThrow(/version must be 1/)
  })

  it('denies out-of-range opacity, unbounded dimensions, and missing source binding', () => {
    expect(() => assertGraphicDocument(validDocument([validLayer({ opacity: 1.5 })]))).toThrow(
      /opacity/,
    )
    expect(() =>
      assertGraphicDocument(validDocument([validLayer({ opacity: Number.NaN })])),
    ).toThrow(/opacity/)
    const badCrop = validLayer({
      recipe: {
        version: 1,
        edits: [{ type: 'crop', x: 0, y: 0, width: 0, height: 10 }],
      },
    })
    expect(() => assertGraphicDocument(validDocument([badCrop]))).toThrow(/width/)
    expect(() =>
      assertGraphicDocument({ ...validDocument([validLayer()]), sourceRevision: '' }),
    ).toThrow(/sourceRevision/)
    expect(() => assertGraphicDocument(validDocument([]))).toThrow(/at least one layer/)
  })
})

describe('RC4-06 graphics module gate (unit level)', () => {
  it('reports graphic collections unregistered when the payload has none (module off → routes 404)', () => {
    const payload = { collections: {} } as never
    expect(isRegisteredCollection(payload, 'graphic-documents')).toBe(false)
    expect(isRegisteredCollection(payload, 'media-derivatives')).toBe(false)
    const enabled = { collections: { 'graphic-documents': {}, 'media-derivatives': {} } } as never
    expect(isRegisteredCollection(enabled, 'graphic-documents')).toBe(true)
  })
})
