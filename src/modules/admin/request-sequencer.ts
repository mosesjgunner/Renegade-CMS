/**
 * PERF-08: latest-wins request sequencing for admin data loaders.
 *
 * Several command centers fired a fetch per keystroke (or per rapid
 * filter change) with no ordering guard, so a slower earlier response
 * could land after a newer one and overwrite fresh state with stale
 * data. A sequencer makes that structurally impossible: every call
 * to `begin()` mints a token and invalidates all previous ones; a
 * loader applies its result only while its token is still latest.
 *
 * This is the framework-free core of the pattern (the same shape as
 * EmailComposer's `evaluationRequest` ref guard and MediaPicker's
 * key-matched results); components hold one sequencer per loader in
 * a ref and pair it with an AbortController for the network itself.
 */
export type RequestSequencer = {
  /** Mint a token for a new request, invalidating all earlier ones. */
  begin: () => number
  /** True only for the most recently minted token. */
  isLatest: (token: number) => boolean
  /** Invalidate every outstanding token (e.g. on unmount or reset). */
  invalidate: () => void
}

export function createRequestSequencer(): RequestSequencer {
  let latest = 0
  return {
    begin: () => ++latest,
    isLatest: (token) => token === latest && token !== 0,
    invalidate: () => {
      latest++
    },
  }
}
