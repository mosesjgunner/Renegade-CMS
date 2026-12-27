import { validatePublicPath } from '../public/semantic-url'
import { themeStyleSuggestions, type ThemeStyleSuggestionId } from './theme-style-suggestions'

/** Provider output is untrusted data. This contract describes original site
 * proposals, not arbitrary markup, CSS, executable code, links, IDs or assets.
 * Canonical layout mutation is a separate permission/revision-checked step. */
export type AiDesignSectionKind = 'hero' | 'story' | 'features' | 'call-to-action'
export type AiDesignSection = {
  kind: AiDesignSectionKind
  heading: string
  body: string
  assetSearch?: string
}
export type AiDesignPage = { path: string; title: string; sections: AiDesignSection[] }
export type AiDesignPlan = {
  version: 1
  pages: AiDesignPage[]
  styleSuggestion?: ThemeStyleSuggestionId
}

const kinds = new Set<AiDesignSectionKind>(['hero', 'story', 'features', 'call-to-action'])
const reserved = new Set([
  'admin',
  'api',
  'builder',
  'setup',
  'connections',
  'health',
  'media',
  '_next',
  'login',
  'account',
])
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a design object.')
  return value as Record<string, unknown>
}
const onlyKeys = (value: Record<string, unknown>, allowed: readonly string[]) => {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new Error('Unexpected field in the design proposal.')
}
const plain = (value: unknown, max: number, label: string): string => {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[<>]/.test(value) ||
    [...value].some((character) => character.charCodeAt(0) < 32 && character !== '\n')
  ) {
    throw new Error(`Invalid ${label}. Use bounded plain text only.`)
  }
  return value.trim()
}
function pagePath(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > 100 ||
    !/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/.test(value)
  )
    throw new Error('Use a single, lowercase page slug or the home path.')
  if (reserved.has(value.slice(1))) throw new Error('Reserved page path.')
  return validatePublicPath(value)
}

export function validateAiDesignSection(input: unknown): AiDesignSection {
  const value = object(input)
  onlyKeys(value, ['kind', 'heading', 'body', 'assetSearch'])
  if (typeof value.kind !== 'string' || !kinds.has(value.kind as AiDesignSectionKind))
    throw new Error('Unsupported design section.')
  return {
    kind: value.kind as AiDesignSectionKind,
    heading: plain(value.heading, 160, 'heading'),
    body: plain(value.body, 1200, 'body'),
    ...(value.assetSearch !== undefined
      ? { assetSearch: plain(value.assetSearch, 100, 'asset search suggestion') }
      : {}),
  }
}

export function validateAiDesignPlan(input: unknown): AiDesignPlan {
  const value = object(input)
  onlyKeys(value, ['version', 'pages', 'styleSuggestion'])
  if (
    value.styleSuggestion !== undefined &&
    !themeStyleSuggestions.some(({ id }) => id === value.styleSuggestion)
  )
    throw new Error('Choose a registered original theme style.')
  if (
    value.version !== 1 ||
    !Array.isArray(value.pages) ||
    value.pages.length < 1 ||
    value.pages.length > 8
  )
    throw new Error('Expected one to eight original pages.')
  const paths = new Set<string>()
  let sectionCount = 0
  const pages = value.pages.map((raw): AiDesignPage => {
    const page = object(raw)
    onlyKeys(page, ['path', 'title', 'sections'])
    const path = pagePath(page.path)
    if (paths.has(path)) throw new Error('Duplicate page path.')
    paths.add(path)
    if (!Array.isArray(page.sections) || page.sections.length < 1 || page.sections.length > 10)
      throw new Error('Use one to ten sections per page.')
    sectionCount += page.sections.length
    if (sectionCount > 40) throw new Error('Too many proposed sections.')
    const sections = page.sections.map(validateAiDesignSection)
    if (sections[0].kind !== 'hero' || sections.slice(1).some((section) => section.kind === 'hero'))
      throw new Error('Each page needs one leading hero.')
    return { path, title: plain(page.title, 100, 'page title'), sections }
  })
  if (!paths.has('/')) throw new Error('The original site proposal must include a home page.')
  return {
    version: 1,
    pages,
    ...(value.styleSuggestion
      ? { styleSuggestion: value.styleSuggestion as ThemeStyleSuggestionId }
      : {}),
  }
}
