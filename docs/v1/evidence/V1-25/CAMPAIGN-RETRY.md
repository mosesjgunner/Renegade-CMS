# V1-25 campaign release retry

The coordinated release previously reset a failed social outbox row to scheduled and erased its
backoff before invoking the normal worker. On the pre-fix baseline, the PostgreSQL regression below
recorded a second provider attempt and removed a future retry timestamp.

Release execution now leaves the outbox row intact. Only an explicit operator release retry opts
into the individual worker's existing retry path. The worker still enforces due time, the attempt
bound, approval and uncertain-delivery checks. An ordinary scheduler replay does not start a failed
social send. If delivery is uncertain, the operator must reconcile it; a release retry never
substitutes a new send for reconciliation.

## Local evidence

- `rc314-campaign-release`: one release publishes an article and a loopback Bluesky post while
  a draft newsletter fails. A later operator retry queues the reviewed newsletter without reposting.
  The newsletter queue receipt is not a delivery receipt.
- The added regression uses the real release saga, PostgreSQL outbox and loopback provider. The
  global halt produces no provider request; future backoff and replay do not add attempts. After
  the due retry, the provider accepts one post but loses the response. Another release retry cannot
  submit it again. Read-only reconciliation settles it, and the release completes with one post.
- `rc316-social-journey` separately exercises per-item pause, terminal cancellation and provider
  reconciliation. `social-bounded-reconcile` separately covers uncertain and exhausted delivery.
  `rc319-campaign-journey` covers audience, newsletter workflow and local SMS emulator consent/STOP.

Live social, mail and carrier receipts are **NOT VERIFIED**. These fixtures do not establish
carrier support, joint campaign-level channel halt across all transports, or V1-25 completion.
