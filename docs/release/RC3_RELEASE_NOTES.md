# Renegade CMS — RC3 Release Notes

**Released November 27, 2026.** Frozen candidate verified end to end:
3,043 unit tests and 739 integration tests passing, zero failures,
and a proven upgrade path from RC2.1 with zero data loss.

Per-area proof levels for everything below: the
[RC3 90-area ledger](../rc3/RC3-90-AREA-LEDGER.md).

RC3 is the breadth release. Every part of the system now exists and
works at least at a proven first level, and — just as important —
nothing in it claims to have done something it hasn't. Where a
real-world step hasn't been run yet, these notes say so.

## What's new in RC3

**Built-in grammar checking.** A real grammar engine now runs inside
the editor, locally — no account, no cloud, no per-seat fee. It is
strong on spelling and mechanics. Measured honestly, it still misses
most subject–verb agreement errors; the engine choice for the next
release is an open decision, and the measurements behind it are in
the project record.

**A shop that can actually sell.** The full buying journey works end
to end: browse, cart, checkout, receipt, order tracking. Shops can be
stocked three ways — your own inventory, dropshipping suppliers, or
affiliate products — through one storefront. Card, Bitcoin, and PYUSD
payment paths are built; live payment processing activates with the
seller's own credentials.

**Creator Earnings.** Nine ways creators earn — memberships, digital
products, tips, services, sponsorships, licensing, affiliate income,
ads, and representation — now feed one Earn Center with one honest
statement that never mixes money collected, money owed, and money
merely reported. Sandbox-proven; live money rails activate per
creator.

**Social posting on twelve platforms — with honest receipts.**
YouTube, TikTok, X, Facebook, Instagram, Threads, LinkedIn, Bluesky,
Mastodon, Discord, Telegram, and Pinterest all post through one
approval-gated queue. RC3's final social pass audited every platform
for a subtle failure — claiming "published" without proof — and fixed
every case found: a post is only recorded as published when the
platform confirms it, and the saved link is the platform's real link
or no link at all. Creators can now connect their own YouTube channel
for publishing directly from Renegade.

**Privacy that actually deletes.** Account deletion and data
retention now work end to end — previously, deletion requests were
accepted and quietly never completed. That defect is closed and
proven.

**Sites that can talk to each other.** Renegade sites can form
signed, revocable trust relationships; federation works in a bounded
demonstration; the GraphQL API is proven alongside REST.

## Known limits, stated plainly

- Live posting to real social accounts is verified against platform
  stand-ins, not yet against live accounts; a real YouTube upload
  awaits the operator's channel setup, and TikTok posting at scale
  awaits TikTok's app approval.
- Federation between public sites is demonstrated locally; public
  interoperability is not yet verified.
- Managed hosting is not built yet. The decision is made — it gets a
  halfway build in RC4 (provisioning, updates, backups) — and the
  free self-hosted core remains the full-power path meanwhile.
- Recurring checkout cannot be exercised in the sandbox environment,
  and print-on-demand is proven against an emulator, not a live
  printer.

## Upgrading

Upgrading from RC2.1 is rehearsed and proven: all database updates
apply cleanly, work left pending across the upgrade completes exactly
once, and no data is lost.

## What RC4 will be

RC4 takes every one of the 90 feature areas to full operational
proof — no exclusions — with real-world receipts replacing stand-ins
wherever RC3 used them, and hardens into the 1.0 release.
