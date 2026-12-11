# Branch protection ruleset — PROPOSAL (not enacted)

Status: **PROPOSED by V1-HARD-13 (HC-123), awaiting owner decision
A09.** Nothing in this document is in force. As of this writing the
repository's effective branch settings have **not been verified**
(the automation toolset available to the build lanes exposes no
branch-protection read), and no setting is claimed enacted until the
owner applies the ruleset and its effective state is read back.

## Why

The release process this repository actually runs — one combined PR
per pass, canonical `verify:release` in CI, owner merges — is only as
strong as the branch settings underneath it. Today that process is
convention. This ruleset makes the convention the floor: the checks
that gate every merged pass become _required_, and the escape hatches
become deliberate, logged acts instead of silent ones.

## Proposed ruleset for `main`

| Rule                            | Proposed setting                                                                  | Rationale                                                                                                                                                                                                                    |
| ------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pull request required           | Yes — no direct pushes to `main`                                                  | Every change arrives as the one combined PR per pass that the delivery playbook already produces.                                                                                                                            |
| Required status checks          | `verify` (the CI workflow's canonical clean-clone `verify:release` job) must pass | This is the check every pass is already judged by; requiring it makes a red board unmergeable instead of advisory.                                                                                                           |
| Require branch to be up to date | Yes — strict status checks                                                        | The post-merge union failures this project has already hit (snapshot parentage, adjacent-line ledger edits) came from merging stale bases. A current-base requirement forces the conflict to surface on the PR, not on main. |
| Force pushes                    | Blocked on `main`                                                                 | History on the release line is the audit trail for every gate verdict; rewriting it destroys provenance the HARD program is built on.                                                                                        |
| Branch deletion                 | Blocked for `main`                                                                | Self-evident.                                                                                                                                                                                                                |
| Bypass list                     | Empty for routine work                                                            | No standing bypass for any actor, including admins, for routine changes.                                                                                                                                                     |
| Required approvals              | **0 — see the review model below**                                                | Requiring an approval the solo maintainer cannot honestly obtain would either block all work or teach rubber-stamping.                                                                                                       |

## The honest solo-maintainer review model

This repository has one maintainer. A rule demanding "independent
human approval" would be theatre: the same person would approve their
own work, and the record would claim a control that does not exist.
The review model that _does_ exist, and that this proposal names
instead:

1. Every change is built and verified by an agent lane against a
   written control matrix, with the gauntlet evidence committed in
   the delivery (`docs/v1/hard/evidence/…`).
2. A _different_ agent (or the owner) verifies the delivery tree
   before the push — typecheck, format gate and the key proof are
   re-run on the final tree, not trusted from the builder's report.
3. The owner reads the PR and merges. The merge is the approval, and
   it is recorded as exactly that — an owner's merge, not an
   "independent review."

If staffing ever permits a second human maintainer, the ruleset
should be amended to require one approving review from someone other
than the author. Until then, the honest model above is the control.

## Emergency override

Production-down fixes may need to land faster than a full
`verify:release` cycle. The override path is:

1. The owner (and only the owner) temporarily relaxes the required
   check, recording **why** in the PR body under the heading
   `Emergency override:` before merging.
2. The very next change on `main` restores the setting, and the
   overridden commit is re-validated by a full canonical run on main;
   its result is appended to the same PR.
3. An override that is not re-validated within one working day is
   treated as an incident and reviewed in the next HARD pass.

## Enforcement test (filed forward)

The plan's disposable-branch enforcement test — apply this ruleset
to a throwaway protected branch, prove a failing check blocks the
merge and a passing one allows it, then delete the branch — can only
run once the owner authorizes applying rulesets. It is filed to the
enactment step: **when A09 is decided, run the disposable-branch test
first, record the receipts in the HARD-13 evidence folder's
follow-up, and only then apply the ruleset to `main`.**

## What the owner is deciding (A09)

- Adopt this ruleset as written, or amend it (the usual candidates:
  strict up-to-date checks can be friction on a fast-moving solo
  repo; the alternative is non-strict required checks plus the
  playbook's post-merge union diff, which is the current practice).
- Who besides the owner, if anyone, may use the emergency override.
