import type { MigrationManualTask } from './contracts'

/**
 * CSI-05G — cutover checklist + manual reversal procedure, shipped as
 * persisted manual tasks (the migration_manual_tasks mechanism from
 * CSI-05B: rows with a status, listed per plan in the Migration
 * Center project view). Marking a task done is an operator
 * attestation — never a provider-verified delivery, never a DNS
 * change performed by this software. This module is data only: it
 * performs no DNS change, no cutover and no deletion.
 *
 * The content is the build brief's §3 sequence, §4 reversal
 * procedure, §3 mail guardrail, §5 rehearsal gate and §6
 * cannot-be-undone list, in substance verbatim.
 */

export const CUTOVER_MAIL_GUARDRAIL =
  'Mail guardrail (non-negotiable): renegadeparty.org carries Matthew\'s email, and the cutover sequence NEVER touches mail records — on any domain. MX records are never edited; the TXT records that carry SPF, DKIM (including DKIM CNAMEs where the mail provider uses them), and DMARC (_dmarc TXT) are never edited; no record is deleted because it "looks unused." The only records a cutover may change are the web-host records named in the cutover sequence (A / AAAA / the www CNAME). Before pointing the domain, the snapshot of every existing DNS record is checked line by line and the edit set is confirmed to contain zero mail records.'

export const CUTOVER_CANNOT_BE_UNDONE: readonly string[] = [
  'Activity on the new site after go-live does not flow back. Posts, replies, and accounts created on the Renegade site after cutover exist only there. Reversal preserves them on the Renegade site; it does not move them to the old home. Reversal is a same-day tool, not a next-month tool.',
  'Sent invitations and emails cannot be unsent. A correction can be sent; the original cannot be recalled.',
  'Links shared during the live window point at the domain. After reversal the domain serves the old home, so new-site-only URLs in those links will not resolve to the new-site content (they will hit the old site, likely a 404 there).',
  "Search engines re-crawl on their own schedule. Reversal restores the old site's address, not its exact prior search state.",
  'The gap after the final delta export: anything posted at the old home between the final catch-up export and the DNS change is not on the new site until another delta run brings it over — and if reversal happens, it was never at risk; it simply stayed home.',
]

const cutover = (title: string, detail: string): MigrationManualTask => ({
  kind: 'cutover',
  title: `Cutover — ${title}`,
  detail,
})
const reversal = (title: string, detail: string): MigrationManualTask => ({
  kind: 'cutover-reversal',
  title: `Reversal — ${title}`,
  detail,
})

export const CUTOVER_CHECKLIST_TASKS: readonly MigrationManualTask[] = [
  cutover(
    'Step 0: snapshot everything',
    "Before any change: (a) a full backup of the Renegade install (database + media) is taken and a restore is proven on an isolated target; (b) the domain owner opens the domain's DNS settings wherever they are managed and saves a complete copy — screenshot or zone export — of EVERY existing record. This snapshot is the reversal key; the reversal procedure is executed from it. No snapshot, no cutover.",
  ),
  cutover(
    'Step 1: lower the TTL',
    'On the records that will change in step 3 (the web-host records only), set TTL to 300 seconds. Wait at least one full old-TTL period before step 3. Verify: dig (or an online DNS checker) shows the new 300s TTL on those records.',
  ),
  cutover(
    'Step 2: final catch-up delta sync',
    "One last delta sync from a fresh source export, then that run's per-run publish — while the site is still at its temporary address. Verify: run counts reconcile (new + changed + unchanged + missing-reported = source totals), and the Migration Center shows the run published. Any new activity at the old home after this export is NOT in the new site — that gap is named out loud at go-live.",
  ),
  cutover(
    'Step 3: point the domain (web records only)',
    "Change ONLY these web records, one at a time, verifying after each: the A record for host @ to the Renegade server's public IPv4 (re-verify the address at fire time); if an AAAA record exists for @ and the server has no IPv6 address to match, remove the AAAA record — do not invent an IPv6 value; the www CNAME to point at the apex, or its A record to the same IPv4 if it is an A record today. For a subdomain cutover, change/create the A record for that host only. Verify after each record: dig +short returns the new value from at least two public resolvers. " +
      CUTOVER_MAIL_GUARDRAIL,
  ),
  cutover(
    'Step 4: HTTPS',
    'Confirm a TLS certificate is issued for the domain on the Renegade host and https://<domain> loads with a valid padlock — no warning page. Verify: homepage over HTTPS in a private/incognito window AND on a phone on cellular (not home Wi-Fi only — cellular catches DNS/cache illusions).',
  ),
  cutover(
    'Step 5: tell Renegade the real address',
    "Set the site's canonical origin to https://<domain> in Site Settings. Verify: a migrated post's page shows the new domain in its canonical tag, and the sitemap lists new-domain URLs.",
  ),
  cutover(
    'Step 6: walk the site by hand',
    'At the real address, in a private window: homepage; one migrated post at its preserved slug; one forum/discussion thread; site search for a migrated title; the login/magic-link request (a real email arrives); one invitation link from the CSI-05H flow (opens, not yet sent in bulk); an image from migrated content loads. Every failure is written down before proceeding — a failed check with DNS already moved is a reversal decision point, not a shrug.',
  ),
  cutover(
    'Step 7: old-home announcements',
    "Post the transition announcement at the old home with the new address, and add the new-home link to the old group's/page's description where the platform allows. These are manual actions, recorded as manual — never as provider-verified deliveries. Where the old platform supports true redirects of old URLs to the new site, set them; external social URLs cannot be redirected by anyone and are covered by the announcements instead.",
  ),
  cutover(
    "Step 8: soak, don't demolish",
    'The old site stays up and untouched for the soak window named at go-live. Nothing at the old home is deleted during cutover. TTL may be raised back (e.g. to 3600) only after the soak window passes with no reversal.',
  ),
  cutover('Mail guardrail', CUTOVER_MAIL_GUARDRAIL),
  cutover(
    'What cannot be undone — said out loud before go-live',
    CUTOVER_CANNOT_BE_UNDONE.map((item, index) => `${index + 1}. ${item}`).join(' '),
  ),
  cutover(
    'Rehearsal gate',
    "No real domain's DNS is touched until the rehearsal record exists and is signed off: the whole sequence — import, delta, publish, DNS, verify, reverse, verify — rehearsed on a throwaway domain with the reversal triggered after real post-go-live activity, with the six named rehearsal artifacts filed (completed checklist, dig output before/after/reversed, screenshots, Migration Center run IDs and counts, the reversal log with measured duration, and the owner's sign-off line).",
  ),
]

export const CUTOVER_REVERSAL_TASKS: readonly MigrationManualTask[] = [
  reversal(
    'Step 1: decide and declare',
    "Reversal is the domain owner's call. Note the time; everything after is timed against the rehearsal's measured duration.",
  ),
  reversal(
    'Step 2: stop the bleeding first',
    'If a delta sync or publish is running against the new site, pause/cancel it in the Migration Center (run control — honored between batches; a cancelled run writes nothing further). Do not start any new run.',
  ),
  reversal(
    'Step 3: revert DNS from the snapshot',
    "For each record changed in cutover step 3, restore the step-0 snapshot's exact original value: A for @ back to the old host's IPv4; AAAA restored if one was removed; www CNAME/A restored to its original value; a created subdomain A record is removed or restored to its prior value. Mail records were never touched, so there is nothing mail-related to revert — confirm against the snapshot anyway. Because TTL was lowered to 300s before go-live, the reversion propagates in minutes.",
  ),
  reversal(
    'Step 4: verify the old home is live again',
    'dig +short <domain> returns the old values on two resolvers; the old site loads at the real address in a private window and on the phone (cellular); log in at the old home and confirm content and members are as they were. (They will be: the engine never wrote there.)',
  ),
  reversal(
    'Step 5: stand the new site down',
    "Set the site's canonical origin back to its temporary address. The Renegade site keeps existing at that address with everything it holds — nothing is deleted. Optionally, to avoid a confusing second live copy, unpublish the cutover runs' content BY HAND in the admin (content back to draft; discussions back to moderation review), run by run, using each run's record list. There is no unpublish button and no run rollback in the engine — this step is manual, optional, and cosmetic; the DNS reversion in step 3 is what actually reverses the cutover.",
  ),
  reversal(
    'Step 6: account for what happened on the new site',
    'Produce the post-cutover activity list from the new site: posts, replies, member accounts, and invitations created/accepted after go-live. For each item the owner chooses: leave it only on the Renegade site (preserved there; the ledger means a later re-run skips or updates it, never duplicates it), or carry it back to the old home by hand. There is no automatic back-sync.',
  ),
  reversal(
    'Step 7: announcements',
    'Edit or remove the transition announcement at the old home; if an announcement went out anywhere else (email, another platform), send a correction. Sent email cannot be unsent — the correction is a new message (charter M22: already-executed sends are explicitly non-reversible; compensating actions are the honest tool).',
  ),
  reversal(
    'Step 8: write the reversal log',
    'Times, records changed (from/to), verification results, the step-6 list and its dispositions — filed with the migration report (charter M23). A reversal is a completed operation with a paper trail.',
  ),
]

/** The full persisted checklist for one plan: §3 cutover + §4 reversal. */
export const CUTOVER_MANUAL_TASKS: readonly MigrationManualTask[] = [
  ...CUTOVER_CHECKLIST_TASKS,
  ...CUTOVER_REVERSAL_TASKS,
]
