import { describe, expect, it } from 'vitest'

import { fieldChangeSignature } from '@/modules/admin/draft-autosave-signature'

/**
 * PERF-08: the autosave change signature must notice every real
 * edit (it gates the debounce and the failed-save retry guard)
 * without deep-serializing the form. Payload updates form state
 * immutably, so an edit always surfaces as a new primitive value or
 * a new object identity at the field level.
 */
type Fields = Record<string, { value?: unknown }>

function baseFields(): Fields {
  return {
    title: { value: 'A draft' },
    status: { value: 'draft' },
    body: { value: { root: { children: [{ text: 'hello' }] } } },
    tags: { value: ['a', 'b'] },
    hero: { value: null },
  }
}

describe('PERF-08 DraftAutosave field change signature', () => {
  it('is stable for unchanged state', () => {
    const fields = baseFields()
    expect(fieldChangeSignature(fields)).toBe(fieldChangeSignature(fields))
  })

  it('changes when a primitive field value changes', () => {
    const fields = baseFields()
    const before = fieldChangeSignature(fields)
    fields.title = { value: 'A draft, edited' }
    expect(fieldChangeSignature(fields)).not.toBe(before)
  })

  it('changes when an object field value is replaced (immutable edit)', () => {
    const fields = baseFields()
    const before = fieldChangeSignature(fields)
    // Immutable update: the edited rich-text value is a NEW object,
    // even where the visible text is identical.
    fields.body = { value: { root: { children: [{ text: 'hello' }] } } }
    expect(fieldChangeSignature(fields)).not.toBe(before)
  })

  it('changes when a field is added or removed', () => {
    const fields = baseFields()
    const before = fieldChangeSignature(fields)
    const withAdded: Fields = { ...fields, extra: { value: 1 } }
    expect(fieldChangeSignature(withAdded)).not.toBe(before)
    const { hero: _hero, ...withoutHero } = fields
    expect(fieldChangeSignature(withoutHero)).not.toBe(before)
  })

  it('distinguishes primitive types with equal string forms', () => {
    const a: Fields = { count: { value: 3 } }
    const b: Fields = { count: { value: '3' } }
    expect(fieldChangeSignature(a)).not.toBe(fieldChangeSignature(b))
  })

  it('treats null and undefined values as empty but present', () => {
    const a: Fields = { hero: { value: null } }
    const b: Fields = { hero: {} }
    expect(fieldChangeSignature(a)).toBe(fieldChangeSignature(b))
    expect(fieldChangeSignature(a)).not.toBe(fieldChangeSignature({}))
  })
})
