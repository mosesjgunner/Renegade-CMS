'use client'

import { useState } from 'react'

/**
 * Inline newsletter capture for `publisher.newsletter-cta` (SITE-02
 * PX-04). Posts the same JSON contract as the standalone /subscribe
 * page to the audience module's public endpoint
 * (`POST /api/subscribers/subscribe`): the site is resolved from the
 * host server-side, the subscription is double opt-in, and the status
 * text is the endpoint's own honest answer — a `pending` response asks
 * the visitor to confirm from their inbox; nothing here claims a
 * completed subscription the server did not record. This component is
 * the only client code the widget kit adds; it loads only on pages
 * that render the block (the editor never imports it).
 */
export function NewsletterCapture({
  source = 'layout-newsletter-cta',
  consentWording = 'I consent to receive newsletter updates from this publication.',
  buttonLabel = 'Subscribe',
}: {
  source?: string
  consentWording?: string
  buttonLabel?: string
}) {
  const [message, setMessage] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function submit(form: FormData) {
    setIsSubmitting(true)
    setMessage('')
    try {
      const response = await fetch('/api/subscribers/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: String(form.get('email') ?? ''),
          locale: 'en',
          source,
          consentWording,
        }),
      })
      const body = (await response.json().catch(() => ({}))) as {
        error?: string
        status?: string
      }
      setMessage(
        body.error ??
          (body.status === 'pending'
            ? 'Check your inbox to confirm your subscription.'
            : 'You are subscribed.'),
      )
    } catch {
      setMessage('Failed to submit subscription request. Please try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <form
      className="rg-newsletter-capture"
      aria-busy={isSubmitting}
      onSubmit={(event) => {
        event.preventDefault()
        void submit(new FormData(event.currentTarget))
      }}
    >
      <label className="rg-newsletter-field">
        <span>Email address</span>
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          placeholder="you@example.com"
        />
      </label>
      <button type="submit" disabled={isSubmitting} className="btn btn-primary">
        {buttonLabel}
      </button>
      {message ? (
        <p role="status" className="rg-newsletter-status">
          {message}
        </p>
      ) : null}
    </form>
  )
}
