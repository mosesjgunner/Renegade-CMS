# V1-HARD-05 — Application and integration attack surface — RESULT

## Verdict

HARD-05 is **complete on its scoped surface**. The lane inventoried
every input trust boundary the plan names (REST/GraphQL, forms,
webhooks in and out, uploads, theme packages, import manifests, rich
text, URLs/outbound fetch, redirect rules, feeds, federation, proxy
headers) and verified each against the code on the base candidate.
One P2 was routed to this lane by HARD-00 (HF-01) and is **fixed**;
the lane's own sweep found five further P3 gaps, all **fixed**; the
webhook-authenticity control row (HC-15) was swept end to end and is
**confirmed sound** with no code change. No P0/P1 findings exist on
this surface. One P3 from HARD-04's analysis (F-5, agent tool-input
validation) was assessed and is **recorded, not fixed here** — it
belongs to HARD-04's dispatch-governance set (reasoning in
`SCOPE.md`). One open check (GraphQL depth/complexity limits) is
recorded without a finding.

- Base candidate: GitHub main `3c95155` (Merge PR #232; main had
  moved past the RC4-era bases because sibling lanes and the dots'
  PRs #227–#232 landed first — all HARD-05 evidence is against
  `3c95155`).
- Branch: `v1-hard-05-attack-surface`. One local commit; **not
  pushed** (pushes happen only on the owner's word; merges are the
  owner's).
- Method: analysis pass first (Worker A — `SCOPE.md` +
  `BASELINE.md`, every inherited claim verified against code with
  file:line evidence), then implementation (Worker B) with a
  negative test per fix and a pre-fix-failure demonstration for the
  three boundary fixes, then the coordinator's own gauntlet on the
  final tree.

## Closure per item

### HF-01 (P2, from HARD-00) — spoofable rate-limiter key — FIXED

The community-directory route keyed its limiter on the raw first
`x-forwarded-for` entry — client-controlled on any install that has
not declared a trusted proxy, so one sender could rotate fake IPs to
dodge throttling or burn a victim's quota by naming their address.
It was the **only live remainder** of the RC4-07 Y-1 pattern in
`src/` (whole-tree sweep in `BASELINE.md` §1; `x-real-ip` has zero
uses; the forms, magic-link, passkey and ActivityPub-inbox surfaces
were already converted). The route now derives its key with
`audienceClientKey(request.headers)` — the installation's declared
proxy posture decides: a shared fail-closed `'unknown'` bucket in
direct mode, the `TRUSTED_PROXY_HOPS` entry from the chain end in
trusted mode. Proof: `tests/unit/hard05-directory-rate-limit-key.test.ts`
— in direct mode 121 requests with rotating spoofed XFF values share
one bucket and the 121st is refused 429; in trusted mode the
proxy-observed last entry is the key. With only the route change
reverted, the same file fails 2 tests.

### HC-15 — webhook authenticity — CONFIRMED, no change needed

Every inbound receiver was enumerated and read (commerce, commerce
POD, email, Postmark, telecom Twilio/httpSMS, ActivityPub inbox,
localization, generic integrations, extension connections,
external-video callback, affiliate conversions): all HMAC
comparisons are constant-time, all fail closed when unconfigured
(telecom returns 503 before parsing), and replay dedupe exists on
the commerce, ActivityPub and email paths. HARD-02's HF-10 fix was
verified present on this tree (localization verifier hashes both
sides into `timingSafeEqual`; the rotate route returns
`publicSubscription()` with secrets stripped). No social inbound
webhook receiver exists. Detail: `BASELINE.md` §2.

### F-2 (P3) — open-media download bypassed the SSRF boundary — FIXED

`fetchOpenMediaBytes` downloaded provider-supplied result URLs with
a local hand-rolled fetch loop: no DNS check, no private-destination
refusal, redirects re-validated by nothing. It now goes through the
shared `safeFetch` (`core/external-boundary.ts`) — DNS resolution
with every resolved address checked, socket pinned to the checked
addresses, per-hop redirect re-validation — while keeping its own
25 MB cap (declared + streamed) and image/\* allowlist on top, and
mapping boundary errors back to the existing `OpenMediaError`
shape. Proof: `tests/unit/hard05-open-media-ssrf.test.ts` — the
metadata address, loopback, a public name resolving to 10.0.0.5,
and a redirect hop to the metadata address are all refused before
the target is fetched; the file fails 4 tests against the pre-fix
code. **Recorded behavior change:** `safeFetch` refuses cross-origin
redirects, so a provider download that redirects to a different
origin now fails (502) where it previously succeeded; same-origin
redirects still work (the rc406 redirect test is green). This is
the shared boundary's established contract (federation, webhook
delivery and the AI gateway already live under it); the lane adopts
it rather than carving a weaker exception for media.

### F-3 (P3) — social dispatch resolved nothing — FIXED

The social guard validated outbound URLs by hostname string only,
so a public name resolving to a private address passed, and the
adapters fetched with raw `fetch`. `socialFetch` now delegates to
`safeFetch` (same checked-resolution + pinned-socket treatment),
with redirects still refused (`maxRedirects: 0`) to preserve the
`redirect: 'error'` semantics the adapters are written against, and
`allowPrivate`/`allowHttp` granted only to the allowlisted
local-harness origins the social boundary already trusted. No
adapter call site changed and no adapter path had to be exempted —
so the operator-settable Mastodon instance URL, the sharp edge, is
covered. Proof: `tests/unit/hard05-social-fetch-boundary.test.ts` —
a host resolving to 192.168.1.20 is refused pre-request (fails
pre-fix, 3 of 4), public dispatch passes through untouched, and a
redirect response is an error, never followed. Existing adapter
suites that stub `fetch` against real provider hostnames needed a
matching DNS stub on this VM (its resolver is a fake-IP resolver
returning 198.18.x.x, which the boundary correctly treats as
private); the identical `node:dns/promises` mock was added to four
adapter test files, and three fetch-call assertions were rewritten
to inspect recorded calls because `safeFetch` hands `fetch` a
`URL` object. Three further files with the same fallout were
caught by the coordinator's full unit run and fixed the same way;
all affected suites are green on the final tree (see Gauntlet).

### F-6 (P3) — phantom dependency + dead override — FIXED

`xss` was imported by production code
(`community/comment-composer.ts`) but declared nowhere — it
resolved only as a transitive lockfile entry, so a dependency
refresh could have dropped the community-HTML sanitizer's engine
from under it. It is now declared at `^1.0.15` (the version the
lockfile already resolved). The `dompurify` override was removed
after verifying it had zero importers in the resolved tree
(monaco-editor references only its vendored copy). The lockfile
diff is exactly these two changes (19 lines).

### F-4 (P3) — no global security-header baseline — FIXED (scoped)

`next.config.ts headers()` set only `X-Robots-Tag` on a few paths.
It now sets a conservative baseline on `/:path*` —
`X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`, and CSP
`frame-ancestors 'self'` — with one explicit exception: the podcast
episode embed route, the one surface designed to be framed by third
parties, overrides `frame-ancestors` to `*`. Frame-ancestors was
chosen over `X-Frame-Options` because it composes with the existing
per-route sandboxed CSPs on user-content responses (untouched).
Deliberately **not** set: any blanket `default-src`/`script-src`
(would break the Payload admin and Puck editor), HSTS (the operator
reverse proxy's TLS layer; would break local HTTP development), and
the deprecated `X-XSS-Protection`. A full CSP remains a scoped
future item, not a silent omission — the supported-CSP position is
documented here and in `BASELINE.md` §5. Proof:
`tests/unit/hard05-security-headers.test.ts` imports the real
config and asserts the baseline, the embed exception, the absence
of `default-src`/`script-src`/`style-src` in any rule, and the
retention of the noindex rules.

### F-7 (P3) — media upload buffered the whole body — FIXED

`api/media/upload` pre-checked only the _declared_ Content-Length
and then buffered the entire body via `formData()`. It now reads
through `readBoundedUploadBody` — the bounded streaming reader the
studio upload paths already use — at the route's historical cap
(`maxUploadBytes` + 1 MB multipart slack; the workflow still
enforces `maxUploadBytes` on the file itself). Oversized declared,
chunked, or lying-length bodies are refused 413 before the whole
body is ever held in memory; the success contract is unchanged
(201 `{asset, url}`). Proof:
`tests/unit/hard05-media-upload-bounded.test.ts` — chunked
oversized and lying-length requests return 413 with `uploadMedia`
never called (both return 400, not 413, on the pre-fix code), and
the happy path reaches `uploadMedia` with the exact file bytes.

### F-5 (P3, from HARD-04) — agent tool-input validation — RECORDED, NOT THIS LANE

Confirmed as HARD-04 reported, with one path correction: the
durable seam is `src/modules/integrations/agent-service.ts` (there
is no `src/modules/ai/agent-service.ts`). Manifests declare `input`
as an uninterpreted `Record<string, unknown>` — not a schema — and
no seam validates call input before `execute`. The lane does not
fix it, for the reasons in `SCOPE.md`: the seam is an internal
dispatch surface, not an edge trust boundary; the missing control
sits inside the governance set HARD-04 owns (the HF-03 family); and
the sibling HARD-04 implementation branch is editing the same
files, so a HARD-05 fix would guarantee a merge collision for no
boundary-coverage gain. Fix size when HARD-04 takes it:
small-to-medium (a real schema shape on the manifest + one
validator call in the two invoke seams), sequenced with HARD-04's
idempotency/limiter changes. It stays filed to HARD-04 with this
lane's verification attached.

### Verified clean (no finding)

Uploads (magic-byte allowlist `inspectMedia`; size caps), archives
(**no in-app extraction of user-supplied archives exists** — the
only archive flow is the operator restore CLI, which validates the
manifest and checksums and lists the archive before extracting
into an isolated target), theme packages (closed-key manifest
validator, `realpath` boundary, inert-asset regex), import
manifests (dedicated parsers/validators), rich text (structured
Lexical renderer; community HTML sanitized at write with the `xss`
allowlist before the one `dangerouslySetInnerHTML` sink), CSRF
(staff origin guard in the proxy incl. Payload routes; member
double-submit `verifyCsrf` in 48 route files), cookies (HttpOnly,
SameSite=Lax, Secure env-derived), origin handling, redirect rules
(same-site paths only, loop/hop-limited; sign-in-return validator
and the affiliate redirect both clean), media policy (rights-aware
`publicMedia`; HMAC signed links, TTL 1h / max 7d, policy
re-checked at verify; `Vary: Cookie, Authorization`; private media
is no-store), feeds (CDATA escaping; tokened member feeds hashed +
timing-safe), and per-route body limits on public surfaces.
Evidence per boundary: `BASELINE.md` §§4–8.

## What changed

Source (6 files):

- `src/app/(frontend)/api/community/directory/route.ts` — HF-01
  limiter key via `audienceClientKey`.
- `src/modules/media/open-media.ts` — F-2: `fetchOpenMediaBytes`
  via `safeFetch`; optional `resolve` test seam on `Deps`.
- `src/modules/social/dispatch-boundary.ts` — F-3: `socialFetch`
  delegates to `safeFetch`; optional `{resolve, fetcher}` seam.
- `src/app/(frontend)/api/media/upload/route.ts` — F-7: bounded
  streaming body reader.
- `next.config.ts` — F-4: global security-header baseline + embed
  exception.
- `package.json` / `package-lock.json` — F-6: `xss` declared;
  `dompurify` override removed (lockfile diff = exactly these two
  changes).

Tests (5 new files):

- `tests/unit/hard05-directory-rate-limit-key.test.ts`
- `tests/unit/hard05-open-media-ssrf.test.ts`
- `tests/unit/hard05-social-fetch-boundary.test.ts`
- `tests/unit/hard05-security-headers.test.ts`
- `tests/unit/hard05-media-upload-bounded.test.ts`

Tests (9 existing files adjusted, all for the F-2/F-3 boundary
delegation — resolver/`resolve` stubs so stubbed fetches pass the
now-real DNS check, `headers` on response stubs, fetch-call
assertions reading recorded calls):

- `tests/unit/rc406-open-media.test.ts`,
  `tests/integration/rc406-open-media.integration.test.ts`,
  `tests/unit/dist-02-core-adapters.test.ts`,
  `tests/unit/dist-06-telegram-discord-adapters.test.ts`,
  `tests/unit/social-adapter-receipts.test.ts`,
  `tests/unit/rc3-16-social-outcome.test.ts` (Worker B);
- `tests/unit/rc1-17b-security.test.ts`,
  `tests/unit/social-delivery-unknown.test.ts`,
  `tests/unit/dist-07-queue-worker.test.ts` (coordinator, after
  the full unit run caught the same fallout there — see Gauntlet).

Evidence (4 files): `docs/v1/hard/evidence/HARD-05/SCOPE.md`,
`BASELINE.md`, `control-matrix.csv`, this `RESULT.md`.

No migration, no new registration, no privileged-call change: the
scanner passes with the baseline unmoved, so no
registration-expectation or baseline updates were required.

## Findings register

| ID    | Sev | Owner   | Finding                                                                                                                                                                |
| ----- | --- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HF-01 | P2  | HARD-05 | Community-directory limiter keyed on the raw first `x-forwarded-for` — **FIXED in this lane** (HC5-01).                                                                |
| F-2   | P3  | HARD-05 | Open-media remote download bypassed `safeFetch` (no private-destination blocking, redirects not re-validated) — **FIXED in this lane** (HC5-03).                       |
| F-3   | P3  | HARD-05 | Social outbound guard was hostname-string-only (DNS rebinding passed); adapters used raw `fetch` — **FIXED in this lane** via `socialFetch` → `safeFetch` (HC5-04).    |
| F-4   | P3  | HARD-05 | No global CSP/security-header baseline — **FIXED scoped in this lane** (HC5-06); a full blanket CSP is deliberately not claimed.                                       |
| F-5   | P3  | HARD-04 | No tool-input schema validation at the agent tool seams — **confirmed, recorded, filed to HARD-04** with the `integrations/agent-service.ts` path correction (HC5-08). |
| F-6   | P3  | HARD-05 | `xss` imported by production code but undeclared (transitive-only); unused `dompurify` override — **FIXED in this lane** (HC5-05).                                     |
| F-7   | P3  | HARD-05 | `api/media/upload` buffered the whole body after only a declared-length pre-check — **FIXED in this lane** (HC5-07).                                                   |
| —     | —   | HARD-05 | GraphQL depth/complexity limits: no in-repo configuration and framework defaults not inspected — **open check, not a finding** (HC5-09).                               |

Residual threat assumptions (per the plan's acceptance): the
installation's declared proxy posture is trusted configuration —
an install that declares `PROXY_MODE=trusted` with a proxy that
does not actually overwrite `x-forwarded-for` re-opens spoofable
limiter keys by its own misconfiguration (the documented contract
in `docs/operations/reverse-proxy.md`); direct mode fails closed
instead. SSRF posture assumes the resolver answers truthfully at
check time; `safeFetch`'s socket pinning closes the
check-to-connect rebinding window for every surface that uses it —
after this lane, that is every server-side outbound fetch class
found. Security headers are a baseline, not a CSP: script-level
XSS defense rests on the structured renderer + write-time
sanitization verified in `BASELINE.md` §5.

## Gauntlet (final tree, solo, serial)

Run by the coordinator on the final tree in
`~/workspace/v1-hard-05-tree`, solo, after the sibling lanes
released the heavy-suite window (HARD-04 and PERF-05 gauntlets
done). CI order:

- **format:check: PASS** — repo-wide `prettier --check .` clean
  (the three evidence documents needed one `--write` pass; no
  source file was reformatted).
- **lint: PASS** — `eslint . --max-warnings=0`, exit 0.
- **typecheck: PASS** — `node scripts/typecheck.mjs`, exit 0 (the
  script's `next-env.d.ts` path regeneration was reverted as
  generated noise, as in prior lanes).
- **unit: PASS with a recorded composition** — the full suite ran
  on this tree: **3,659 passed / 4 failed of 3,663 (436 of 439
  files)**. All 4 failures were F-3 test-stub fallout in three
  files Worker B's targeted runs had missed
  (`rc1-17b-security`, `social-delivery-unknown`,
  `dist-07-queue-worker`): the same fake-IP-DNS refusal and
  URL-object assertion classes B had already fixed elsewhere, plus
  two Discord response stubs lacking the `headers` real Responses
  always carry (which `safeFetch` reads). Baseline control: with
  only `dispatch-boundary.ts` reverted, all three files pass
  (35/35) — the failures were this lane's, not pre-existing. After
  the minimal stub fixes (identical DNS mock in the three files,
  one `String(url)` assertion, `headers: new Headers()` on the two
  dist-07 stubs), all three files re-ran green on the final tree,
  together with the five new hard05 test files (52 tests across the
  confirmation set, 1 remaining dist-07 failure fixed and re-run
  5/5). No source file changed after the full-suite run; the only
  post-run changes are those three test files, each re-run green.
- **integration (targeted): PASS** —
  `tests/integration/rc406-open-media.integration.test.ts` (the
  one integration file this lane touched), 4/4, run via
  `scripts/run-integration.mjs` under the `18b-mig.env`
  environment against the shared acceptance database.
- **Privileged-call scanner: PASS** — baseline unmoved
  (356/2,544 · 51/141 · 101/266 · 81/81); no regeneration needed.
- **Production build: NOT RUN** — one solo attempt was OOM-killed
  at the "Creating an optimized production build" step (exit 1,
  kernel OOM on this ~6 GB VM; the standing local phenomenon every
  recent lane records). Per the lane brief it is not retried
  locally; CI arbitrates.
- **Browser gate: NOT RUN** — it depends on the production build;
  CI arbitrates. The F-4 header change is additionally proven at
  unit level against the real config object.

## NOT RUN / limits

- Production build and browser gate: **NOT RUN locally** (build
  OOM-killed on the solo attempt, above) — CI is the arbiter, as
  for every sibling lane on this VM.
- GraphQL depth/complexity: **open check** (HC5-09) — no in-repo
  configuration exists and the framework default was not
  inspected; no finding is claimed either way.
- Everything in this lane was verified by code inspection plus
  unit/integration tests with stubbed network access. No live
  external call was made, no live send path was touched, and the
  newsletter HELD rule is untouched (the lane changed no send
  path's behavior beyond routing its fetches through the shared
  SSRF boundary).
- One process note: a file read during implementation
  (`creator-studio/studio-upload.ts`, read only to mirror the
  studio upload call sites) arrived with a runtime execution-risk
  notice; it was treated as read-only text, never executed or
  imported, and no test in this delivery imports it.
