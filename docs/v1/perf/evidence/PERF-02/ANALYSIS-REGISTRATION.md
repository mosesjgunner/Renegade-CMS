# PERF-02 — Analysis: static domain registration, gating, ordering, recount

Status: DRAFT analysis (Worker A, analysis only).
Candidate: `76a47a3cddc552a3a77c746e7fc3cb036fea8954`.
Machine-readable snapshot: `registration-snapshot.json` in this directory
(full ordered lists for both profiles).

## 1. How registration actually works (tree, not plan)

- `src/modules/payload-domains.ts` — `payloadDomains(config)` returns 15
  domain definitions in a fixed order (operations, identity, core,
  integrations, editorial, releases, media, social, network, audience,
  analytics, experiences, quality, commerce, monetization);
  `registeredPayloadDomains(config)` composes them via
  `composePayloadDomains` (`src/modules/core/payload-domains.ts`) and then
  **re-segments the collection order** (identity split around core/
  integrations, editorial split around releases/media) "to preserve the
  established collection order" — ordering is declarative in effect but
  expressed as imperative slice arithmetic in this one function.
- `src/modules/module-registry.ts` — `OPTIONAL_MODULES` (18 modules) claims
  slugs; anything unclaimed is FLOOR by derivation. `parseEnabledModules`
  reads **`RENEGADE_MODULES`** (confirmed as the profile switch): unset/
  empty = Lean floor, `all` = every module, or a comma list.
  `gatePayloadRegistrations` filters the already-composed full lists —
  order-preserving (verified: the Lean collection list is an exact
  subsequence of the full list) — prunes relationship fields pointing at
  gated-off collections, and sets `lockDocuments: false` on optional-module
  collections (the PostgreSQL 100-argument guard).
- `src/payload.config.ts` — composes full registrations, gates them, then
  `buildConfig`. Job tasks in the built config are
  `[...domainRegistrations.tasks, ...optionalPublicExportTasks()]`;
  `optionalPublicExportTasks()` (`src/modules/provenance/ipfs/task.ts`)
  returns `[]` unless a local IPFS endpoint **and**
  `RENEGADE_IPFS_NODE_ID` are set — under the measurement env it returned
  `[]`, so the config task list equals the gated domain task list.
  Registration is fully static/synchronous: every domain registrar is
  imported unconditionally at module load; gating is a post-composition
  filter, never an import gate (see §4 for the cost consequence).

## 2. Ordered registration lists (executed, not hand-derived)

Method: **execution.** A standalone tsx script (`/tmp/perf02/reg.mts`)
imported `loadConfig`, `registeredPayloadDomains`,
`gatePayloadRegistrations`, `parseEnabledModules` and printed the composed
and gated lists, run under
`python3 ~/workspace/with-env.py ~/workspace/18b-mig.env`. Composition is
pure config-object construction — **no DB connection was made or needed**
(it succeeded while PostgreSQL was not installed on this boot). The full
ordered lists are in `registration-snapshot.json`.

Counts:

| Profile                                  | Collections | Globals | Job tasks |
| ---------------------------------------- | ----------- | ------- | --------- |
| Full composition (pre-gate)              | 246         | 2       | 47        |
| **Lean** (`RENEGADE_MODULES` unset)      | **77**      | **1**   | **25**    |
| **All-modules** (`RENEGADE_MODULES=all`) | **246**     | **2**   | **47**    |

Floor/optional split (programmatic recount): **77 floor collections**,
**169 optional collections** (claimed by the 18 optional modules),
1 optional global, 22 optional tasks. All-modules gated output is exactly
the full composition (`full == gated` for `all`).

Parity difference (all-modules minus Lean) = exactly the optional set:

- Collections: the 169 optional slugs (full sorted list in
  `registration-snapshot.json → parityDifference.collections`).
- Globals: exactly 1 — `network-settings` (module `network`); Lean keeps
  only `site-settings`.
- Tasks: exactly 22 — `analytics-retention-cleanup`,
  `audience-email-delivery`, `audience-newsletter-dispatch`,
  `audience-telecom-delivery`, `audience-telecom-dispatch`,
  `commerce-abandon-checkouts`, `commerce-process-payment-event`,
  `commerce-reconcile-payments`, `commerce-reconcile-referrals`,
  `commerce-reconcile-subscriptions`, `content-release-execute`,
  `media-import`, `media-render`, `media-transcribe`, `media-tts`,
  `media-usage-reconcile`, `network-delivery`, `quality-scan`,
  `renegade-delivery`, `social-publish`, `video-process`,
  `webhook-delivery-dispatch`.
- Nothing is in Lean that is absent from all-modules (Lean ⊆ all, verified).

Declarative-ordering evaluation: the composed order is deterministic and
fully reproducible from the two source functions above; a golden snapshot
of it now exists (`registration-snapshot.json`) for Worker B to pin as a
test fixture. No ordering instability was observed across 8 executions.

## 3. The three-slug caveat — SETTLED

PERF-00's caveat: `market-sellers`, `renegade-deliveries`,
`extension-records` were not in the generated-types enumeration. Programmatic
recount at this HEAD, three independent sources:

| Slug                  | Registered collection?                                 | Owner module (profile)                          | In `src/payload-types.ts`?             |
| --------------------- | ------------------------------------------------------ | ----------------------------------------------- | -------------------------------------- |
| `market-sellers`      | **Yes** (full composition, position in commerce block) | `commerce` — all-modules only, **not Lean**     | **Absent** (0 occurrences in the file) |
| `renegade-deliveries` | **Yes**                                                | `network` — all-modules only, **not Lean**      | **Absent** (0 occurrences)             |
| `extension-records`   | **Yes**                                                | `integrations` — all-modules only, **not Lean** | **Absent** (0 occurrences)             |

So (a) all three are real registered collections, (b) all three are
optional-module collections present only in the all-modules profile,
(c) all three are absent from the generated types.

**The discrepancy is wider than the caveat.** Diffing the executed full
registration list against the `Config.collections` enumeration in
`src/payload-types.ts` (244 entries incl. Payload's 5 internal
`payload-*` collections):

- **7 registered collections are missing from payload-types:**
  `extension-records`, `market-catalog-submissions`, `market-fees`,
  `market-listings`, `market-sellers`, `renegade-deliveries`,
  `renegade-id-trusted-issuers` (the last is a FLOOR collection —
  `src/collections/RenegadeIdTrust.ts` — so the staleness touches the
  floor too, not only optional modules).
- Everything else matches: the only types-enumeration entries not in the
  executed registrations are Payload's own internal collections
  (`payload-jobs`, `payload-kv`, `payload-locked-documents`,
  `payload-migrations`, `payload-preferences`), which Payload adds itself.
- Tasks show the same staleness in miniature: registered tasks
  `analytics-rollup-aggregation` and `renegade-delivery` have no entry in
  the generated `Config.jobs.tasks` enumeration.
- Globals match exactly (`site-settings`, `network-settings`; the types
  file additionally lists Payload's internal `payload-jobs-stats`).

Why: `src/payload-types.ts` is a checked-in generated artifact, regenerated
only by the explicit `npm run generate:types` (which forces
`RENEGADE_MODULES=all`); `typescript.autoGenerate` is `false` in
`src/payload.config.ts`. Its last regeneration in git history is commit
`e3a7104` (RC4-13). The market family (RC4-10), the renegade-delivery
network work and the Renegade ID trust collection landed in registrations
after that generation and the file was never regenerated. This is a
stale-generated-artifact finding, not a registry defect: the registry
itself is self-validating (`assertManifestMatchesRegistrations` throws if
a manifest slug is not registered — and it passed during execution).
Consequence is limited to TypeScript typings (those collections have no
generated types); runtime registration is correct in both profiles.

## 4. Import / initialization cost — measured

What was measured: wall time, inside a fresh `tsx` process per sample, to
(1) import `src/modules/core/config.ts`, (2) import
`src/modules/payload-domains.ts` (which transitively imports all 15 domain
registrars and everything they import), (3) run `loadConfig()`,
(4) compose the full registrations, (5) gate them per profile. Env via
`with-env.py 18b-mig.env`. No DB connection, no Payload `buildConfig`, no
Next.js startup — those are explicitly **not** what was measured.

| Sample  | Profile | Import payload-domains (cum. ms) | Compose (ms) | Gate (ms) | Total to gated (ms) |
| ------- | ------- | -------------------------------- | ------------ | --------- | ------------------- |
| initial | lean    | 13,185                           | 1.1          | 1.6       | 13,196              |
| initial | all     | 5,164                            | 1.3          | 4.2       | 5,173               |
| 1       | lean    | 6,284                            | 1.1          | 1.9       | 6,291               |
| 1       | all     | 9,115                            | 2.2          | 6.6       | 9,130               |
| 2       | lean    | 6,724                            | 1.3          | 1.7       | 6,731               |
| 2       | all     | 6,581                            | 0.9          | 2.5       | 6,588               |
| 3       | lean    | 6,306                            | 1.2          | 2.0       | 6,314               |
| 3       | all     | 5,393                            | 0.9          | 2.3       | 5,399               |

Findings:

- Cost is **all import, no composition**: importing the domain module
  graph is 5.4–13.2 s under tsx (transpile-on-the-fly; absolute numbers
  are a tsx artifact and must not be quoted as production startup time),
  while composition is ~1–2 ms and gating ~2–7 ms.
- **Lean and all-modules costs are indistinguishable** (ranges overlap
  completely; differences track process/cache warmth, not profile). This
  is structural, not noise: the profile switch is applied _after_ every
  domain module has been imported and composed, so disabling modules
  saves zero import/init cost today. Any lazy/separated-registration
  experiment would be optimizing the import graph, and this measurement
  is its "before" picture, per the plan's requirement to measure first.
- Static proxy corroboration: both profiles import the same 15 domain
  registrars and the same transitive module graph; the profiles differ
  only in the filtered output lists (77 vs 246 collections).

Hypothesis (labelled, unmeasured): in a production Next.js build the same
structural fact holds (static imports in `payload.config.ts`), but the
absolute import cost will differ by orders of magnitude; verifying that
needs the build leg, which this lane does not run.

## 5. Plan-vs-tree discrepancies (registration scope)

- Plan says "Lean + Standard registration parity": the tree's profiles are
  **Lean (floor) vs all-modules** — there is no distinct "Standard"
  registration profile in the registry; `RENEGADE_MODULES` accepts any
  subset, so "Standard" would be one unnamed subset. Parity here is
  reported as Lean vs all-modules.
- The generated-types parity the plan assumes does not currently hold
  (§3): 7 collections + 2 tasks registered but absent from
  `src/payload-types.ts`.
