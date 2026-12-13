# V1-23 automation event sources

The Audience Command Center reports source connectivity separately from a definition's approval and lifecycle. Saving a definition or resuming a delayed run does not connect a new event source.

| Connected source                 | Definition                                                                  | Conditions                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subscriber confirms              | `confirmed-subscription`                                                    | Driven by the subscriber confirmation service.                                                                                                                                                                                                                                                                                                           |
| Visitor submits an approved form | `form-action` with `formId`                                                 | The persisted form has a create-contact intake action. The definition targets that form, and the visitor was already a verified, eligible subscriber for that site.                                                                                                                                                                                      |
| First paid membership invoice    | `commerce-event` with `event: "membership-first-paid"` and `planRevisionId` | The signed invoice moves the initial order from pending to paid and queues an event in the same database transaction. The worker rechecks the paid order, same-site active subscription, existing confirmed subscriber link, suppression and prior approval. Activation without payment, renewals, and unmatched subscribers do not start this workflow. |
| Paid shop checkout               | `commerce-event` with `event: "shop-order-paid"` and `productId`            | The verified payment worker queues one source event within settlement. The receipt, line item and signed-in cart member must match the same site; the marketing definition must target the product and the member must already be an eligible confirmed subscriber. Guest email and checkout consent fields do not grant marketing permission.           |

The membership workflow is keyed by the initial order, so repeating delivery cannot start a second run. The event never opts someone into marketing. The configured actions remain subject to the executor's delivery safeguards.

Abandoned-cart, guest purchase, re-engagement, published-content, release, anniversary, and community events are not connected by this slice. V1-24's full lead-to-membership funnel and live provider evidence are separate.

The checkout expiry worker locks each candidate row and rechecks eligibility inside the same transaction that changes the session, quote and inventory reservations. A candidate already marked completed is untouched, and a failed commit can be retried. Expiry alone is not proof that a provider will not settle payment. This does not start an abandoned-cart workflow or send any message.

A Stripe test-mode hosted expiration can produce a narrow no-payment witness at signed webhook intake: an expired one-time checkout explicitly marked unpaid and bound to the stored attempt, hosted reference, amount and currency. Other cancellations and local TTL expiry are not equivalent. A persisted witness is evidence about one attempt, not authorization to message: current order, alternate payments, reopened checkout, subscriber permission and workflow approval still need to be checked by a durable dispatch path. The fixture uses a locally signed event and PostgreSQL; no live provider or delivery was exercised.

Delayed automation runs re-check the current workflow's site, active state, approval and version, and the subscriber's eligibility before performing any remaining actions. New runs also record a fingerprint of the approved trigger and ordered actions, so editing a definition without changing its version does not silently change an in-flight run. An ineligible run stops and records why; replay does not restart it. Older runs lack the fingerprint and use the stored version check. This does not activate re-engagement or abandonment, and does not retract delivery already queued.

The local Stripe-test fixture also runs the real payment worker. The signed expiry becomes a processed cancellation once; a subsequent signed success moves the current attempt to unknown and reopens reconciliation without an order. The earlier inbox event remains marked as verified unpaid for that historical attempt. Reading the old record alone would therefore give the wrong answer. This does not prove the absence of a payment on a replacement checkout or authorize a reminder.

Run admission now reserves the persisted definition/event identity and, for a
“never re-enter” definition, its site/subscriber identity in the same
PostgreSQL transaction as the run row. Competing dispatches cannot both
admit the same event or bypass the one-run-per-subscriber rule with
different event IDs. A replay cannot adopt another subscriber's run.
Only connected domain sources are accepted by the dispatcher; an approved
definition with an unconnected trigger remains inactive at runtime. The
focused test uses a local internal task and queues no email; this is not
evidence that any new trigger or delivery provider is connected.
