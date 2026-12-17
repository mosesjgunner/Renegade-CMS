export interface TelemetryMetricDefinition {
  key: string
  label: string
  grain: string
  formula: string
  source: string
  definition: string
  caveats: string[]
  uncertaintyDisclosure: string
}

export const TELEMETRY_METRIC_DEFINITIONS: Record<string, TelemetryMetricDefinition> = {
  page_views: {
    key: 'page_views',
    label: 'Consented Page Views',
    grain: 'Raw event (analytics-events)',
    formula:
      'COUNT(analytics_events WHERE eventType = "page_view" AND consentBasis = "analytics-consent")',
    source: 'First-party client beacon (/api/analytics/collect)',
    definition: 'Total successful page view beacons received from consented visitor sessions.',
    caveats: [
      'Excludes unconsented visitors, bot/crawler user agents, and requests marked internal.',
      'Subject to ad-blockers and privacy shields; treat as lower bound of client observations.',
    ],
    uncertaintyDisclosure:
      'Represents consented client observations only. Unconsented traffic is reported separately as missing data.',
  },
  unique_visitors: {
    key: 'unique_visitors',
    label: 'Estimated Unique Visitors',
    grain: 'Site-scoped consent subject over retained events',
    formula: 'COUNT(DISTINCT anonymousHash)',
    source: 'Server-derived site-scoped consent subject hash',
    definition:
      'Distinct consent subjects represented in retained accepted events; not a count of people.',
    caveats: [
      'Subject hashes are site-scoped and linked events are purged on withdrawal.',
      'Multiple browsers and cleared consent cookies can count one person more than once.',
    ],
    uncertaintyDisclosure: 'Consent subjects do not establish unique human identity.',
  },
  disclosed_campaign_clicks: {
    key: 'disclosed_campaign_clicks',
    label: 'Disclosed Campaign & Referral Touchpoints',
    grain: 'Raw event (analytics-events)',
    formula: 'COUNT(current_consent_page_views WHERE utm_campaign IS NOT NULL)',
    source: 'Observed minimal UTM campaign labels on consented page views',
    definition:
      'Observed campaign landings with self-reported UTM labels; not proof of external link clicks.',
    caveats: [
      'Only recorded when the visitor grants analytics consent upon landing.',
      'Stripped or truncated UTM parameters by privacy proxies may result in direct classification.',
    ],
    uncertaintyDisclosure:
      'Unconsented arrivals via campaigns cannot be tracked or credited without violating privacy.',
  },
  conversions: {
    key: 'conversions',
    label: 'Verified Goal Conversions',
    grain: 'Raw event reconciled against canonical collection',
    formula: 'COUNT(DISTINCT canonical sourceEventId with same-subject prior campaign landing)',
    source: 'Canonical form submissions and authorized observations of paid order receipts',
    definition:
      'Persisted form submissions and paid order receipt observations linked to current analytics consent.',
    caveats: [
      'Reconciled against canonical business records in PostgreSQL.',
      'Failed payments, abandoned carts, and unverified double opt-in signups are excluded.',
    ],
    uncertaintyDisclosure:
      'Only persisted canonical outcomes are verified; browser observations alone cannot establish a business conversion.',
  },
  conversion_rate: {
    key: 'conversion_rate',
    label: 'Consented Conversion Rate (CR)',
    grain: 'Calculated ratio',
    formula: '(Distinct converted consent subjects / Distinct landing consent subjects) * 100',
    source: 'Aggregated analytics stream',
    definition: 'Percentage of consented visitors who completed the specified goal.',
    caveats: [
      'Calculated over consented sessions only; unconsented visitors are excluded from both numerator and denominator.',
    ],
    uncertaintyDisclosure:
      'Descriptive same-subject linkage, not evidence of causation or cross-device identity.',
  },
  experiment_exposures: {
    key: 'experiment_exposures',
    label: 'Experiment Variant Exposures',
    grain: 'Raw event (experiment-events & analytics-events)',
    formula: 'COUNT(analytics_events WHERE eventType = "experiment_exposure")',
    source: 'PublicExperiment component render beacon',
    definition: 'Unique verified visitor encounters with a specific experiment variant.',
    caveats: [
      'Deduped per assignment key; repeat pageviews within the same session do not inflate exposures.',
      'Unconsented visitors receive default control without recording an exposure event.',
    ],
    uncertaintyDisclosure:
      'Zero exposure telemetry recorded for privacy-shielded or unconsented traffic.',
  },
  practical_effect: {
    key: 'practical_effect',
    label: 'Practical Effect (Lift)',
    grain: 'Statistical delta',
    formula: 'Treatment CR - Control CR',
    source: 'Variant analysis formula',
    definition:
      'Absolute difference in conversion rate between the treatment variant and the control baseline.',
    caveats: [
      'Must be interpreted in conjunction with sample size and 95% confidence bounds.',
      'Early stopping on small sample sizes (< 100) produces false positive results.',
    ],
    uncertaintyDisclosure:
      'Tiny samples (< 100 per variant) are explicitly flagged with insufficient evidence warnings.',
  },
  financial_gross: {
    key: 'financial_gross',
    label: 'Currency-Separated Gross Volume',
    grain: 'Canonical order created within selected window',
    formula: 'SUM(orders.amountMinor WHERE paid state AND receipt) GROUP BY currency',
    source: 'Canonical orders and settled payment records',
    definition:
      'Gross presentment value of paid, fulfilling or fulfilled receipted orders; refunded orders excluded.',
    caveats: [
      'Never merged across distinct currencies without explicit historical exchange rates.',
      'Reported in minor units (e.g., cents, pence) to prevent floating point inaccuracies.',
    ],
    uncertaintyDisclosure:
      'Provider payout, fees and net settlement unknown; snapshots never added to canonical orders.',
  },
  overlay_events: {
    key: 'overlay_events',
    label: 'Overlay Opens & Closes',
    grain: 'Raw event (analytics-events)',
    formula:
      'COUNT(analytics_events WHERE eventType IN ("overlay_open", "overlay_close") AND consentBasis = "analytics-consent")',
    source:
      'First-party client beacon (/api/analytics/collect) forwarded by the consent-gated ConsentManager',
    definition:
      'Actual overlay opens and closes executed by the public interaction runtime, keyed by the target block id. A frequency-cap-suppressed open records nothing; a close records only when an open overlay closed.',
    caveats: [
      'Client observations, never conversions: they open and advance goal funnels but cannot close one.',
      'Recorded only for visitors with current analytics consent; the runtime itself holds no consent state.',
    ],
    uncertaintyDisclosure:
      'Unconsented visitors open overlays too; those opens are unmeasured by design, not estimated.',
  },
  api_deliveries: {
    key: 'api_deliveries',
    label: 'API Deliveries',
    grain: 'External post (operational delivery record)',
    formula:
      'COUNT(external_posts WHERE deliveryMethod = "provider-api") per campaign, reached through variant → draft → campaign',
    source: 'Social queue/delivery records (operational telemetry, not visitor analytics)',
    definition:
      'Unique provider-confirmed outbound publications. Operator-reported manual handoffs are counted separately as assisted deliveries, never merged into this figure.',
    caveats: [
      'Delivery telemetry is operational data; it is not consent-gated and carries no visitor identity.',
      'A delivery whose variant → draft → campaign chain is broken is reported as unlinked, never guessed.',
    ],
    uncertaintyDisclosure:
      'Counts the deliveries the system itself recorded. Provider-side reach or impressions are a different, separately-sourced quantity and are never inferred from deliveries.',
  },
  measured_arrivals: {
    key: 'measured_arrivals',
    label: 'Measured Arrivals',
    grain: 'Raw event (analytics-events)',
    formula:
      'COUNT(page_view WHERE utm_campaign names a campaign key this site owns), grouped by campaign/source/content; distinct subjects counted separately',
    source: 'First-party collect path with ACQ-01C tagged destinations',
    definition:
      'Consented page-view landings carrying a campaign key, excluding bots/prefetch (collect already refuses them). The measurement unit is the landing event; distinct consent subjects are reported alongside, never conflated.',
    caveats: [
      'Arrivals without a campaign key are reported as untagged/direct, never reassigned.',
      'Provider impressions/clicks are not arrivals and are never mixed into this metric.',
    ],
    uncertaintyDisclosure:
      'Unconsented arrivals are unmeasured by design. Bio-hub and related-video placements resolve more weakly than direct links; post-level causal attribution is not claimed where the touch chain is absent.',
  },
  confirmed_joins: {
    key: 'confirmed_joins',
    label: 'Confirmed Joins & Subscribers',
    grain: 'Trusted outcome event reconciled against canonical record',
    formula:
      'COUNT(DISTINCT canonicalOutcomeId FROM trusted signup outcomes verified against members (joins) or subscribers (newsletter confirmations))',
    source:
      'recordBrowserOutcome at magic-link completion (members) and double opt-in confirmation (subscribers)',
    definition:
      'Distinct new verified members (joins) and confirmed newsletter subscribers, each backed by the canonical record. Existing members are counted separately from new joins; the two sources are never merged into one figure.',
    caveats: [
      'Pending-approval registrations are not joins until approved and completed.',
      'Emitted only when the visitor holds current analytics consent; unconsented joins are unmeasured, not zero.',
    ],
    uncertaintyDisclosure:
      'A trusted event whose canonical record cannot be found counts nothing. Client-side signup claims are never accepted.',
  },
  join_conversion: {
    key: 'join_conversion',
    label: 'Join Conversion',
    grain: 'Calculated ratio (matched cohort)',
    formula:
      'Attributed joins (last-non-direct) / distinct arrival subjects for the same campaign; null when the denominator is zero',
    source: 'ACQ-01F acquisition attribution over the operator report event set',
    definition:
      'The share of a campaign\u2019s measured arrival subjects who became confirmed joins credited to that campaign within the 30-day lookback. Numerator and denominator describe the same matched cohort.',
    caveats: [
      'Not a rate over all traffic: unconsented and untagged journeys are outside both sides of the ratio.',
      'If the numerator cannot be matched to the cohort, the rate is suppressed rather than estimated.',
    ],
    uncertaintyDisclosure:
      'Descriptive attribution over consented first-party paths, not proof of causation and not cross-device identity.',
  },
  activation_7d: {
    key: 'activation_7d',
    label: 'Activation (7 days)',
    grain: 'Cohort of confirmed joins (consent subjects)',
    formula:
      'Joins with a trusted form/payment/registration outcome within 7 days of joining / joins at least 7 days old',
    source: 'ACQ-01F cohort computation over trusted outcome events',
    definition:
      'New members who completed a predeclared meaningful action within 7 days of joining. Only matured cohorts enter the rate.',
    caveats: [
      'Immature joins are reported as immature, never as failures.',
      'Automated notifications and mere logins are not activation activity.',
    ],
    uncertaintyDisclosure:
      'Cohorts are consent subjects, not people; a member active without analytics consent is unmeasured.',
  },
  retention_d7_d30: {
    key: 'retention_d7_d30',
    label: 'D7 / D30 Retention',
    grain: 'Cohort of confirmed joins (consent subjects), window-based',
    formula:
      'Joins with any return activity in [join+N-1d, join+N+1d) / joins at least N+1 days old, for N in {7, 30}',
    source: 'ACQ-01F cohort computation over retained first-party events',
    definition:
      'Window-based return activity around day 7 and day 30 after joining, over matured cohorts only. The window basis is stated wherever the figure appears.',
    caveats: [
      'Raw events purge at 90 days; D30 is the deepest retention this evidence can honestly support.',
      'Return activity is any retained consented event by the same subject, including a page view.',
    ],
    uncertaintyDisclosure:
      'Subjects are site-scoped consent hashes; the same person on another browser is another subject.',
  },
  referral_joins: {
    key: 'referral_joins',
    label: 'Referral Joins',
    grain: 'Canonical ledger row (member-invite-joins)',
    formula: 'COUNT(member_invite_joins in window) for invites belonging to the site',
    source: 'ACQ-01E invite ledger, written only at confirmed new-member registration',
    definition:
      'Deduplicated verified joins attributed to an authorized member invite, per the ledger\u2019s (invite, member) uniqueness. Share-sheet completions and visits are not referral joins.',
    caveats: [
      'Invites carry no campaign key, so referral joins are a site-level figure and never folded into a campaign funnel.',
      'Self-invites never count; pending approvals count only when the join completes.',
    ],
    uncertaintyDisclosure:
      'The ledger is a canonical business record; it measures recorded invite joins exactly and says nothing about unrecorded word of mouth.',
  },
  cost_per_acquired_member: {
    key: 'cost_per_acquired_member',
    label: 'Cost per Acquired / Activated Member',
    grain: 'Calculated ratio (requires verified campaign cost)',
    formula: 'Attributable verified campaign spend / matched confirmed (or activated) joins',
    source: 'Unavailable until a campaign-linked verified cost record exists',
    definition:
      'Reported only where complete operator-supplied or provider-verified cost exists for the campaign. Otherwise the metric is unavailable — never zero, never estimated.',
    caveats: [
      'social-api-spend records per-action API spend, not campaign acquisition cost; dividing it by joins would fabricate a figure.',
    ],
    uncertaintyDisclosure:
      'Unavailable is the truthful value today; the acquisition report states why wherever the metric would appear.',
  },
  goal_funnels: {
    key: 'goal_funnels',
    label: 'Owner-Defined Goal Funnels',
    grain: 'Ordered steps per consent subject (analytics-events + analytics-goals)',
    formula:
      'Per subject, step k reached only by an event at/after the step k-1 event; step rate = reached(k) / reached(k-1)',
    source:
      'Goal definitions from analytics-goals evaluated over the operator report verified event set',
    definition:
      'Owner-defined ordered funnels (for example page view → overlay open → form submit) with each step denominator stated as the subjects who reached the previous step.',
    caveats: [
      'Canonical steps (form submit, payment completed) count only trusted events verified against the canonical record in the window — the operator report rule.',
      'Subjects are site-scoped consent hashes, not people; events without a subject hash are reported as unlinked, never attributed.',
    ],
    uncertaintyDisclosure:
      'Consented, retained traffic only. A funnel describes the measured journey; it does not estimate the unmeasured one.',
  },
}
