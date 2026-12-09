'use client'

import { useEffect, useRef, useState } from 'react'
import type { FormField } from './contracts'

type Props = {
  formId: string
  fields: readonly FormField[]
  consentText?: string
  onSubmitted?: (submissionId: string) => Promise<void>
}

export function PublicForm({ formId, fields, consentText, onSubmitted }: Props) {
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [alertMessage, setAlertMessage] = useState('')
  const [successMessage, setSuccessMessage] = useState('')
  const [pending, setPending] = useState(false)
  const requestKey = useRef<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const answers = useRef('')
  const [currentValues, setCurrentValues] = useState<Record<string, unknown>>({})

  // After a submit that returns field errors, move focus to the first
  // errored field's control so keyboard/screen-reader users land on the
  // problem instead of having to hunt for it.
  useEffect(() => {
    const firstErrored = fields.find((field) => fieldErrors[field.key])
    if (firstErrored) document.getElementById(firstErrored.key)?.focus()
  }, [fieldErrors, fields])

  async function submit(form: FormData) {
    const values: Record<string, FormDataEntryValue | boolean> = Object.fromEntries(form)
    for (const field of fields.filter((item) => item.type === 'checkbox'))
      values[field.key] = form.get(field.key) === 'on'
    if (pending) return
    const encoded = JSON.stringify(values)
    if (answers.current !== encoded || !requestKey.current) {
      requestKey.current = crypto.randomUUID()
      answers.current = encoded
    }
    setPending(true)
    try {
      const response = await fetch(`/api/forms/${formId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          values,
          honeypot: values.website,
          idempotencyKey: requestKey.current,
        }),
      })
      const body = await response.json().catch(() => null)
      if (response.ok && body) {
        requestKey.current = null
        setFieldErrors({})
        setAlertMessage('')
        if (body.submissionId) await onSubmitted?.(String(body.submissionId))
        setSuccessMessage('Thanks — your submission was received.')
        // A successful submission starts fresh; error paths below never
        // reach this, so rejected values stay in the fields for fixing.
        formRef.current?.reset()
        setCurrentValues({})
        return
      }
      const errors =
        body && typeof body.errors === 'object' && body.errors !== null
          ? (Object.fromEntries(
              Object.entries(body.errors as Record<string, unknown>).filter(
                (entry): entry is [string, string] => typeof entry[1] === 'string',
              ),
            ) as Record<string, string>)
          : {}
      setSuccessMessage('')
      setFieldErrors(errors)
      setAlertMessage(
        typeof body?.error === 'string'
          ? body.error
          : Object.keys(errors).length
            ? ''
            : 'Your submission could not be accepted. Please review the form and try again.',
      )
    } catch {
      setSuccessMessage('')
      setAlertMessage('Connection interrupted. Retry to check the same submission.')
    } finally {
      setPending(false)
    }
  }
  const errorEntries = Object.entries(fieldErrors)
  return (
    <form
      ref={formRef}
      // onSubmit + preventDefault rather than the React form `action`
      // prop: React 19 resets uncontrolled fields after an action
      // completes, which would wipe the values a rejected submission
      // needs to preserve. This keeps the same submit(FormData) path.
      onSubmit={(event) => {
        event.preventDefault()
        void submit(new FormData(event.currentTarget))
      }}
      onChange={(event) => {
        const control = event.target as unknown as HTMLInputElement
        setCurrentValues((previous) => ({
          ...previous,
          [control.name]: control.type === 'checkbox' ? control.checked : control.value,
        }))
      }}
      className="grid gap-4"
      noValidate
      aria-describedby={consentText ? 'form-consent' : undefined}
    >
      <div aria-hidden="true" className="hidden">
        <label>
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      {fields
        .filter(
          (field) =>
            field.type !== 'hidden' &&
            (!field.visibleWhen ||
              currentValues[field.visibleWhen.field] === field.visibleWhen.equals),
        )
        .map((field) => {
          const error = fieldErrors[field.key]
          const describedBy =
            [field.helpText ? `${field.key}-help` : null, error ? `${field.key}-error` : null]
              .filter(Boolean)
              .join(' ') || undefined
          return (
            <label key={field.key} className="grid gap-1">
              <span>
                {field.label}
                {field.required ? ' *' : ''}
              </span>
              {field.type === 'textarea' ? (
                <textarea
                  id={field.key}
                  name={field.key}
                  required={field.required}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy}
                />
              ) : field.type === 'select' || field.type === 'radio' ? (
                <select
                  id={field.key}
                  name={field.key}
                  required={field.required}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy}
                >
                  <option value="">Select…</option>
                  {Array.isArray(field.validation?.options)
                    ? field.validation.options.map((value) => (
                        <option key={String(value)} value={String(value)}>
                          {String(value)}
                        </option>
                      ))
                    : null}
                </select>
              ) : field.type === 'checkbox' ? (
                <input
                  id={field.key}
                  name={field.key}
                  type="checkbox"
                  required={field.required}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy}
                />
              ) : (
                <input
                  id={field.key}
                  name={field.key}
                  type={field.type === 'text' || field.type === 'radio' ? 'text' : field.type}
                  required={field.required}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy}
                />
              )}
              {field.helpText ? <small id={`${field.key}-help`}>{field.helpText}</small> : null}
              {error ? (
                <span id={`${field.key}-error`} className="text-sm text-red-600">
                  {error}
                </span>
              ) : null}
            </label>
          )
        })}
      {consentText ? (
        <p id="form-consent" className="text-sm text-stone-600">
          {consentText}
        </p>
      ) : null}
      {errorEntries.length ? (
        <div role="alert">
          {alertMessage ? <p>{alertMessage}</p> : null}
          <p>Please fix the following:</p>
          <ul>
            {errorEntries.map(([key, message]) => (
              <li key={key}>
                <a href={`#${key}`}>{message}</a>
              </li>
            ))}
          </ul>
        </div>
      ) : alertMessage ? (
        <p role="alert">{alertMessage}</p>
      ) : null}
      <button className="btn btn-primary" type="submit" disabled={pending}>
        {pending ? 'Submitting…' : 'Submit'}
      </button>
      {successMessage ? (
        <p role="status" aria-live="polite">
          {successMessage}
        </p>
      ) : null}
    </form>
  )
}
