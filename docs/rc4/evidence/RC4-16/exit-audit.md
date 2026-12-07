# RC4-16 — Independent Exit Audit

**Auditor:** an agent that built no part of RC4-16 Phase A. All checks below were executed by me on the candidate tree (`~/workspace/rc4-16-tree`, branch `rc4-16-freeze-audit`, HEAD = GitHub main `9f336ca42c8bb8b55490ca2980c1593b1021ffe8`) — suites re-run solo, fingerprints recomputed, greps and ledger counts done by hand, not taken from the pass's prose.

## Headline

# GATE FAIL — OPEN

**Verified tally: 63 of 90 areas at evidence-backed E3.** That is exactly the tally RESULT.md itself renders, and my independent checks confirm it rather than overturn it. The RC4 charter gate (90/90 evidence-backed E3) is **not met**, and it fails for the reason RESULT.md states: authorization, not software.

**Shortfall itemization (27 areas not at E3):**

- **26 BLOCKED, every one on an owner account, key, authorization, decision, or external peer — none on a software failure I could find:**
  - #15 Podcast Studio — Apple Podcasts Connect + Spotify accounts (owner decided Nov 21, 2026 to create them) + owner's listen-check on the graded pack
  - #16 Video & livestreaming — a public/remote livestream interop leg beyond the local Icecast proof
  - #26 Social Media Studio, #27 Distribution — per-platform app credentials, scopes, and app approvals (YouTube/Google OAuth, TikTok Direct Post audit, Meta, LinkedIn, Discord, X, Bluesky, Mastodon, Telegram, Pinterest)
  - #29 Newsletter publishing — live sending HELD at the owner's word (Nov 18, 2026) plus a live sending setup
  - #31 SMS/RCS — a live Twilio account/credentials and sender registration
  - #45 Notification Center — live digest transports (email/SMS/push providers unconfigured)
  - #46 Creator Earnings, #47 Commerce core, #48 Subscriptions, #49 Donations, #50 Affiliate — live-money authorization and live keys (Stripe live mode, network credentials, and for #50's pilot leg an authorized independent creator)
  - #51 Print-on-demand — a live Printful account/credentials
  - #53 Simple Crypto Pay — an owner-authorized live BTCPay instance and a live custodial processor account
  - #54 Web3 gateway — a compatible browser wallet and an approved staging origin
  - #56 Optional IPFS — an owner-authorized public fixture, a reachable owner node, and an independent public gateway/peer
  - #57 AI provider gateway, #58 AI writing assistance, #59 AI media & intelligence — an owner BYO hosted-provider key
  - #61 Translation & localization — a live translation provider (only a simulated fixture adapter exists)
  - #63 Renegade ID, #70 Cross-install networking — a second independent deployed install on a real (public HTTPS) host
  - #64 Enterprise identity — an owner-chosen external/production OIDC IdP
  - #69 Open social federation — a real public federation peer, plus owner call #5 on timing/labeling
  - #77 One-click-style provisioning — a Docker-capable rig for the live one-command Compose bring-up
  - #78 Managed hosting — the owner-submitted NODED.CLOUD reseller application, the held hosting purchase, and a separately authorized pilot spend
- **1 IN PROGRESS:** #88 Performance optimization — the cgroup memory-envelope re-proof and the slow-query mean re-measurement, both of which need a standalone production build artifact this ~6 GB rig cannot produce (the build OOMs); they belong to PERF-00 on the frozen candidate.

Additionally, build-artifact attestation/signing is NOT RUN (no workflow declares the permissions or a step — verified below); it is an owner web-UI item, open since RC4-03.

---

## Check 1 — Freeze integrity: CONFIRMED, with one out-of-scope observation

I recomputed the fingerprint exactly as FREEZE.md defines it — sha256 over `git diff HEAD` for `src tests package.json package-lock.json .github`, concatenated with the `sha256sum` lines of the untracked files under `src`/`tests`:

```
da1a38e7acf633827109f52c233feb21c1b31562776a08658927f7364573bd21
```

**It matches FREEZE.md's pinned value character-for-character.** No drift.

Product-code delta vs base, enumerated by me from `git status`/`git diff`: tracked modifications `src/modules/operations/tasks.ts`, `src/scripts/run-jobs-worker.ts`, `tests/helpers/job-restart-process.ts`, `tests/helpers/rc415-claim-process.ts`, `tests/integration/rc415-jobs-webhooks-faults.integration.test.ts`; untracked new files `src/modules/operations/job-runner.ts`, `tests/integration/rc416-privacy-governance.integration.test.ts`, `tests/integration/rc416-personalization-privacy.integration.test.ts`, `tests/unit/job-runner.test.ts`, `tests/unit/operations-stale-claim-recovery.test.ts`. **Every one of these is accounted for in FREEZE.md's Phase A change set — no unaccounted product-code change exists inside the fingerprint's defined paths.** The records changes (`docs/rc4/privileged-call-baseline.json`, the RC4-05/RC4-07 `results.json` corrections, the ledger files, the RC4-16 evidence folder) also match FREEZE.md.

One observation, stated plainly: the working tree also carries a modified tracked file **outside** the fingerprint's defined paths and **not** listed in FREEZE.md — `next-env.d.ts`, whose generated type imports now point at `./.next-typecheck/types/…` instead of `./.next/dev/types/…`. This is a Next.js-generated pointer file, evidently rewritten by a typecheck run on this rig; it is not product code, it is not in FREEZE.md's change set, and by FREEZE.md's own definition it cannot affect the fingerprint. I do not judge it a freeze violation, but the delivery should either revert it or note it, because "no product change after the freeze" is cleaner with the tree otherwise clean.

## Check 2 — The three new PASS claims: CONFIRMED by my own solo re-runs

Run serially, one invocation at a time, via the prescribed env wrapper against the `rc416_release_acceptance` database:

- `tests/integration/rc415-jobs-webhooks-faults.integration.test.ts` — **7 passed / 7, exit 0** (in-process contention leg (a), cross-process leg (a2) with both child processes completing, stale-claim reclaim + concurrency-key un-poisoning leg (c), webhook-rotation leg (e), and the runByID guard legs). The #83 claim stands on my run, not just the lead's.
- `tests/integration/rc416-privacy-governance.integration.test.ts` — **5 passed / 5**.
- `tests/integration/rc416-personalization-privacy.integration.test.ts` — **5 passed / 5**.

Combined RC4-16 deciding suites: **10/10**, matching the claim. #83, #67, and #35's PASS verdicts are supported by executions I performed myself on the pinned tree.

## Check 3 — #90's PASS: STANDS, and the pilot exclusion is honestly named

I read RC4-15's RESULT.md chain evidence: J1 (the unified chain — install → publish → audience → community → sell with fail/retry → deliver → analytics → backup, one world, each leg persisted) PASS; J8 (backup → database dropped + media deleted → restore from the set alone → replay assertions 4/4, verdict line `RC415_JOURNEY_RESTORE_PROOF: PASS`) PASS; the fault table shows the sell leg's failure/retry behavior executed (mid-publish distribution failure landing `partially-failed`, retry completing it without re-executing succeeded channels). RC4-16 RESULT.md §2 records the restore re-proof re-executed on the candidate with the same verdict line.

Against #90's own `e3_requirement` text in the ledger — _"Install->publish->audience->community->sell->deliver->analytics->backup->restore end-to-end with failure/retry"_ — every element of that text is executed and re-proven. The outside-operator pilot is **not** in that requirement text, and its exclusion is named in three places I verified: RC4-15 RESULT.md §5 (NOT RUN, instrument filed at `pilot/PILOT.md`, no operators recruited), RC4-16 RESULT.md §4, and #90's ledger note itself. **Judgment: PASS does not overclaim against the area's own E3 requirement. It would overclaim only if read as covering the pilot — and the ledger note explicitly forecloses that reading.** One caveat for the record: RC4-15's _chartered scope_ did list the pilot as part of that pass's ambitions, so the pilot remains an honestly-open program item even though it is outside #90's E3 text.

## Check 4 — The BLOCKED set: blockers are real; none of my spot-checks found a mislabeled, locally executable leg

Verified directly:

- `docs/rc4/PROVIDER-ACCEPTANCE.csv` — **26 rows, every row's status is BLOCKED** (my own count of the CSV). This matches `provider-receipts.md`'s rendering.
- `docker info` — **fails on this rig: the `docker` binary is not even present** (`command not found`). RC4-13's record said "client but no daemon"; the current rig is, if anything, further from a Docker leg. #77's blocker is real.
- `.github/workflows/ci.yml` (and `rc1-17c.yml`) — **no `attest` string anywhere, no `id-token: write`, no `attestations: write` permission**. The attestation NOT RUN claim is accurate.

Spot-checks of BLOCKED areas against their primary-pass evidence and `blocked_leg` text (12 checked, exceeding the required 6): #15 (RC4-06 RESULT: "Apple / Spotify directory acceptance — accounts do not exist"), #26/#31 (RC4-07 RESULT: Twilio adapter fail-closed when unconfigured, live leg standing on an owner account), #51 (RC4-09 RESULT: "The live Printful leg remains BLOCKED on the owner's Printful account/credentials"), #54/#56 (RC4-11 RESULT: local EOA/IPFS proofs executed; real wallet UI and public retrieval NOT VERIFIED), #61 (RC4-08 RESULT: "NOT VERIFIED: live translation provider — the only adapter [is the simulated fixture]"), #64 (RC4-12 RESULT §#64: proven against a loopback fixture IdP; "A production/external IdP leg stays blocked on the owner's IdP"), #77/#78 (RC4-13 RESULT: no Docker daemon/Compose plugin; supplier leg = reseller application + purchase + pilot, three separate owner authorizations outstanding), #29 (live sending HELD at the owner's word, Nov 18, 2026 — a decision blocker, not a capability gap), #53 and #57 (live instance / BYO key respectively). **In every case the named blocker is an owner account, key, authorization, decision, or external peer that does not exist on this rig, and the primary-pass evidence says the same thing the ledger says. I found no BLOCKED area whose deciding leg is actually executable locally today.**

## Check 5 — The two non-green results: both diagnoses are correct

**(a) `dist-01` AES-GCM tamper test — "test flake, product sound" is the right call.** I read the test (`tests/unit/dist-01-security-and-contracts.test.ts:55-64`): it replaces the tag's last two base64url characters with `AA` and expects `decryptSecret` to throw. I read `decryptSecret` in `src/modules/social/security.ts`: stock `node:crypto` AES-256-GCM, 12-byte IV, 128-bit tag enforced by length check, `decipher.final()` performing tag verification — there is no custom cryptography to be wrong. The flaw is in the tamper construction: a 16-byte tag encodes to 22 base64url characters whose final character carries only 2 significant bits, so an `AA` replacement is a byte-for-byte no-op whenever the original second-to-last character is already `A` and the last character's significant bits are already zero — probability ≈ 1/64 × 1/4 = 1/256 per run. My own simulation over random tags reproduced the effect (**14 of 4,000** tampers decoding to identical tag bytes, vs the pass's claimed 22 of 4,000 — same mechanism, same order of magnitude, within sampling noise of the 1/256 expectation). On my solo re-run the file passed **19/19**, consistent with a ~1-in-256 flake rather than a deterministic failure. Diagnosis confirmed; the follow-up (flip a fully significant character) is the correct fix.

**(b) `pre-04` leg 5 — the cross-file coupling story checks out in every particular I could test.** `grep 'guided-media'` across `src/`, `tests/`, and `docs/rc4/` returns exactly one code reference: `tests/integration/page-builder-acceptance.integration.test.ts:41`, which sets `mediaId: 'guided-media'` via a `replace-placeholder` layout action and then creates a `/builder-<uuid>` page-layout in the shared demo site (`demo-publication`). Nothing anywhere creates a media record with that identifier, and the suite's only `afterAll` destroys the DB connection — **it never cleans up its page**. Pre-04's site-wide export including that leftover page, and the dry-run import's media-existence check flagging it, is correct product behavior. State dependence confirmed empirically: on the current database state (page-builder-acceptance has not run against it in my session), I re-ran `tests/integration/pre-04-reusable-composition.integration.test.ts` solo — **5 passed / 5, exit 0**. The failure is a pre-existing, order/history-dependent test-isolation defect between two suites, not a Phase A regression and not a product defect. Diagnosis confirmed.

## Check 6 — Ledger mechanics: PASS, with one evidence-path defect found

- `npm run check:rc4-ledger` — **PASS** (exit 0): 90 areas, IDs 1..90 unique, MD and CSV agree on all 90 exit levels, provider register shows 26 blocked legs.
- My own recount of `RC4-90-AREA-LEDGER.csv`'s `rc4_status` column: **PASS 63 · BLOCKED 26 · IN PROGRESS 1 (#88)** — exactly the final rendering claimed. The BLOCKED area list I extracted matches RESULT.md §4's list area-for-area.
- PASS evidence spot-checks (8 areas): #1 (RC4-04 RESULT exists, deciding-journey material), #35 (RC4-16 RESULT + RC4-08 RESULT both exist), #52 (RC4-10 RESULT exists, two-shop signed-catalog/fee material in the ledger note matches that pass), #60 (RC4-08 RESULT exists), #67 (see defect below), #71 (RC4-01 RESULT exists), #83 (RC4-16 RESULT exists; independently re-proven by my Check 2 run), #90 (RC4-15 RESULT exists; chain evidence read in Check 3).

**Disagreement — one, stated plainly:** #67's `evidence_path` in both the CSV and MD reads `docs/rc4/evidence/RC4-16/RESULT.md; docs/rc4/evidence/RC3-21/RESULT.md`. The first component exists. **The second does not: there is no `docs/rc4/evidence/RC3-21/` directory.** The real RC3-21 record lives at `docs/rc3/evidence/RC3-21/RESULT.md`. The ledger checker passes despite this, so its evidence-path validation evidently does not resolve semicolon-separated components. This does **not** change #67's verdict — the area's deciding proof is the RC4-16 suite, which exists at the cited first path and which I re-ran green (5/5) — but the ledger entry as written cites a path that does not exist, in the very pass that corrected #67's evidence path once already. **Correction required (records-only, no re-verdict): #67's evidence_path second component should read `docs/rc3/evidence/RC3-21/RESULT.md`.** #35's two-component path, by contrast, resolves fully.

_[Lead note, appended at filing: the correction was applied before delivery — #67's `evidence_path` now reads `docs/rc3/evidence/RC3-21/RESULT.md` (verified to exist; `check:rc4-ledger` still PASS). The auditor's second observation, the `next-env.d.ts` typecheck artifact (Check 1), was likewise reverted before delivery. Neither change touches a verdict.]_

## Check 7 — Security review: its "no freeze blocker" conclusion is consistent with its own findings

I re-grepped `runJobByIdOnce` callers myself across `src/` and `tests/`. In `src/` it appears **only at its definition and its own doc comment in `src/modules/operations/job-runner.ts`** — there is no production caller. Its actual callers are `tests/helpers/job-restart-process.ts`, the RC4-15/16 fault suite, and `tests/unit/job-runner.test.ts`. Finding 7.2's factual premise is exactly as the review states: the check-then-act race (claim-state checks outside the advisory lock, `job-runner.ts:82-105`) is real in the code as written, and it is **latent** — unreachable from any shipped path. A medium-severity latent flaw in an uncalled guard, carrying an explicit "do not wire into production until the in-lock re-check lands" gate in both the review (§9) and RESULT.md (§6, follow-up #1), is not a freeze blocker, and the review does not hide it — it is the review's own headline finding. The review's other material items are likewise consistent with its verdict: comms requirements 1, 2, 3, 8 PARTIAL are pre-existing RC4-07-filed gaps with code unchanged (I confirmed the review says so and RESULT.md §6 carries them forward to V1-HARD-01); the recovery-code cross-process replay window (§1.4) and process-local member rate limiter (§1.6) are medium, pre-existing, and itemized as follow-ups 2 and 3. **No finding in the review contradicts its "no critical or high findings; nothing blocks the freeze" conclusion.** One trivial prose slip, noted for completeness only: §1.5 says the privacy-governance suite "passed 10/10 with the personalization suite" — the 10/10 is the two suites combined (5 + 5, as I verified), not one suite's count.

## Closing statement — what is proven, and what remains authorization-blocked

In my own words, on this exact pinned candidate (fingerprint re-verified by me, above):

**Proven.** The candidate is functionally complete on locally executable evidence. The one area that had ever failed in this program, #83, is closed by a structural fix — per-queue advisory-lock drain serialization plus a stale-claim reconciler — and its flipped fault file passed 7/7 in my hands, including cross-process contention. The two areas that had never been run, #35 and #67, now have deciding journeys that passed 5/5 each in my hands. The unified #90 chain — install through restore, with failure and retry — is executed and its restore leg re-proven on this candidate. The ledger's arithmetic is honest: I recount 63/26/1, the checker passes, MD and CSV agree, and with the single exception of #67's dangling secondary evidence path (a records defect, not a verdict defect), every PASS I spot-checked is backed by evidence that exists and says what the ledger says it says. The two non-green gauntlet results are both correctly diagnosed test defects — a ~1-in-256 base64url tamper no-op and a pre-existing cross-suite fixture coupling — and I reproduced the reasoning and the clean-state passes for both. The security review's no-blocker conclusion survives my attempt to refute it: its one genuine new-code finding has no production caller, and I verified that by grep.

**Authorization-blocked, not software-blocked.** Twenty-six areas wait on things no code change can supply: the owner's Apple/Spotify accounts and his ears, per-platform social app approvals, live-money authorizations and keys, a Twilio account, a Printful account, BYO AI and translation providers, an external IdP, a public federation peer, a second deployed install, a Docker-capable rig, a browser wallet, a public IPFS fixture, the held hosting purchase and reseller application, and the owner's own HELD word on live newsletter sending. One area, #88, waits on a build-capable rig for its memory-envelope re-proof. Attestation/signing waits on a workflow change only the owner can make in the GitHub web UI. Until those authorizations land, the honest RC4 verdict is the one RESULT.md already renders — **63/90, GATE FAIL — OPEN** — and I found nothing in this pass that misstates why.
