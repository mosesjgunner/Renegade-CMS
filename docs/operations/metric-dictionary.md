# First-party metric dictionary

Raw `analytics-events` are consent-gated, first-party only, deduplicated by `dedupeKey`, and retained for a bounded period. Rollup workers aggregate bounded event windows into `analytics-rollups`; reporting must read rollups rather than repeatedly scan raw events.

| Metric                                                           | Definition                                                       |
| ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| `page_view`                                                      | One consented, deduplicated view of a first-party surface.       |
| `read_depth`                                                     | A consented reader progress event.                               |
| `click_internal` / `click_outbound`                              | A consented activation of a first-party or external link.        |
| `signup`, `form_submit`, `payment_completed`, `media_engagement` | First-party interaction events, never inferred identity signals. |
| `goal:<key>`                                                     | A configured goal matched from a trusted or consented event.     |
| `experiment_exposure` / `experiment_conversion`                  | Consent-gated first-party experiment outcomes, keyed separately. |

Campaign/referrer fields are attribution context only. First-touch and last-non-direct reporting explicitly state that they are first-party-path estimates.

## Acquisition metrics (ACQ-01F)

Attribution lookback is **30 days** (owner-ruled). A conversion credits at most one campaign per model; first-touch and last-non-direct totals are never added together. Full definitions, formulas and caveats live in `src/modules/analytics/definitions.ts` (served with the telemetry dashboard as `metricDictionary`); this table is the charter cross-reference.

| Metric                             | Definition / guardrail                                                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API deliveries                     | Unique provider-confirmed outbound publications (`deliveryMethod = provider-api`); assisted (manual-handoff) counted separate.                                                                   |
| Measured arrivals                  | Distinct eligible measured visit/session arrivals, excluding known bots/prefetch/replays; the measurement unit is labeled wherever shown.                                                        |
| Confirmed joins                    | Distinct new verified members attributable within the selected scope/window; existing members separate. Newsletter confirmations are the subscriber analogue, from canonical subscriber records. |
| Join conversion                    | Confirmed joins / measured eligible acquisition visits over the matched cohort; zero denominator = unavailable; unmatched numerator suppresses the rate.                                         |
| Activation                         | New member completing a predeclared meaningful trusted action within 7 days; matured cohorts only.                                                                                               |
| D7 / D30 retention                 | Cohort with qualifying return activity in the labeled window around day 7 / day 30; eligible matured denominator only; automated notifications are not activity.                                 |
| Referral joins                     | Deduplicated verified joins attributed to an authorized invite key (the `member-invite-joins` ledger), subject to consent and attribution rules; site-level, never per-campaign.                 |
| Cost per acquired/activated member | Attributable actual spend / matched count, only where complete verified cost exists; otherwise **unavailable**, not zero. No campaign-linked cost record exists today.                           |
