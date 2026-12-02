/**
 * Grammar deep layer (owner call #2, Dec 2, 2026) — the adopted
 * grammar stack behind the grammar surface in ./grammar:
 *
 *   Harper (bundled, in-process)          — the always-available floor
 *   LanguageTool sidecar + custom rules   — the deep layer (this file)
 *
 * Matthew's decision: LanguageTool (self-hosted) plus Renegade's own
 * targeted rules layer — subject-verb agreement first — with Harper
 * staying the free bundled floor. The BYO-model deep proofread is a
 * later opt-in leg and is deliberately NOT part of this layer.
 *
 * How it composes (measured, not asserted — see
 * docs/editorial/GRAMMAR_ENGINE.md for the full record):
 * - runGrammarCheck asks this layer first. LanguageTool findings form
 *   the base; custom-rules findings are layered on top, dropping any
 *   whose span overlaps an existing finding (the bake-off merge rule).
 * - Harper is NOT unioned into the deep result: measured, its false
 *   positives cost more trust than its extra detections buy.
 * - Degradation is a ladder, never an error: both sidecars answering
 *   → LT + rules; one answering → that one alone; neither answering
 *   (or the layer switched off) → null here, and the caller falls
 *   back to the bundled Harper floor. No install requires a sidecar;
 *   no text leaves the install — both services are localhost HTTP.
 *
 * Measured quality of the deep layer (170-sentence labeled corpora,
 * detection = at least one finding on the sentence):
 * - tuning corpus: 95.7% of errors overall, subject-verb agreement
 *   20/20, 3.3% of correct sentences flagged.
 * - held-out blind corpus (frozen before measurement): 94.3%
 *   overall, agreement 20/20, 3.3% flagged. Harper alone on the same
 *   blind corpus: 51.4% overall, agreement 1/20.
 */

export type GrammarFinding = {
  providerKey: string
  lintKind: string
  message: string
  /** Character span inside the checked plain text. */
  start: number
  end: number
  /** First suggested replacement, or null when the finding is advisory. */
  replacement: string | null
}

export const GRAMMAR_LANGUAGETOOL_PROVIDER_KEY = 'languagetool'
export const GRAMMAR_RULES_PROVIDER_KEY = 'renegade-rules'

export const GRAMMAR_DEEP_LIMITS =
  'When the optional grammar sidecars are running, checks use LanguageTool plus ' +
  "Renegade's custom rules (agreement, comma splice, homophones, punctuation). " +
  'Measured on labeled corpora (Dec 2026) that stack detected about 94–96% of seeded ' +
  'errors — including all subject-verb agreement errors — and flagged about 3% of ' +
  'correct sentences. Semantic word-choice errors (waist/waste, sail/sale) can still ' +
  'be missed. Without the sidecars, checks fall back to the bundled Harper engine. ' +
  'Suggestions are advisory and never auto-applied.'

export type GrammarDeepConfig = {
  enabled: boolean
  languageToolUrl: string
  rulesUrl: string
  timeoutMs: number
}

/**
 * Per-sidecar answer budget. A warm LanguageTool answers a post in
 * ~0.6 s, but its first check after a cold start loads language data
 * and can take several seconds; 8 s keeps a cold first click deep
 * instead of silently degrading, and stays bounded.
 */
const DEFAULT_TIMEOUT_MS = 8000

/** Deep-layer configuration, read from the environment at call time. */
export function getGrammarDeepConfig(
  env: Record<string, string | undefined> = process.env,
): GrammarDeepConfig {
  const timeout = Number(env.RENEGADE_GRAMMAR_DEEP_TIMEOUT_MS)
  return {
    enabled: env.RENEGADE_GRAMMAR_DEEP !== 'off',
    languageToolUrl: (env.RENEGADE_GRAMMAR_LANGUAGETOOL_URL || 'http://127.0.0.1:8081').replace(
      /\/$/,
      '',
    ),
    rulesUrl: (env.RENEGADE_GRAMMAR_RULES_URL || 'http://127.0.0.1:8077').replace(/\/$/, ''),
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.floor(timeout) : DEFAULT_TIMEOUT_MS,
  }
}

type LanguageToolMatch = {
  message?: unknown
  offset?: unknown
  length?: unknown
  replacements?: Array<{ value?: unknown }>
  rule?: { id?: unknown }
}

/** Map a LanguageTool /v2/check response to normalized findings. */
export function mapLanguageToolMatches(response: unknown): GrammarFinding[] {
  const matches = (response as { matches?: unknown })?.matches
  if (!Array.isArray(matches)) return []
  const findings: GrammarFinding[] = []
  for (const raw of matches as LanguageToolMatch[]) {
    const start = Number(raw.offset)
    const length = Number(raw.length)
    if (!Number.isFinite(start) || !Number.isFinite(length) || length <= 0) continue
    const replacement =
      Array.isArray(raw.replacements) && typeof raw.replacements[0]?.value === 'string'
        ? raw.replacements[0].value
        : null
    findings.push({
      providerKey: GRAMMAR_LANGUAGETOOL_PROVIDER_KEY,
      lintKind: typeof raw.rule?.id === 'string' ? raw.rule.id : 'LANGUAGETOOL',
      message: typeof raw.message === 'string' ? raw.message : 'LanguageTool finding.',
      start,
      end: start + length,
      replacement,
    })
  }
  return findings
}

type RulesFinding = {
  rule?: unknown
  message?: unknown
  span?: { start?: unknown; end?: unknown }
  suggestions?: unknown
}

/** Map a grammar-rules service /check response to normalized findings. */
export function mapRulesFindings(response: unknown): GrammarFinding[] {
  const list = (response as { findings?: unknown })?.findings
  if (!Array.isArray(list)) return []
  const findings: GrammarFinding[] = []
  for (const raw of list as RulesFinding[]) {
    const start = Number(raw.span?.start)
    const end = Number(raw.span?.end)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
    const suggestions = Array.isArray(raw.suggestions)
      ? raw.suggestions.filter((value): value is string => typeof value === 'string')
      : []
    findings.push({
      providerKey: GRAMMAR_RULES_PROVIDER_KEY,
      lintKind: typeof raw.rule === 'string' ? raw.rule : 'CUSTOM_RULE',
      message: typeof raw.message === 'string' ? raw.message : 'Custom rule finding.',
      start,
      end,
      replacement: suggestions.length ? suggestions[0] : null,
    })
  }
  return findings
}

/**
 * The bake-off merge rule: base findings win; a layered finding is
 * appended only when its span overlaps no existing finding's span.
 */
export function mergeDeepFindings(
  base: GrammarFinding[],
  layered: GrammarFinding[],
): GrammarFinding[] {
  const merged = [...base]
  for (const finding of layered) {
    const overlaps = merged.some(
      (existing) => finding.start < existing.end && existing.start < finding.end,
    )
    if (!overlaps) merged.push(finding)
  }
  return merged
}

type FetchLike = (
  url: string,
  init: Record<string, unknown>,
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>

async function fetchJson(
  fetchImpl: FetchLike,
  url: string,
  init: Record<string, unknown>,
  timeoutMs: number,
): Promise<unknown | null> {
  try {
    const response = await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

/**
 * Run the deep layer over plain text. Returns the merged findings
 * when at least one sidecar answered, or null when the layer is off
 * or unreachable — the caller's signal to use the Harper floor.
 */
export async function runDeepGrammarCheck(
  text: string,
  config: GrammarDeepConfig = getGrammarDeepConfig(),
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<GrammarFinding[] | null> {
  if (!config.enabled || !text.trim()) return null
  const [ltResponse, rulesResponse] = await Promise.all([
    fetchJson(
      fetchImpl,
      `${config.languageToolUrl}/v2/check`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ language: 'en-US', text }).toString(),
      },
      config.timeoutMs,
    ),
    fetchJson(
      fetchImpl,
      `${config.rulesUrl}/check`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      },
      config.timeoutMs,
    ),
  ])
  if (ltResponse === null && rulesResponse === null) return null
  const ltFindings = ltResponse === null ? [] : mapLanguageToolMatches(ltResponse)
  const rulesFindings = rulesResponse === null ? [] : mapRulesFindings(rulesResponse)
  return mergeDeepFindings(ltFindings, rulesFindings)
}
