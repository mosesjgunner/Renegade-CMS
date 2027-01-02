/**
 * CARP-09 — the graphic recipe render contract, as pure functions.
 *
 * A graphic derivative's **recipe** (canvas size + text, minted by
 * `createGraphicDerivative`) — not the document's layer list — is what
 * gets rendered (CARP-09 prep finding). Until now the only renderer
 * was the server Sharp composition in `render.ts`, executed inside a
 * web request. This module extracts the render geometry and the
 * overlay construction into pure, dependency-free functions so the
 * server renderer and the browser Canvas renderer
 * (`client-render.ts`) implement the *same* recipe semantics and
 * cannot drift:
 *
 * - identical cover-fit canvas dimensions,
 * - identical character-count text wrap (`wrapText`),
 * - identical lower-third band geometry and text baselines,
 * - the same font declaration: the recipe names a brand font in its
 *   layers, but the shipped overlay renders `sans-serif` bold — the
 *   reference render pinned in the CARP-09 prep fixtures is exactly
 *   what that stack produces, host font substitution included. Both
 *   renderers therefore declare the same generic stack; a bundled
 *   brand font is a recipe-version change, not a silent swap.
 */

export type GraphicRenderRecipe = {
  width: number
  height: number
  text: string
}

/** Reads the render recipe off a derivative record's `recipe` json. */
export function parseGraphicRecipe(recipe: unknown): GraphicRenderRecipe {
  const value = (recipe ?? {}) as { canvas?: { width?: unknown; height?: unknown }; text?: unknown }
  return {
    width: Number(value.canvas?.width) || 1080,
    height: Number(value.canvas?.height) || 1080,
    text: String(value.text ?? ''),
  }
}

export const escapeXml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

export const wrapText = (text: string, maxChars: number, maxLines: number): string[] => {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  let placed = 0
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (candidate.length > maxChars && line) {
      lines.push(line)
      line = word
      placed += 1
      if (lines.length === maxLines) break
    } else {
      line = candidate
      placed += 1
    }
  }
  if (line && lines.length < maxLines) {
    lines.push(line)
    placed += 1
  }
  if (!lines.length) return ['']
  // Words that did not fit are marked with an ellipsis on the last line.
  if (placed < words.length) lines[lines.length - 1] = `${lines[lines.length - 1]}…`
  return lines
}

export type GraphicRenderGeometry = {
  width: number
  height: number
  fontSize: number
  lineHeight: number
  maxChars: number
  lines: string[]
  bandHeight: number
  bandTop: number
  firstBaseline: number
}

/** The one geometry both renderers draw: band, wrap and baselines. */
export function graphicRenderGeometry(input: {
  width: number
  height: number
  text: string
}): GraphicRenderGeometry {
  const { width, height } = input
  const fontSize = Math.max(24, Math.round(width * 0.042))
  const lineHeight = Math.round(fontSize * 1.25)
  const maxChars = Math.max(12, Math.floor(width / (fontSize * 0.52)))
  const lines = wrapText(input.text, maxChars, 3)
  const bandHeight = Math.min(
    height,
    Math.round(height * 0.16) + lines.length * lineHeight + Math.round(fontSize * 0.6),
  )
  const firstBaseline = height - bandHeight + fontSize + Math.round(fontSize * 0.35)
  return {
    width,
    height,
    fontSize,
    lineHeight,
    maxChars,
    lines,
    bandHeight,
    bandTop: height - bandHeight,
    firstBaseline,
  }
}

/**
 * The font declaration both renderers use, in CSS form for Canvas
 * (`bold <size>px sans-serif`). The SVG form is the attribute pair
 * `font-family="sans-serif" font-weight="bold"` in the overlay below.
 */
export const graphicCanvasFont = (fontSize: number): string => `bold ${fontSize}px sans-serif`

/** Pure overlay builder: a lower-third band with the recipe text. */
export function graphicOverlaySvgText(input: {
  width: number
  height: number
  text: string
}): string {
  const geometry = graphicRenderGeometry(input)
  const { width, height, fontSize, lineHeight, bandHeight, firstBaseline, lines } = geometry
  const tspans = lines
    .map(
      (line, index) =>
        `<tspan x="60" ${index === 0 ? `y="${firstBaseline}"` : `dy="${lineHeight}"`}>${escapeXml(line)}</tspan>`,
    )
    .join('')
  return `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="${height - bandHeight}" width="${width}" height="${bandHeight}" fill="#000000" fill-opacity="0.55"/><text font-family="sans-serif" font-size="${fontSize}" font-weight="bold" fill="#ffffff">${tspans}</text></svg>`
}
