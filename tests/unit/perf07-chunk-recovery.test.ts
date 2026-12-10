import { describe, expect, it } from 'vitest'

import { isChunkLoadError } from '../../src/app/(frontend)/error'

/**
 * V1-PERF-07: chunk-load failure detection for the frontend error
 * boundary. A stale page requesting chunks a newer build no longer
 * ships must be recognised so the boundary can recover with one full
 * reload instead of re-rendering against the stale document.
 */
describe('isChunkLoadError (V1-PERF-07)', () => {
  it('recognises webpack/turbopack chunk load failures', () => {
    const webpack = new Error('Loading chunk 123 failed.\n(error: https://x/static/chunks/1.js)')
    webpack.name = 'ChunkLoadError'
    expect(isChunkLoadError(webpack)).toBe(true)
    expect(
      isChunkLoadError(new Error('Failed to fetch dynamically loaded module: /_next/static/a.js')),
    ).toBe(true)
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true)
  })

  it('does not misclassify ordinary render errors', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false)
    expect(isChunkLoadError(new Error('Network request failed'))).toBe(false)
    expect(isChunkLoadError(new TypeError('Failed to fetch'))).toBe(false)
  })
})
