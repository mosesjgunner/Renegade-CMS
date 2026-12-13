import Link from 'next/link'

/**
 * UX2-05 / UXF-055 (studio scope): a signed-out gate must offer the next
 * action, not just describe the problem. This is the shared sign-in link
 * for studio surfaces, matching the existing LiveSettingsPanel pattern
 * (`/login?reason=signin-required`).
 */
export function StudioSignInLink() {
  return (
    <Link className="underline" href="/login?reason=signin-required">
      Sign in
    </Link>
  )
}
