/**
 * Session-expiry sign-in contract (UXF-047).
 *
 * When a staff session cookie is present but authentication fails, the
 * producer sends the operator to `/login?reason=signin-required&next=<path>`
 * instead of a bare `/login`: the login page renders its "sign in again"
 * notice for that reason, and after a successful sign-in it returns the
 * operator to `next` instead of always landing on the default page.
 *
 * `next` is an open-redirect surface, so it is validated here, once, and
 * shared by every producer and by the login page itself: only a
 * same-origin absolute path is accepted. Anything else falls back to the
 * default post-sign-in destination.
 */

/** Reason value the login page whitelists for its sign-in-again notice. */
export const SIGN_IN_REQUIRED_REASON = 'signin-required'

/**
 * Staff session cookie name. Must match the cookie set by the passkey
 * auth flow (`cookieName` in src/modules/operations/passkey-auth.ts):
 * its presence on a request whose auth failed is the signal that a
 * session expired, as opposed to a first-time visitor with no cookie.
 */
export const STAFF_SESSION_COOKIE_NAME = 'renegade-passkey'

/** Where sign-in lands when no valid return path was supplied. */
export const DEFAULT_POST_SIGN_IN_PATH = '/admin'

/**
 * Returns the value when it is a safe same-origin return path, else
 * null. A safe path is a non-empty string starting with exactly one
 * `/` (so no protocol-relative `//host` URLs), containing no
 * backslashes (no `/\host` smuggling), no whitespace or control
 * characters, and — because it must start with `/` — never an absolute
 * URL such as `https://evil.example`.
 */
export function validateSignInReturnPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (value.length === 0 || value.length > 2048) return null
  if (!value.startsWith('/')) return null
  if (value.startsWith('//')) return null
  if (value.includes('\\')) return null
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return null
  return value
}

/**
 * The producer-side redirect target for a failed staff auth: the login
 * page with the sign-in-required reason, plus the validated return path
 * when one is supplied and safe.
 */
export function signInRequiredUrl(next?: unknown): string {
  const valid = validateSignInReturnPath(next)
  const base = `/login?reason=${SIGN_IN_REQUIRED_REASON}`
  return valid ? `${base}&next=${encodeURIComponent(valid)}` : base
}

/**
 * The consumer-side destination after a successful sign-in: the
 * validated `next` value, or the default destination when it is
 * missing or unsafe.
 */
export function postSignInPath(next?: unknown): string {
  return validateSignInReturnPath(next) ?? DEFAULT_POST_SIGN_IN_PATH
}
