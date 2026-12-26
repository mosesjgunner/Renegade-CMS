# Product guide

Renegade is a self-hosted Content and Media Operating System. The idea is to keep the website, content, audience and operation in one installation, so the journey from an idea to a functional business requires fewer tools and less friction. The free core is AGPL-3.0-or-later; external services are optional and require their own configuration and terms.

## Getting started

1. Start and secure your own installation; see [Operator guide](OPERATIONS.md).
2. Open the setup screen to enroll the owner and keep recovery material securely offline.
3. Create a site and choose a starter or build its pages in the visual editor. Review drafts, publication state and public visibility before publishing.
4. Add the media, forms, audience or commerce features actually needed by that site. A local fixture or capability switch does not prove an external account is connected.
5. Use the site's quality, discovery and launch checks to find practical problems. Automated results are not accessibility, security or compliance certification.

## Product workspaces

This is a map of source-owned areas, not a claim that every feature is production-proven.

| Area                      | Purpose                                                                                                                               | Source                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Site and presentation     | Native page layouts, starter templates, owned media and editor-to-publish workflows                                                   | [presentation](../../src/modules/presentation/), [starters](../../src/modules/starters/)                                                                                             |
| Publication and content   | Editorial material, releases, scheduling and public discovery                                                                         | [editorial](../../src/modules/editorial/), [publications](../../src/modules/publications/), [calendar](../../src/modules/calendar/), [public](../../src/modules/public/)             |
| Media and creator tools   | Asset library, image/graphics tools, podcast and video workflows; full nonlinear video editor is not complete                         | [media](../../src/modules/media/), [creator studio](../../src/modules/creator-studio/), [podcast studio](../../src/modules/podcast-studio/), [graphics](../../src/modules/graphics/) |
| Audience and distribution | Subscriber consent and communications, forms, email and social workflows; live destinations require independent provider verification | [audience](../../src/modules/audience/), [email](../../src/modules/email/), [social](../../src/modules/social/)                                                                      |
| Community and commerce    | Member identity, community, membership/commerce and entitlement workflows; real settlement is provider-dependent                      | [community](../../src/modules/community/), [identity](../../src/modules/identity/), [commerce](../../src/modules/commerce/), [monetization](../../src/modules/monetization/)         |
| Site operations           | Quality, permissions, extension connections, migrations, backup, recovery and optional hosting foundation                             | [site health](../../src/modules/site-health/), [quality](../../src/modules/quality/), [operations](../../src/modules/operations/), [extensions](../../src/modules/extensions/)       |

## Moving an existing site

Use the documented [import and export](../IMPORT_EXPORT.md) workflow, review its source-specific capabilities and restrictions, and import into a staged site before any public cutover. An export-based migration cannot reliably reproduce arbitrary proprietary code, paid subscriptions, private records or every third-party integration. Check the adapter's actual contract and receipts before promising fidelity.

## Further reading

- [Release status and proof](STATUS.md)
- [Public API and webhooks](../PUBLIC_API_WEBHOOKS.md)
- [Security policy](../../SECURITY.md)
