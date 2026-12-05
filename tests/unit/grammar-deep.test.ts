import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  getGrammarDeepConfig,
  mapLanguageToolMatches,
  mapRulesFindings,
  mergeDeepFindings,
  runDeepGrammarCheck,
  type GrammarFinding,
} from '../../src/modules/editorial/grammar-deep'

/**
 * Grammar deep layer (owner call #2): LanguageTool sidecar + custom
 * rules behind the grammar surface, Harper as the floor. These tests
 * pin the provider contract — config, response mapping, the bake-off
 * merge rule, and the degradation ladder — with stubbed fetch; the
 * live-stack measurement lives in the corpus fixtures below and in
 * services/grammar-rules/test_rules.py.
 */

const finding = (partial: Partial<GrammarFinding>): GrammarFinding => ({
  providerKey: 'languagetool',
  lintKind: 'TEST',
  message: 'test finding',
  start: 0,
  end: 1,
  replacement: null,
  ...partial,
})

describe('grammar deep config', () => {
  it('defaults to the localhost sidecars, enabled, with a bounded timeout', () => {
    const config = getGrammarDeepConfig({})
    expect(config.enabled).toBe(true)
    expect(config.languageToolUrl).toBe('http://127.0.0.1:8081')
    expect(config.rulesUrl).toBe('http://127.0.0.1:8077')
    expect(config.timeoutMs).toBeGreaterThan(0)
    expect(config.timeoutMs).toBeLessThanOrEqual(30_000)
  })

  it('honors the off switch and URL overrides', () => {
    const config = getGrammarDeepConfig({
      RENEGADE_GRAMMAR_DEEP: 'off',
      RENEGADE_GRAMMAR_LANGUAGETOOL_URL: 'http://grammar.internal:8010/',
      RENEGADE_GRAMMAR_RULES_URL: 'http://grammar.internal:9000',
      RENEGADE_GRAMMAR_DEEP_TIMEOUT_MS: '1500',
    })
    expect(config.enabled).toBe(false)
    expect(config.languageToolUrl).toBe('http://grammar.internal:8010')
    expect(config.rulesUrl).toBe('http://grammar.internal:9000')
    expect(config.timeoutMs).toBe(1500)
  })

  it('ignores a non-positive timeout override', () => {
    expect(getGrammarDeepConfig({ RENEGADE_GRAMMAR_DEEP_TIMEOUT_MS: 'abc' }).timeoutMs).toBe(8000)
    expect(getGrammarDeepConfig({ RENEGADE_GRAMMAR_DEEP_TIMEOUT_MS: '-5' }).timeoutMs).toBe(8000)
  })
})

describe('response mapping', () => {
  it('maps LanguageTool matches, taking the first replacement', () => {
    const findings = mapLanguageToolMatches({
      matches: [
        {
          message: 'Possible agreement error.',
          offset: 18,
          length: 3,
          replacements: [{ value: 'is' }, { value: 'are' }],
          rule: { id: 'AGREEMENT' },
        },
        {
          message: 'No replacement here.',
          offset: 30,
          length: 2,
          replacements: [],
          rule: { id: 'X' },
        },
        { message: 'Broken span.', offset: 'n/a', length: 2, rule: { id: 'Y' } },
      ],
    })
    expect(findings).toHaveLength(2)
    expect(findings[0]).toMatchObject({
      providerKey: 'languagetool',
      lintKind: 'AGREEMENT',
      start: 18,
      end: 21,
      replacement: 'is',
    })
    expect(findings[1].replacement).toBeNull()
  })

  it('maps rules-service findings, taking the first suggestion', () => {
    const findings = mapRulesFindings({
      findings: [
        {
          rule: 'CUSTOM_SVA',
          message: 'Subject-verb agreement: subject "list" is singular.',
          span: { start: 18, end: 21 },
          suggestions: [],
        },
        {
          rule: 'CUSTOM_HOMOPHONE',
          message: '"Its" before a verb suggests "it\'s".',
          span: { start: 0, end: 3 },
          suggestions: ["it's"],
        },
        { rule: 'BROKEN', message: 'no span', suggestions: [] },
      ],
    })
    expect(findings).toHaveLength(2)
    expect(findings[0]).toMatchObject({
      providerKey: 'renegade-rules',
      lintKind: 'CUSTOM_SVA',
      replacement: null,
    })
    expect(findings[1].replacement).toBe("it's")
  })

  it('returns empty arrays for malformed responses', () => {
    expect(mapLanguageToolMatches(null)).toEqual([])
    expect(mapLanguageToolMatches({})).toEqual([])
    expect(mapRulesFindings(undefined)).toEqual([])
    expect(mapRulesFindings({ findings: 'nope' })).toEqual([])
  })
})

describe('merge rule (bake-off layering)', () => {
  it('appends layered findings whose spans do not overlap the base', () => {
    const base = [finding({ start: 10, end: 13 })]
    const layered = [
      finding({ providerKey: 'renegade-rules', start: 20, end: 23 }),
      finding({ providerKey: 'renegade-rules', start: 13, end: 15 }), // touches, not overlaps
    ]
    expect(mergeDeepFindings(base, layered)).toHaveLength(3)
  })

  it('drops layered findings that overlap a base finding', () => {
    const base = [finding({ start: 10, end: 13 })]
    const layered = [
      finding({ providerKey: 'renegade-rules', start: 12, end: 20 }),
      finding({ providerKey: 'renegade-rules', start: 0, end: 11 }),
      finding({ providerKey: 'renegade-rules', start: 10, end: 13 }),
    ]
    const merged = mergeDeepFindings(base, layered)
    expect(merged).toHaveLength(1)
    expect(merged[0].providerKey).toBe('languagetool')
  })
})

describe('degradation ladder', () => {
  const config = getGrammarDeepConfig({})

  const fetchReturning = (lt: unknown, rules: unknown) => {
    return async (url: string) => {
      const body = url.includes('/v2/check') ? lt : rules
      if (body === 'down') throw new Error('connect ECONNREFUSED')
      return { ok: true, json: async () => body }
    }
  }

  it('merges both sidecars when both answer', async () => {
    const fetchImpl = fetchReturning(
      { matches: [{ message: 'lt', offset: 0, length: 3, replacements: [], rule: { id: 'LT1' } }] },
      {
        findings: [
          { rule: 'CUSTOM_SVA', message: 'sva', span: { start: 10, end: 13 }, suggestions: [] },
        ],
      },
    )
    const findings = await runDeepGrammarCheck('Some draft text here.', config, fetchImpl as never)
    expect(findings).toHaveLength(2)
    expect(findings?.map((f) => f.providerKey)).toEqual(['languagetool', 'renegade-rules'])
  })

  it('uses the rules alone when LanguageTool is down (SVA survives)', async () => {
    const fetchImpl = fetchReturning('down', {
      findings: [
        { rule: 'CUSTOM_SVA', message: 'sva', span: { start: 1, end: 4 }, suggestions: [] },
      ],
    })
    const findings = await runDeepGrammarCheck('Draft text.', config, fetchImpl as never)
    expect(findings).toHaveLength(1)
    expect(findings?.[0].lintKind).toBe('CUSTOM_SVA')
  })

  it('uses LanguageTool alone when the rules service is down', async () => {
    const fetchImpl = fetchReturning(
      { matches: [{ message: 'lt', offset: 0, length: 3, replacements: [], rule: { id: 'LT1' } }] },
      'down',
    )
    const findings = await runDeepGrammarCheck('Draft text.', config, fetchImpl as never)
    expect(findings).toHaveLength(1)
    expect(findings?.[0].providerKey).toBe('languagetool')
  })

  it('returns null when neither sidecar answers — the Harper floor signal', async () => {
    const fetchImpl = fetchReturning('down', 'down')
    expect(await runDeepGrammarCheck('Draft text.', config, fetchImpl as never)).toBeNull()
  })

  it('returns null without fetching when the layer is off', async () => {
    let called = false
    const fetchImpl = async () => {
      called = true
      return { ok: true, json: async () => ({}) }
    }
    const off = getGrammarDeepConfig({ RENEGADE_GRAMMAR_DEEP: 'off' })
    expect(await runDeepGrammarCheck('Draft text.', off, fetchImpl as never)).toBeNull()
    expect(called).toBe(false)
  })
})

describe('grammar corpora fixtures', () => {
  const loadCorpus = (name: string) =>
    JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/grammar', name), 'utf8')) as Record<
      string,
      string[]
    >

  it('both corpora keep the labeled shape: 7 categories x 20 + 30 clean', () => {
    for (const name of ['corpus-tuning.json', 'corpus-blind.json']) {
      const corpus = loadCorpus(name)
      const categories = Object.keys(corpus).sort()
      expect(categories).toEqual([
        'agreement',
        'article',
        'capitalization',
        'clean',
        'homophone',
        'punctuation',
        'spelling',
        'splice',
      ])
      for (const [category, sentences] of Object.entries(corpus)) {
        expect(sentences, `${name}:${category}`).toHaveLength(category === 'clean' ? 30 : 20)
      }
    }
  })

  it('the two corpora share no sentence (the blind set is independent)', () => {
    const tuning = new Set(Object.values(loadCorpus('corpus-tuning.json')).flat())
    const blind = Object.values(loadCorpus('corpus-blind.json')).flat()
    expect(blind.filter((sentence) => tuning.has(sentence))).toEqual([])
  })

  it('the blind corpus is byte-identical to the frozen held-out set', () => {
    // Frozen 2026-12-02 before any engine ran against it (freeze record
    // in the bake-off working dir). If this hash moves, the blind set
    // has been edited and every blind number is void — re-freeze a new
    // corpus instead of editing this one.
    const bytes = readFileSync(join(process.cwd(), 'tests/fixtures/grammar/corpus-blind.json'))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      '23d829adccf3db691f8f789aed936c25fa7672c7a09f6c80c307f65b311d9890',
    )
  })

  it('the tuning corpus is byte-identical to its RC4-08 pinned bytes', () => {
    // RC4-08: the tuning corpus previously carried no hash pin, so it
    // could drift silently while the blind set stayed frozen. Pinning it
    // makes any edit a deliberate, visible act (update the pin in the
    // same commit that re-freezes the corpus).
    const bytes = readFileSync(join(process.cwd(), 'tests/fixtures/grammar/corpus-tuning.json'))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      'b62d9de5b8510d278a3df3a0735542c4dce863fd3fbe3e14a57a2d70781d3f62',
    )
  })
})
