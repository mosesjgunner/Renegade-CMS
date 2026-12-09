# PERF-03 — Inventory (Worker A, analysis only)

Base: `70f451f` on branch `v1-perf-03-type-refinement`, clean tree. Measured 2026-12-09.
Scope for all counts below: authored `src/**/*.ts(x)` — **1,344 files, 312,629 lines** —
excluding `src/**/migrations/**`, the generated `src/payload-types.ts`, and `src/app/(payload)/admin/importMap.js`
(the find was TS/TSX-only, so the JS importMap is excluded by construction).

## 1. Largest authored files (lines, `find … | xargs wc -l | sort -rn`)

| Lines | File                                               |
| ----: | -------------------------------------------------- |
| 3,677 | src/modules/public/discovery.ts                    |
| 2,853 | src/modules/community/service.ts                   |
| 2,527 | src/modules/admin/AudienceCommandCenter.tsx        |
| 2,428 | src/collections/Publishing.ts                      |
| 2,408 | src/modules/admin/ReleaseCenter.tsx                |
| 2,318 | src/modules/media/workflow.ts                      |
| 2,256 | src/modules/admin/SocialCommandCenter.tsx          |
| 2,088 | src/modules/audience/service.ts                    |
| 2,078 | src/collections/MediaPublishing.ts                 |
| 2,072 | src/modules/admin/EmailComposer.tsx                |
| 1,874 | src/modules/admin/MediaCommandCenter.tsx           |
| 1,777 | src/modules/editorial/persistence.ts               |
| 1,651 | src/app/(frontend)/api/admin/integrations/route.ts |
| 1,639 | src/collections/Commerce.ts                        |
| 1,635 | src/modules/extensions/ConnectionsCenter.tsx       |
| 1,584 | src/modules/public/schema.ts                       |
| 1,551 | src/modules/admin/EditorialWorkflowCenter.tsx      |
| 1,505 | src/modules/podcast-studio/render/render.ts        |
| 1,503 | src/modules/identity/member-identity.ts            |
| 1,431 | src/modules/starters/service.ts                    |
| 1,392 | src/modules/public/sitemap-projection.ts           |
| 1,391 | src/app/(frontend)/setup/setup-form.tsx            |
| 1,382 | src/modules/creator-studio/MediaEditWorkspace.tsx  |
| 1,364 | src/modules/presentation/composition.ts            |
| 1,322 | src/modules/operations/installation.ts             |

## 2. Complexity proxy (honest proxy, NOT a formal metric)

Method: per file, count (a) exported declarations (`export function|const|class|interface|type|enum`)
and (b) branch-keyword occurrences (`if`, `else if`, `for`, `while`, `case`, `catch`, `&&`, `||`, ternary `?`)
via regex over raw text. This is a _density signal only_: it counts keywords in comments/strings too,
does not parse the AST, and `?` also matches optional chaining / optional properties. Use it to rank, not to grade.

|   Lines | Exports | Branch-kw | Branch/100 lines | File                                               |
| ------: | ------: | --------: | ---------------: | -------------------------------------------------- |
| 3,678\* |      39 |       195 |              5.3 | src/modules/public/discovery.ts                    |
| 2,854\* |      29 |       219 |              7.7 | src/modules/community/service.ts                   |
| 2,528\* |       0 |        31 |              1.2 | src/modules/admin/AudienceCommandCenter.tsx        |
| 2,429\* |      25 |        57 |              2.3 | src/collections/Publishing.ts                      |
| 2,409\* |       0 |        22 |              0.9 | src/modules/admin/ReleaseCenter.tsx                |
| 2,319\* |      34 |       233 |             10.0 | src/modules/media/workflow.ts                      |
| 2,257\* |       1 |        65 |              2.9 | src/modules/admin/SocialCommandCenter.tsx          |
| 2,089\* |      28 |       163 |              7.8 | src/modules/audience/service.ts                    |
| 2,079\* |      32 |        81 |              3.9 | src/collections/MediaPublishing.ts                 |
| 2,073\* |       0 |        57 |              2.7 | src/modules/admin/EmailComposer.tsx                |
| 1,875\* |       1 |        24 |              1.3 | src/modules/admin/MediaCommandCenter.tsx           |
| 1,778\* |      27 |        84 |              4.7 | src/modules/editorial/persistence.ts               |
| 1,652\* |       4 |       129 |              7.8 | src/app/(frontend)/api/admin/integrations/route.ts |
| 1,640\* |      30 |        58 |              3.5 | src/collections/Commerce.ts                        |
| 1,636\* |       4 |        36 |              2.2 | src/modules/extensions/ConnectionsCenter.tsx       |
| 1,585\* |      50 |       138 |              8.7 | src/modules/public/schema.ts                       |
| 1,552\* |       0 |        32 |              2.1 | src/modules/admin/EditorialWorkflowCenter.tsx      |
| 1,506\* |      33 |       134 |              8.9 | src/modules/podcast-studio/render/render.ts        |
| 1,504\* |      53 |        88 |              5.9 | src/modules/identity/member-identity.ts            |
| 1,432\* |      10 |        98 |              6.8 | src/modules/starters/service.ts                    |
| 1,393\* |       2 |       146 |             10.5 | src/modules/public/sitemap-projection.ts           |
| 1,392\* |       1 |        47 |              3.4 | src/app/(frontend)/setup/setup-form.tsx            |
| 1,383\* |       1 |        42 |              3.0 | src/modules/creator-studio/MediaEditWorkspace.tsx  |
| 1,365\* |      23 |        87 |              6.4 | src/modules/presentation/composition.ts            |
| 1,323\* |      15 |        86 |              6.5 | src/modules/operations/installation.ts             |

\*Line counts in this table come from the Python scan (includes the trailing line); they differ from `wc -l` by ≤1.
Reading: the big admin `.tsx` command centers are large but branch-poor (mostly JSX) — low refinement risk per line.
The dense authored logic is `media/workflow.ts`, `public/sitemap-projection.ts`, `podcast-studio/render/render.ts`,
`public/schema.ts`, `audience/service.ts`, `community/service.ts`, and the integrations route.

## 3. Unsafe-type surface (authored src, same scope)

Regex counts over raw text (no AST). `as`-assertion total uses `\bas [A-Z<[(]` (capitalised/generic targets —
a defensible proxy for type assertions; it misses lowercase-primitive assertions like `as string` and will
occasionally catch a non-assertion capitalised word after "as" in prose/comments, so treat as ±few %).
The raw `\s+as\s+` count (7,549) is **not** used as the assertion total — it is dominated by import aliases and prose.

| Category                                                                |     Total | Top files                                                                                                                                                                                                                              |
| ----------------------------------------------------------------------- | --------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `as any`                                                                |   **521** | integrations/route.ts 97; starters/service.ts 21; podcast-studio/portability.ts 19; api/admin/social/drafts/route.ts 18; api/v1/[...segments]/route.ts 18; community/service.ts 15                                                     |
| `as unknown as`                                                         |   **642** | media/workflow.ts 37; community/service.ts 35; presentation/composition.ts 35; media/variants.ts 17; quality/service.ts 16; collections/Publishing.ts 14                                                                               |
| Other `as X` assertions (proxy above; includes `as unknown as` targets) | **2,248** | audience/service.ts 61; media/workflow.ts 57; collections/Publishing.ts 56; community/service.ts 47; presentation/composition.ts 41; public/sitemap-projection.ts 39                                                                   |
| `@ts-ignore`                                                            |     **0** | —                                                                                                                                                                                                                                      |
| `@ts-expect-error`                                                      |     **0** | —                                                                                                                                                                                                                                      |
| `@ts-nocheck`                                                           |     **0** | —                                                                                                                                                                                                                                      |
| `eslint-disable` occurrences                                            |   **180** | podcasts/[slug]/page.tsx 3; social/credential-scan.ts 3; graphics-studio/page.tsx 2; podcasts/episodes/[slug]/page.tsx 2; admin/EmailComposer.tsx 2; creator-studio/MediaEditWorkspace.tsx 2 (long tail of 1s; no single hotspot file) |
| Non-null `!.` heuristic                                                 |   **113** | calendar/timezone.ts 18; podcast-studio/control/action-map.ts 8; api/admin/workflow/revisions/route.ts 5; admin/ThemeCenter.tsx 4; commerce/CartView.tsx 4                                                                             |
| Explicit `: any`                                                        |   **732** | commerce/fulfillment-mapping.ts 36; commerce/tasks.ts 24; social/tasks.ts 22; podcast-studio/guests/service.ts 21; api/commerce/checkout/initiate/route.ts 20; podcast-studio/live/live-service.ts 18; marketplace/service.ts 17       |
| `<any>` generic                                                         |    **61** | podcast-studio/production.ts 16; podcast-studio/live/live-service.ts 6; commerce/donation-ingestion.ts 5; marketplace/service.ts 4; podcast-studio/promotion.ts 4                                                                      |

Non-null heuristic regex: `[A-Za-z0-9_)\]]\!.` — a word/paren/bracket char, then `!`, then `.`.
False-positive risk: low-to-moderate — it can catch `x != .`-style comparisons written without spaces and
logical-not followed by member access in unusual formatting; it misses `!` at end-of-line and `!` before `[` or `(`.
Also notable (not a requested category, observed during F-1 work): `as never` is used as a Payload-call escape
hatch — e.g. media/workflow.ts alone has 84 occurrences; worth a future count if the lane wants the full escape-hatch picture.

Clean spots worth stating: **zero** `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` in authored src — the
suppression-comment surface is already at zero and should stay there.

## 4. Duplication candidates

Method: normalised-line scan (strip whitespace; drop lines <40 chars, imports, comments, bare braces).
565 distinct normalised lines repeat ≥5 times; 100 distinct normalised 5-line blocks repeat ≥3 times.
Honest assessment: the signal is **mostly framework boilerplate, not copy-paste defects** — the top repeats are
idiomatic Payload route-handler openings, repeated identically _by design_ across route files:

- `const payload = await getPayload({ config })` — 481× across 357 files
- `export async function POST(request: Request) {` — 189×; `GET` — 145×
- `const auth = await payload.auth({ headers: request.headers })` — 137× / 98 files
- `const actor = await resolveCommunityActor(payload, request.headers, siteId)` — 51× / 33 files
- `const body = (await request.json().catch(() => ({}))) as Record<string, unknown>` — 34× / 31 files
- Staff-access 403 returns — ~30× each in two wordings

The 5-line-block repeats cluster in community API routes (bookmarks/conversations/feature-settings/feed share an
11×-repeated block) and member-auth routes (9×). That is a _shared-helper extraction opportunity_ (route preamble:
getPayload + auth + site/actor resolution), not evidence of divergent copies. No divergent-copy duplication
(same logic, different wording) can be detected with this cheap method — that would need AST/token-based clone
detection (e.g. jscpd), which was out of scope for this analysis pass. Recommendation: do **not** file duplication
debt from this scan beyond the community/member-auth route-preamble helper candidate.

## 5. Change-frequency signal (git churn) — with a caveat

**Caveat:** this worktree's git object store is incomplete — `git log --follow` traverses until a missing parent
object (`fb8c9d7…`, "Failed to traverse parents of commit 6c31cc1…") and stops. The counts below are therefore
**lower bounds over the reachable portion of history**, comparable to each other only roughly. Do not quote them
as full-history churn.

| Commits touching (lower bound) | File                                                                |
| -----------------------------: | ------------------------------------------------------------------- |
|                             32 | src/collections/Publishing.ts                                       |
|                             12 | src/modules/audience/service.ts                                     |
|                             11 | src/modules/public/discovery.ts                                     |
|                             10 | src/modules/media/workflow.ts                                       |
|                             10 | src/modules/community/service.ts                                    |
|                             10 | src/modules/commerce/tasks.ts                                       |
|                             10 | src/app/(frontend)/api/admin/integrations/route.ts                  |
|                              7 | src/modules/identity/member-identity.ts                             |
|                              5 | src/modules/starters/service.ts                                     |
|                              5 | src/modules/commerce/payment-provider.ts                            |
|                              3 | src/modules/presentation/composition.ts                             |
|                              2 | src/modules/podcast-studio/portability.ts                           |
|                              1 | src/modules/marketplace/service.ts                                  |
|                              1 | src/modules/commerce/fulfillment-mapping.ts                         |
|                              0 | src/modules/calendar/timezone.ts (added at/near the reachable head) |

Security-sensitive surfaces among the large/unsafe files: integrations route (third-party credentials/connections),
commerce payment-provider + checkout initiate route (payments), identity/member-identity (auth),
marketplace/service (fees/money), social/credential-scan (secrets; also an eslint-disable hotspot).

## 6. Ranked refinement candidates (small, behavior-preserving only)

1. **src/modules/calendar/timezone.ts (194 lines) — 18 non-null `!.` in one small file.**
   Smallest blast radius on the board; replace with explicit undefined checks / narrowing. Self-contained, easily unit-testable.
2. **src/modules/commerce/fulfillment-mapping.ts (415 lines) — 36 `: any`, churn 1 (stable).**
   A mapping module is the ideal typed-DTO candidate: inputs/outputs are shapes, not behavior. Low churn = low regression risk.
3. **src/modules/podcast-studio/production.ts — 16 `<any>` generics (of 61 repo-wide).**
   Concentrated in one file; typing the generic payloads is mechanical and behavior-preserving.
4. **src/modules/marketplace/service.ts (530 lines) — 17 `: any` + 4 `<any>`, security-sensitive (market fees/money), churn 1.**
   Small file, money-adjacent: typed fee/listing shapes pay off disproportionately. (Its collection calls already avoid `as any`.)
5. **src/modules/commerce/tasks.ts + src/modules/social/tasks.ts — 24 + 22 `: any`.**
   Task payload shapes are contract-like; typing them is local. commerce/tasks also has churn 10, so do it in a quiet window.
6. **Community / member-auth route preamble extraction** (duplication §4) — one shared helper for
   getPayload+auth+actor resolution across ~33 community route files. Behavior-preserving if the helper is a pure lift.

**Documented-debt-only (do NOT attempt as small refinements):**

- `src/app/(frontend)/api/admin/integrations/route.ts` — 97 `as any` in 1,651 lines, security-sensitive, churn 10.
  Needs its own pass with integration tests, not a cleanup drive-by.
- `src/modules/media/workflow.ts` — 37 `as unknown as` + 84 `as never`, branch density 10.0/100, churn 10. Big, hot, dense.
- `src/modules/community/service.ts` (2,853 lines, 35 `as unknown as`) and `src/collections/Publishing.ts`
  (2,428 lines, churn 32 — the hottest large file): split/typing work here is a program, not a refinement.
- The big admin command-center `.tsx` files (2,400–2,500 lines each) are branch-poor JSX: size alone is not a
  type-safety problem; leave until a UI pass wants them.
