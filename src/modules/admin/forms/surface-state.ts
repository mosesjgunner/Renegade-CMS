/**
 * UX2-02 — shared surface (panel) state contract, extending the UX-05 /
 * UXI-08 forms kit. Pure and React-free so it is unit testable in the
 * node-environment suite; the React rendering lives in
 * `SurfaceStatePanel` (forms/index.tsx).
 *
 * The contract:
 * - The same operation/status has the same semantics in admin and
 *   creator contexts: one vocabulary — loading, empty, not-configured,
 *   access-denied, unavailable, stale, partial-success, error.
 * - An error is never a dead end: it always carries a real next action
 *   (a retry wired to the actual refetch/action, a sign-in link when
 *   the failure is authentication, a link to the place that fixes the
 *   problem) or, when no action exists, a truthful explanation of why.
 * - Loading is its own state: a surface that is still loading must not
 *   render its empty or success state (no false empty/success flashes).
 * - A failed read is not empty; an unconfigured capability is not an
 *   error; a stale view is not current data.
 */

export type SurfaceStateKind =
  | 'loading'
  | 'empty'
  | 'not-configured'
  | 'access-denied'
  | 'unavailable'
  | 'stale'
  | 'partial-success'
  | 'error'

/** Plain-language heading for each state — the same words everywhere. */
export const SURFACE_STATE_HEADINGS: Record<SurfaceStateKind, string> = {
  loading: 'Loading…',
  empty: 'Nothing here yet',
  'not-configured': 'Not set up yet',
  'access-denied': 'You do not have access to this',
  unavailable: 'This is unavailable right now',
  stale: 'This may be out of date',
  'partial-success': 'Some of that worked',
  error: 'Something went wrong',
}

/** Error carrying an HTTP status, for fetch-based surface reads/writes. */
export class SurfaceHttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'SurfaceHttpError'
    this.status = status
  }
}

export function surfaceHttpStatus(cause: unknown): number | undefined {
  if (typeof cause === 'object' && cause !== null && 'status' in cause) {
    const status = Number((cause as { status: unknown }).status)
    return Number.isFinite(status) ? status : undefined
  }
  return undefined
}

export type SurfaceFailure = {
  kind: Extract<SurfaceStateKind, 'access-denied' | 'unavailable' | 'error'>
  /** True only for HTTP 401 — the failure where signing in is the fix. */
  requiresSignIn: boolean
  message: string
  status?: number
}

/**
 * Classify a failed surface read/action into the shared vocabulary.
 * - 401 → access-denied, requiresSignIn (render a sign-in link, not a
 *   bare retry that will fail the same way).
 * - 403 → access-denied (signed in, but not allowed; retrying or
 *   signing in again does not fix it — the panel explains that).
 * - 502/503/504 and offline network failures → unavailable.
 * - Everything else → error (retry is the honest next action).
 */
export function classifySurfaceFailure(
  cause: unknown,
  options?: { online?: boolean },
): SurfaceFailure {
  const status = surfaceHttpStatus(cause)
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === 'string'
        ? cause
        : 'The request did not complete.'
  if (status === 401) {
    return { kind: 'access-denied', requiresSignIn: true, message, status }
  }
  if (status === 403) {
    return { kind: 'access-denied', requiresSignIn: false, message, status }
  }
  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    options?.online === false ||
    (cause instanceof TypeError && status === undefined)
  ) {
    return { kind: 'unavailable', requiresSignIn: false, message, status }
  }
  return { kind: 'error', requiresSignIn: false, message, status }
}
