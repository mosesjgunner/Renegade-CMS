# SOI-12 — Performance report (A41)

Date: 2026-12-25. Probe: `src/scripts/soi12-perf-probe.ts`
(rerunnable; refuses any database whose name does not end in
`_release_acceptance`, seeds its own rows, deletes them after).

## Rig — read this before the numbers

The charter's reference rig is a **4 GB / 2 vCPU small VPS**. These
numbers were NOT measured on that rig. They were measured on the
build VM used for this pass:

- Host view (what the probe records): 4 vCPU, AMD EPYC 9D25
  126-Core Processor, 7.8 GiB total memory, Node v24.22.1.
- The VM cell is throttled to roughly **1.5 shared CPUs and ~6 GiB
  RAM**, and the database (PostgreSQL 16) runs on the same box as
  the measured code.

So: the numbers are honest measurements of the service layer on a
constrained shared box, not a reference-rig certification. The
provisional charter target — **p95 inbox list/read ≤ 500 ms
server-side under warm local test** — is reported against this rig
only, and is marked **met on this rig, unproven on the reference
rig**.

## Workload (charter §12 A41 shape)

Seeded directly in SQL on top of the seeded acceptance database,
then removed by the probe:

- 10 connected accounts on one site (the charter's two-operator
  reference scope),
- 500 inbox conversations,
- 10,000 interaction items,
- 50,000 listening observations,
- one listening stream.

Each surface: 3 warm-up calls, then 30 measured calls, server-side
service functions (the exact functions the admin workspace calls —
no HTTP, no rendering).

## Results (2026-12-25, acceptance DB)

| Surface                          | p50     | p95      | max    |
| -------------------------------- | ------- | -------- | ------ |
| Inbox list (page of 50)          | 235 ms  | 271.5 ms | 277 ms |
| Inbox read (one thread)          | 8.6 ms  | 27.5 ms  | 28 ms  |
| Workspace overview (SOI-12, new) | 33.6 ms | 40.8 ms  | 45 ms  |
| Streams observations (page 50)   | 26.2 ms | 32.2 ms  | 32 ms  |

- **Inbox list p95 271.5 ms ≤ 500 ms provisional target — met on
  this rig.** Inbox read p95 27.5 ms.
- The new SOI-12 overview surface is cheap by construction (counts
  only, no message bodies): p95 40.8 ms over 500 conversations /
  10,000 items / 50,000 observations.

## Baseline statement

- This is the **first** perf baseline for the social surfaces;
  no prior pass measured them, so there is no earlier number to
  regress against. This report is the baseline.
- SOI-12 changed no publishing-path code except the inbound poll
  checkpoint's next-run computation, whose default behavior is
  byte-identical when no release settings row exists (5 minutes),
  so the pre-existing publishing/page performance posture is
  unchanged by construction; the repo's existing page/perf
  baselines were not re-measured in this pass and are not claimed
  here.
- Media: the social surfaces render no media payloads of their
  own (thumbnails are provider URLs); nothing to measure.

## Honest limits

- One run, 30 iterations per surface, on a shared throttled box —
  treat p95 as indicative, not contractual.
- No browser-side timing (no production build runs on this VM;
  GitHub CI is the build arbiter).
- Re-run the probe on the 4 GB / 2 vCPU reference rig before
  quoting the 500 ms target as met there.
