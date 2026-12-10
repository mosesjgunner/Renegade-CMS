/**
 * Public surface for the podcast-studio render stale-claim reconciler.
 *
 * `recoverStalePodcastRenderJobs` lives in the domain-internal
 * `render/render-service.ts`; the jobs worker (a different domain)
 * imports it through this root-level module so the cross-domain edge
 * lands on the domain's public surface (V1-PERF-02 boundary rules).
 */
export { recoverStalePodcastRenderJobs } from './render/render-service'
