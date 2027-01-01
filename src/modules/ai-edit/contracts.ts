import { createHash } from 'node:crypto'

/**
 * AI-EDIT slice 1 — content edits only (pre-clear adopted 2026-12-28,
 * all seven defaults as written).
 *
 * This module is the owner-facing editing surface on top of the
 * existing AI gateway (`src/modules/ai/`). The gateway returns
 * proposals only and never writes; this module owns the draft
 * record, the hash-bound approval, the apply, and the undo.
 *
 * Slice-1 scope (default 4), enforced here, not just in copy:
 *   - update an existing draft post/page's title, summary, SEO
 *     title/description, body text, or hero image;
 *   - create a NEW post/page as a draft (never published);
 *   - swap a hero image for another asset from the owner's own
 *     media library on the same site.
 * Layout overhauls, commerce/payment settings, and member or
 * permission changes are refused by `assertAiEditScope` — the
 * model cannot propose them (the gateway validator rejects any
 * other shape) and a hand-crafted proposal cannot smuggle them
 * past apply, because apply re-validates through the same code.
 */

export const AI_EDIT_TASK = 'ai-edit.content' as const

export type AiEditKind = 'update-content' | 'create-content' | 'swap-image'
export const AI_EDIT_KINDS: readonly AiEditKind[] = [
  'update-content',
  'create-content',
  'swap-image',
] as const

export type AiEditStatus =
  | 'awaiting-email-confirmation'
  | 'draft'
  | 'applied'
  | 'declined'
  | 'undone'
  | 'no-provider'
  | 'no-budget'
  | 'rate-limited'
  | 'failed'

/** The bounded, validated shape a model (or an edit-before-apply) may propose. */
export type AiEditProposal = {
  kind: AiEditKind
  title?: string
  summary?: string
  seoTitle?: string
  seoDescription?: string
  bodyText?: string
  /** swap-image only: a media-assets id from the owner's own library. */
  mediaAssetId?: string
  /** create-content only: 'article' | 'page' (default 'article'). */
  contentType?: 'article' | 'page'
}

const TEXT_LIMITS: Record<string, number> = {
  title: 300,
  summary: 2_000,
  seoTitle: 70,
  seoDescription: 320,
  bodyText: 20_000,
  mediaAssetId: 200,
}

/** Fields an update/swap may touch on `content`. Nothing else is writable. */
export const AI_EDIT_WRITABLE_FIELDS = [
  'title',
  'summary',
  'seoTitle',
  'seoDescription',
  'body',
  'heroMedia',
] as const

const FORBIDDEN_KEYS = [
  'status',
  'layout',
  'blocks',
  'price',
  'prices',
  'payment',
  'commerce',
  'role',
  'roles',
  'permission',
  'permissions',
  'member',
  'members',
  'slug',
  'canonicalPath',
  'site',
  'publication',
]

/**
 * Scope gate (default 4). Throws on anything outside slice 1:
 * unknown kinds, forbidden keys (layout/commerce/member/permission/
 * publish state), or a proposal with nothing editable in it.
 */
export function assertAiEditScope(value: unknown): AiEditProposal {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('AI edit proposal is invalid.')
  const raw = value as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_KEYS.includes(key)) throw new Error(`AI edits cannot change "${key}" in slice 1.`)
  }
  const kind = raw.kind
  if (typeof kind !== 'string' || !AI_EDIT_KINDS.includes(kind as AiEditKind))
    throw new Error('AI edit proposal kind is not a slice-1 content edit.')
  const proposal: AiEditProposal = { kind: kind as AiEditKind }
  for (const field of ['title', 'summary', 'seoTitle', 'seoDescription', 'bodyText'] as const) {
    const v = raw[field]
    if (v === undefined) continue
    if (typeof v !== 'string' || !v.trim() || v.length > TEXT_LIMITS[field])
      throw new Error(`AI edit proposal field "${field}" is invalid.`)
    proposal[field] = v.trim()
  }
  if (raw.mediaAssetId !== undefined) {
    if (typeof raw.mediaAssetId !== 'string' || !raw.mediaAssetId || raw.mediaAssetId.length > 200)
      throw new Error('AI edit proposal media asset is invalid.')
    proposal.mediaAssetId = raw.mediaAssetId
  }
  if (raw.contentType !== undefined) {
    if (raw.contentType !== 'article' && raw.contentType !== 'page')
      throw new Error('AI edit proposal content type is invalid.')
    proposal.contentType = raw.contentType
  }
  if (proposal.kind === 'swap-image' && !proposal.mediaAssetId)
    throw new Error('An image swap must name an image from your own library.')
  if (proposal.kind === 'update-content') {
    const { kind: _kind, mediaAssetId, ...rest } = proposal
    if (mediaAssetId) proposal.kind = 'swap-image'
    else if (Object.keys(rest).length === 0) throw new Error('AI edit proposal changes nothing.')
  }
  if (
    proposal.kind === 'create-content' &&
    (!proposal.title || (!proposal.bodyText && !proposal.summary))
  )
    throw new Error('A new draft needs a title and some words.')
  return proposal
}

/**
 * Hash binding (default 2, SOI-06 discipline): approval carries the
 * SHA-256 of the exact canonical draft shown to the owner — kind,
 * proposed fields, target identity and the target version it was
 * drafted against. Any change to any of those changes the hash, so
 * an approval can never apply a draft different from the one seen.
 */
export function aiEditDraftHash(input: {
  siteId: string
  kind: AiEditKind
  targetCollection: string
  targetId: string | null
  targetUpdatedAt: string | null
  proposal: AiEditProposal
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        input.siteId,
        input.kind,
        input.targetCollection,
        input.targetId,
        input.targetUpdatedAt,
        canonicalProposal(input.proposal),
      ]),
    )
    .digest('hex')
}

function canonicalProposal(p: AiEditProposal): Record<string, unknown> {
  const out: Record<string, unknown> = { kind: p.kind }
  for (const key of Object.keys(p).sort()) {
    if (key === 'kind') continue
    const v = (p as Record<string, unknown>)[key]
    if (v !== undefined) out[key] = v
  }
  return out
}

export function aiEditHashMatches(expected: string, supplied: unknown): boolean {
  return (
    typeof supplied === 'string' && supplied.length === expected.length && supplied === expected
  )
}

/** Confirmation tokens for email-in (default 3): only the hash is stored. */
export function hashAiEditToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export const AI_EDIT_CONFIRMATION_TTL_MS = 60 * 60 * 1000

/**
 * Email-in gate (default 3): an emailed request counts only from an
 * allowlisted owner address. The allowlist is the site's own owner /
 * administrator accounts — no separate list to drift. Matching is
 * exact after trim/lowercase; anything else is refused before any
 * record that could draft is created.
 */
export function emailIsAllowlisted(fromEmail: string, ownerEmails: readonly string[]): boolean {
  const from = fromEmail.trim().toLowerCase()
  if (!from || !from.includes('@')) return false
  return ownerEmails.some((e) => e.trim().toLowerCase() === from)
}

/** Minimal Lexical document from plain text (one paragraph per block). */
export function plainTextToLexical(text: string): Record<string, unknown> {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
  const blocks = paragraphs.length ? paragraphs : [text.trim()]
  return {
    root: {
      type: 'root',
      format: '',
      indent: 0,
      version: 1,
      direction: 'ltr',
      children: blocks.map((block) => ({
        type: 'paragraph',
        format: '',
        indent: 0,
        version: 1,
        direction: 'ltr',
        children: [{ type: 'text', text: block, format: 0, detail: 0, mode: 'normal', style: '' }],
      })),
    },
  }
}

/**
 * The `content` update an approved proposal applies. Pure, so the
 * exact write is unit-testable and the undo snapshot is its inverse.
 * Status is never in the update: an AI edit never publishes.
 */
export function aiEditUpdateFor(
  proposal: AiEditProposal,
  before: Record<string, unknown>,
): Record<string, unknown> {
  const update: Record<string, unknown> = {}
  if (proposal.title !== undefined) update.title = proposal.title
  if (proposal.summary !== undefined) update.summary = proposal.summary
  if (proposal.seoTitle !== undefined) update.seoTitle = proposal.seoTitle
  if (proposal.seoDescription !== undefined) update.seoDescription = proposal.seoDescription
  if (proposal.bodyText !== undefined) update.body = plainTextToLexical(proposal.bodyText)
  if (proposal.kind === 'swap-image' && proposal.mediaAssetId)
    update.heroMedia = proposal.mediaAssetId
  // Defensive: only writable slice-1 fields may ever leave this function.
  for (const key of Object.keys(update)) {
    if (!(AI_EDIT_WRITABLE_FIELDS as readonly string[]).includes(key))
      throw new Error(`AI edit tried to write out-of-scope field "${key}".`)
  }
  void before
  return update
}

/** The before-snapshot fields captured at draft time, restored by undo. */
export function aiEditBeforeSnapshot(doc: Record<string, unknown>): Record<string, unknown> {
  return {
    title: doc.title ?? null,
    summary: doc.summary ?? null,
    seoTitle: doc.seoTitle ?? null,
    seoDescription: doc.seoDescription ?? null,
    body: doc.body ?? null,
    heroMedia: doc.heroMedia ?? null,
  }
}

export function aiEditUndoUpdate(before: Record<string, unknown>): Record<string, unknown> {
  const update: Record<string, unknown> = {}
  for (const field of AI_EDIT_WRITABLE_FIELDS) {
    if (field in before) update[field] = before[field]
  }
  return update
}

/** Plain-words history line (default 6): what happened, in owner language. */
export function aiEditHistoryLine(input: {
  status: AiEditStatus
  kind: AiEditKind
  prompt: string
}): string {
  const what =
    input.kind === 'create-content'
      ? 'a new draft'
      : input.kind === 'swap-image'
        ? 'an image swap'
        : 'a content edit'
  switch (input.status) {
    case 'awaiting-email-confirmation':
      return `Emailed request for ${what} — waiting for the confirmation link to be clicked. Nothing has been drafted yet.`
    case 'draft':
      return `Draft ready: ${what} from “${truncate(input.prompt)}”. Waiting for your approval — nothing on your site has changed.`
    case 'applied':
      return `You approved ${what} from “${truncate(input.prompt)}”. It is live on the draft/page you chose, and you can undo it.`
    case 'undone':
      return `You undid ${what} from “${truncate(input.prompt)}”. Your site is back to how it was before.`
    case 'declined':
      return `You said no to ${what} from “${truncate(input.prompt)}”. Nothing changed.`
    case 'no-provider':
      return `No AI provider is connected yet, so ${what} could not be drafted. Connect your own provider key in AI Studio first.`
    case 'no-budget':
      return `Your AI spending cap is reached, so ${what} was not drafted. Your site is unaffected.`
    case 'rate-limited':
      return `Your provider is rate-limiting requests, so ${what} was not drafted. Try again in a minute.`
    default:
      return `Drafting ${what} from “${truncate(input.prompt)}” did not work. Nothing on your site changed.`
  }
}

const truncate = (s: string) => (s.length > 80 ? `${s.slice(0, 77)}…` : s)
