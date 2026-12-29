# EXTENSION-PRO v1 — Operator recovery runbook

Scope: a v1 host (rc6, 0.5.6) and its staged packages. Every
procedure here uses supported surfaces only. **Never edit
platform rows by hand** — in particular never edit a delivery
row; the re-drive exists so you don't have to.

## 1. A package's deliveries stopped (dead-letters)

Symptoms: `commerce.reconcile` reports `undelivered-event`
discrepancies; the delivery pump's alerts name the consumer.

1. Read the delivery row's `lastError` — it names the cause
   (most often: the consumer has no `onEvent` hook, or it
   refuses the event).
2. Fix the cause at the package (stage the corrected release
   and upgrade through the operator route) — or don't, and
   accept the dead-letter as terminal for that event.
3. Re-drive: route action `commerce.redrive` with
   `{eventId, plugin}` (operator-only). The dead-letter closes
   into the row's `chapters` history (attempts, diagnosis,
   timestamps, your operator identity) and the row returns to
   pending with a fresh attempt budget; the next pump delivers
   it — exactly once — if the cause is fixed, or dead-letters
   it again as the next chapter if it isn't.
4. Refusals are information: 404 = no such delivery; 409 = the
   row is not dead-lettered (pending or delivered). Both are
   audited.
5. Verify: `commerce.reconcile` returns `ok: true` and the
   consumer's own store shows the event applied exactly once.

## 2. A package consumes nothing while disabled (by design)

Since A09-fix-3, deliveries to a **disabled** package park:
the row stays pending, attempts are not consumed, no
dead-letter or alert is produced, and `lastError` carries the
parked reason. Re-enabling the package releases the parked
deliveries on the next pump, exactly once each. If an operator
expected delivery during a disable window, the answer is
re-enable + pump — there is nothing to repair.

## 3. A staged package was refused (it never appears in the list)

Refusals are discovery-time and deliberate. The operator route's
`extensions.list` carries `discoveryDiagnostics` for the global
owner (key + the frozen diagnostic message, e.g.
`descriptor.unsupported_contract_version`); keyed lifecycle
actions for that key answer a structured 422 naming the reason
and the recovery (fix the staging pair). A refused package has
no list entry and no path to enablement — fix the artifact
(descriptor, digest binding, publisher pin, SDK range) and
re-stage the pair.

## 4. Roll back a bad upgrade

Route action `extensions.rollback` returns the package to its
previous release pointer; the outgoing release is preserved as
the new previous. Package data written under the newer release
stays in the package's own store (host records channel or the
package's database) — rollback changes code, not data. Verify
the entry's version and serving state in `extensions.list`
afterwards.

## 5. Roll back the CMS itself (rc6 → rc5)

Per `handoff/A/A11-rc6/install/restore-rollback.md`: clean-
install rc5 against the same database; its migrate is a no-op
in effect on the 240-row ledger; it boots with the rc6-only
`chapters` column inert. Know what you are giving up: under
rc5 the re-drive (§1) does not exist, deliveries to disabled
packages are consumed (F-12), and discovery diagnostics (§3)
are invisible. Treat an rc5 rollback as a diagnostic step, not
a steady state. To undo data written while on rc6, restore the
pre-upgrade database backup instead — a data decision, not a
version decision.

## 6. Restore from backup

1. Stop the host. Restore the PostgreSQL dump taken before the
   change (repo tooling: `docs/OPERATIONAL_BACKUP.md` in any
   candidate archive).
2. Boot the candidate that matches the restored migration set
   (237 → rc1/rc2, 238 → rc3, 239 → rc4/rc5, 240 → rc6; a
   database also boots under any later candidate after its
   migrate step).
3. Re-stage packages from their immutable handoff pairs and
   restart; discovery re-verifies every pair (digest binding,
   publisher pin, descriptor validation) before anything
   becomes installable.
4. Re-verify: boot profiles, `commerce.reconcile`, and the
   A11 release suite inside the restored install.

## 7. Migration interrupted mid-run

Migrations are idempotent and resume: re-run
`RENEGADE_MODULES=all npm run db:migrate`. The ledger
(`payload_migrations`) is the truth — a hard kill mid-run
leaves it at the last committed migration, and the re-run
applies only the remainder (proven at the 240 set: kill at 107
rows, resume to 240/240, schema identical to an uninterrupted
control). Do not delete ledger rows.
