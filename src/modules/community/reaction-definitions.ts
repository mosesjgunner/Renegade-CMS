/**
 * RC4-05: the canonical reaction vocabulary — pure definitions,
 * safe to import from client components. The server-side readers
 * and writers live in reactions.ts / service.ts.
 *
 * One vocabulary everywhere: the named code is canonical, the
 * emoji is its rendering. Sites choose their set from these codes
 * via sites.commentReactionCodes.
 */

export interface ReactionDefinition {
  code: string
  emoji: string
  label: string
}

export const REACTION_DEFINITIONS: readonly ReactionDefinition[] = [
  { code: 'thumbs_up', emoji: '👍', label: 'Thumbs up' },
  { code: 'heart', emoji: '❤️', label: 'Heart' },
  { code: 'insightful', emoji: '💡', label: 'Insightful' },
  { code: 'applause', emoji: '👏', label: 'Applause' },
  { code: 'fire', emoji: '🔥', label: 'Fire' },
  { code: 'laugh', emoji: '😂', label: 'Laugh' },
  { code: 'celebrate', emoji: '🎉', label: 'Celebrate' },
  { code: 'wow', emoji: '😮', label: 'Wow' },
]

const BY_CODE = new Map(REACTION_DEFINITIONS.map((d) => [d.code, d]))
/** Variation selectors (U+FE0F) are presentation detail, not identity. */
const normalizeEmoji = (value: string) => value.replace(/️/g, '')
const BY_EMOJI = new Map(REACTION_DEFINITIONS.map((d) => [normalizeEmoji(d.emoji), d]))

export const DEFAULT_REACTION_CODES: readonly string[] = [
  'thumbs_up',
  'heart',
  'insightful',
  'applause',
]

/** Accepts a canonical code or a legacy emoji character; returns the code. */
export function canonicalReactionCode(value: string): string | null {
  const trimmed = value.trim()
  if (BY_CODE.has(trimmed)) return trimmed
  const byEmoji = BY_EMOJI.get(normalizeEmoji(trimmed))
  if (byEmoji) return byEmoji.code
  // Legacy alias seen in the wild (folded path used 'like').
  if (trimmed === 'like') return 'thumbs_up'
  return null
}

export function reactionEmoji(code: string): string {
  return BY_CODE.get(code)?.emoji ?? code
}

export function reactionDefinition(code: string): ReactionDefinition {
  return BY_CODE.get(code) ?? { code, emoji: code, label: code }
}

export function isReactionCode(value: string): boolean {
  return BY_CODE.has(value)
}
