import type { ReactNode } from 'react'
import type { LegacyThemeManifest, ThemeSlot } from '../public/contracts'
import type { ComponentDefinition, LayoutBlock } from '../public/page-builder'

/**
 * Registered responsive policy ids (S2-09). `core-responsive-v1` is the
 * policy implemented by responsive.tsx: mobile < 768, tablet 768–1279,
 * desktop ≥ 1280, expressed publicly as the rg-hide-* classes. Theme
 * packages may only declare a registered policy id — never raw CSS or
 * breakpoints of their own.
 *
 * `core-responsive-v2` (SITE-02 PX-01 contract revision R1) keeps v1's
 * breakpoints and visibility semantics exactly, and additionally makes
 * the revision-R1 per-breakpoint / per-state style overrides
 * (`LayoutBlock.style`) applicable under it. v1 remains registered and
 * valid for existing packages forever; under v1 an override map is
 * preserved losslessly but never applied. v2 is opt-in per package.
 */
export const RESPONSIVE_POLICIES = ['core-responsive-v1', 'core-responsive-v2'] as const
export type ResponsivePolicyId = (typeof RESPONSIVE_POLICIES)[number]
import type { ResponsiveMediaInput } from '../media/responsive'
import type { FormField } from '../audience/contracts'

/**
 * Server-hydrated composition props (S2-06). Renderers stay synchronous and
 * pure: the public render pipeline resolves canonical records (albums,
 * published form schemas, approved video embeds) into these bounded
 * projections before rendering. A block whose dependency cannot be resolved
 * receives an `*Unavailable` reason instead — never invented content.
 */
export type HydratedGalleryItem = {
  media: ResponsiveMediaInput
  accessQuery?: string
  caption?: string
  credits?: string
}

export type HydratedFormDefinition = {
  id: string
  title: string
  fields: readonly FormField[]
  consentText?: string
  endpoint: string
}

export type HydratedEmbed = {
  url: string
  title: string
  /** Approved provider id from the media record (PX-05: the embed
   * consent facade names who hosts the video before anything loads). */
  provider?: string
}

/**
 * Resolved native-or-embed video for `publisher.video` (SITE-02 PX-04).
 * The projection carries only URLs the media publishing policy already
 * serves publicly: native playback URLs are derived from the video
 * asset's own outputs (baseline MP4 required, HLS and poster when the
 * pipeline produced them, caption tracks from the video's caption
 * records); embed URLs pass `assertSafeEmbedUrl`. No raw record fields
 * cross into layout props.
 */
export type HydratedVideo = {
  kind: 'native' | 'embed'
  title: string
  /** Approved provider id for the embed kind (PX-05 consent facade). */
  provider?: string
  src?: string
  hlsSrc?: string
  poster?: string
  captions?: Array<{
    src: string
    language: string
    label: string
    default?: boolean
    kind?: 'captions' | 'subtitles'
  }>
  embedUrl?: string
}

/**
 * Resolved podcast episode for `publisher.audio` (SITE-02 PX-04).
 * Members-gated episodes project as `locked: true` with NO audio URL —
 * the enclosure never reaches an anonymous page (the POD-14 rule the
 * episode page itself follows). Chapters are bounded at 100 entries;
 * transcripts are deliberately not projected — the episode page is the
 * transcript surface.
 */
export type HydratedAudio = {
  title: string
  locked: boolean
  src?: string
  mimeType?: string
  chapters?: Array<{ title: string; startTime: number }>
}

/**
 * Resolved podcast playlist for `publisher.playlist` (SITE-02 PX-05):
 * a show's recent episodes, each projected under the episode page's
 * own rules by the same code path as `HydratedAudio` — members-gated
 * episodes appear as `locked: true` with NO audio URL, so a playlist
 * can list what it cannot play without leaking the enclosure. The
 * episode count is bounded by the resolver (at most 12).
 */
export type HydratedPlaylist = {
  title: string
  episodes: HydratedAudio[]
}

/**
 * Resolved linked pattern (S2-07). Link policy: a linked instance follows
 * the pattern's latest PUBLISHED revision — draft edits stay private
 * until the pattern itself is published. `version` is the published
 * revision that actually resolved, so output can show operators exactly
 * which revision rendered. Snapshot-mode instances are detached copies
 * and never carry a resolution.
 */
export type HydratedPattern = {
  name: string
  version: number
  blocks: LayoutBlock[]
}

export type { ThemeSlot } from '../public/contracts'

/**
 * Presentation contract version. 1.1.0 is SITE-02 PX-01 contract
 * revision R1 (2026-12-11): an additive, backward-compatible revision —
 * optional component declarations (`requiresModules`, `variants`),
 * the optional block vocabulary (`style`, `binding`, `interactions`),
 * and responsive policy `core-responsive-v2`. The layout/document IR
 * versions stay at 1: every pre-revision document validates unchanged
 * and no migration is required. Manifests and packages declare
 * `^1.0.0`, which 1.1.0 satisfies.
 */
export const RENEGADE_PRESENTATION_VERSION = '1.1.0'
export type Surface = 'page' | 'article' | 'home' | 'archive' | 'search' | '404' | 'layout'
export type Template = {
  id: string
  version: string
  contentTypes: Surface[]
  slots: Partial<Record<ThemeSlot, { required: boolean; allowedComponents: string[] }>>
  render: (slots: Partial<Record<ThemeSlot, ReactNode>>) => ReactNode
}
export type ThemeManifest = Omit<LegacyThemeManifest, 'componentRegistry'> & {
  version: string
  renegade: string
  description: string
  capabilities: string[]
  tokenSchema: Record<string, 'color' | 'font' | 'length' | 'boolean'>
  componentRegistry: Readonly<Record<string, ComponentDefinition>>
  templateRegistry: Readonly<Record<string, Template>>
  fallbacks: Record<Surface, string>
  globalRegions: { header: string; footer: string }
  assets: Array<{ path: string; integrity: string }>
  migrations: Array<{
    from: string
    to: string
    migrate: (document: PresentationDocument) => PresentationDocument
  }>
  integrity: { source: 'bundled'; release: string }
}
export type ThemeReference = { id: string; version: string }
export type ThemeSelection = {
  version: 1
  siteId: string
  revision: number
  active: ThemeReference
  draft?: ThemeReference
  permittedOverrides: ThemeReference[]
  permittedTemplateOverrides?: Partial<Record<Surface, string[]>>
}
/** Only presentation state; content is resolved independently by canonical id/revision. */
export type PresentationDocument = {
  version: 1
  siteId: string
  contentId?: string
  theme: ThemeReference
  template: { id: string; version: string }
  surface: Surface
  slots: Partial<Record<ThemeSlot, LayoutBlock[]>>
}
export interface VisualEditor<EditorData> {
  id: string
  version: string
  toEditor(document: PresentationDocument): EditorData
  fromEditor(original: PresentationDocument, data: EditorData): PresentationDocument
}
/** Storage must compare revision and replace the complete selection in one transaction. */
export interface ThemeSelectionStore {
  compareAndSwap(siteId: string, expectedRevision: number, next: ThemeSelection): Promise<boolean>
}
