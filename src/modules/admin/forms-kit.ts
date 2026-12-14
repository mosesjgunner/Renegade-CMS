/**
 * Public contract for the shared forms/state kit (UX-05 / UXI-08,
 * extended by UX2-02).
 *
 * The kit itself lives in the admin domain's `forms/` internal.
 * Cross-domain consumers — creator surfaces such as the Studio
 * editor — import the kit through this domain-root file, the admin
 * domain's public surface for the kit (PERF-02 boundary rule 2:
 * extract a narrow public contract at the domain root instead of
 * reaching into an internal). Only the pieces with cross-domain
 * consumers are exported here; the rest of the kit stays internal
 * to the admin domain.
 */
export {
  classifySurfaceFailure,
  SaveStateIndicator,
  SurfaceHttpError,
  SurfaceStatePanel,
  type SurfaceFailure,
} from './forms'
export { surfaceHttpStatus } from './forms/surface-state'
export { saveHttpError, useSaveState } from './forms/useSaveState'
