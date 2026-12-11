'use client'

import { useEffect, useRef, useState } from 'react'
import type { FormField } from '../audience/contracts'

type FieldError = { key: string; label: string; message: string }
type Status = 'idle' | 'submitting' | 'received' | 'error'

const newRequestKey = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `rg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`

/**
 * Progressive enhancement for the canonical form block (SITE-02 PX-09).
 *
 * The block's server render is a complete semantic form (labels,
 * consent wording, honeypot) that posts to the form's public endpoint;
 * this island is the client half of that journey — the endpoint speaks
 * JSON and requires an idempotency key, which only a client can mint
 * per answer set. It mirrors the dedicated form page's `PublicForm`
 * semantics exactly (same endpoint, same key discipline, same honest
 * states) so an embedded form and a form page behave identically:
 *
 * - One key per answer set: the key is minted on first submit and
 *   reused for retries of the SAME answers, so a double click, a
 *   double tap, or a network retry can never create a second
 *   submission; editing any answer mints a fresh key. The endpoint's
 *   own idempotency (execution lock + key lookup) is the second layer.
 * - The submit control is disabled while a request is in flight.
 * - Success language appears only after the endpoint confirms receipt
 *   (2xx with `received: true`). Validation failures render an error
 *   summary whose entries focus the offending control, mark it
 *   `aria-invalid`, and leave the visitor's answers in place. Rate
 *   limiting and network failures say so plainly and claim nothing.
 * - Nothing is logged and no credential travels with the request
 *   beyond the same-origin cookie the endpoint itself requires.
 *
 * Without JavaScript the island never installs and the server form
 * remains the accessible shell — the enhancement never gates the
 * content.
 */
export function EmbeddedForm({
  endpoint,
  fields,
  children,
}: {
  endpoint: string
  fields: readonly FormField[]
  children: React.ReactNode
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const pendingRef = useRef(false)
  const requestKeyRef = useRef<{ encoded: string; key: string } | null>(null)
  const [status, setStatus] = useState<Status>('idle')
  const [message, setMessage] = useState('')
  const [errors, setErrors] = useState<FieldError[]>([])

  const labelFor = (key: string) => fields.find((field) => field.key === key)?.label ?? key

  const controlFor = (key: string): HTMLElement | null => {
    const form = rootRef.current?.querySelector('form')
    if (!form) return null
    const named = form.elements.namedItem(key)
    if (named instanceof HTMLElement) return named
    if (named && typeof (named as RadioNodeList).value === 'string')
      return (named as RadioNodeList)[0] ?? null
    return null
  }

  // After a rejected submit, land keyboard and screen-reader users on
  // the first problem control instead of leaving focus on the button.
  useEffect(() => {
    if (errors.length) controlFor(errors[0].key)?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errors])

  useEffect(() => {
    const form = rootRef.current?.querySelector('form')
    if (!form) return

    const setSubmitEnabled = (enabled: boolean) => {
      const button = form.querySelector<HTMLButtonElement>(
        'button[type="submit"], input[type="submit"]',
      )
      if (button) button.disabled = !enabled
    }

    const submit = async () => {
      if (pendingRef.current) return
      const data = new FormData(form)
      const values: Record<string, unknown> = {}
      for (const [key, value] of data.entries()) {
        if (key === 'honeypot') continue
        values[key] = typeof value === 'string' ? value : ''
      }
      for (const field of fields)
        if (field.type === 'checkbox') values[field.key] = data.get(field.key) === 'on'
      const encoded = JSON.stringify(values)
      if (!requestKeyRef.current || requestKeyRef.current.encoded !== encoded)
        requestKeyRef.current = { encoded, key: newRequestKey() }
      pendingRef.current = true
      setSubmitEnabled(false)
      setStatus('submitting')
      setMessage('Sending…')
      setErrors([])
      for (const element of form.querySelectorAll('[aria-invalid="true"]'))
        element.removeAttribute('aria-invalid')
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            values,
            honeypot: String(data.get('honeypot') ?? ''),
            idempotencyKey: requestKeyRef.current.key,
          }),
        })
        const body = (await response.json().catch(() => null)) as {
          received?: boolean
          error?: string
          errors?: Record<string, unknown>
        } | null
        if (response.ok && body?.received === true) {
          requestKeyRef.current = null
          setStatus('received')
          setMessage('Thanks — your submission was received.')
          form.reset()
          return
        }
        const fieldErrors: FieldError[] =
          body && typeof body.errors === 'object' && body.errors !== null
            ? Object.entries(body.errors)
                .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
                .map(([key, text]) => ({ key, label: labelFor(key), message: text }))
            : []
        setStatus('error')
        if (fieldErrors.length) {
          setErrors(fieldErrors)
          setMessage('')
          for (const error of fieldErrors)
            controlFor(error.key)?.setAttribute('aria-invalid', 'true')
        } else if (response.status === 429) {
          setMessage('Too many attempts right now — please wait a minute and try again.')
        } else if (typeof body?.error === 'string') {
          setMessage(body.error)
        } else {
          setMessage('Your submission could not be accepted. Check the form and try again.')
        }
      } catch {
        setStatus('error')
        setMessage('Your submission could not be sent. Check your connection and try again.')
      } finally {
        pendingRef.current = false
        setSubmitEnabled(true)
      }
    }

    const onSubmit = (event: Event) => {
      event.preventDefault()
      void submit()
    }
    form.addEventListener('submit', onSubmit)
    return () => form.removeEventListener('submit', onSubmit)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint])

  return (
    <div className="rg-embedded-form" ref={rootRef}>
      {children}
      {errors.length ? (
        <div className="rg-form-errors" role="alert">
          <p>Please fix the following:</p>
          <ul>
            {errors.map((error) => (
              <li key={error.key}>
                <button type="button" onClick={() => controlFor(error.key)?.focus()}>
                  {error.label}: {error.message}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="rg-form-status" role="status" aria-live="polite" data-form-status={status}>
        {message}
      </p>
    </div>
  )
}
