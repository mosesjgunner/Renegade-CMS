# V1-16 requirements and existing callers

| Requirement       | Observed source                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INV-10            | `src/modules/creator-catalog/service.ts` provides stage, apply, list, search and export. The integration suite calls them directly. No production caller of the stage/apply/list/search/export functions was found. The manifest accepts article, video, audio, gallery and link. It explicitly refuses podcast episodes and member roster records. |
| INV-02            | `src/app/(frontend)/api/events/[id]/rsvp/route.ts` wires member POST/DELETE. The public catch-all event renderer still links to the external registration URL. No production callers of RSVP count/list were found. The route does not establish anonymous registration for open events.                                                            |
| CE-12 / T24 / T26 | `src/app/(frontend)/api/admin/earn/sponsorships/route.ts` calls `discoverCoPromotion`. The existing ads/rights suite covers opt-in/out. The network unit suite has a synthetic 10-show fixture. The full two-site operator and multi-show permissions journey remains open.                                                                         |
| Career catalog    | `creator_catalog_items` stores durable keys, provenance and an optional canonical work reference. Existing fixtures do not establish that the operator imports, edits and publishes a linked mixed catalog through search, site, feeds and offers.                                                                                                  |

Ghost's reference confirms that its member CSV can carry Stripe customer IDs and newsletter flags. That is a separate migration contract from importing a catalog of works. [Ghost member import](https://ghost.org/help/import-members/)

Riverside's reference describes per-device capture, independently recorded tracks and a local backup during uploads. That informs the V1-17 browser/device test, while catalog discovery in V1-16 needs canonical references to shows and episodes. [Riverside recording](https://riverside.com/recording)

The shop's `/admin/catalog` imports products. `/studio/catalog-release` manages creator media releases. Both use their own services. The career-manifest functions remain without a production caller.

The earlier [RC3-12 report](../../../rc3/evidence/RC3-12/RESULT.md) explicitly limits its claims to service proof and defers browser, podcast and entitlement wiring.
