/**
 * PERF-08: change signature for the DraftAutosave debounce and
 * failed-save guard, kept in its own module so it stays unit
 * testable without importing the Payload admin UI.
 *
 * This used to be `JSON.stringify` over every field value, computed
 * in DraftAutosave's render body — and that component subscribes to
 * the whole form, so EVERY keystroke deep-serialized the entire
 * document, including Lexical rich-text trees, just to notice that
 * something changed. Payload form state is updated immutably:
 * editing a value produces a new object identity for that field's
 * value (and new primitive values for scalar fields), so a shallow
 * signature — primitives by value, objects by identity — changes
 * exactly when the form content changes, at a tiny fraction of the
 * cost. The one deliberate difference: a value replaced by an
 * equal-content new object (e.g. a server re-initialization) also
 * changes the signature, which can schedule one extra idempotent
 * draft save; it can never miss a real edit.
 */
const objectSignatureIds = new WeakMap<object, number>()
let nextObjectSignatureId = 1

function objectSignatureToken(value: object): string {
  let id = objectSignatureIds.get(value)
  if (id === undefined) {
    id = nextObjectSignatureId++
    objectSignatureIds.set(value, id)
  }
  return `o${id}`
}

export function fieldChangeSignature(fields: Record<string, { value?: unknown }>): string {
  return Object.entries(fields)
    .map(([path, field]) => {
      const value = field?.value
      if (value === null || value === undefined) return `${path}:`
      if (typeof value === 'object' || typeof value === 'function')
        return `${path}:${objectSignatureToken(value)}`
      return `${path}:${typeof value}:${String(value)}`
    })
    .join('\u0001')
}
