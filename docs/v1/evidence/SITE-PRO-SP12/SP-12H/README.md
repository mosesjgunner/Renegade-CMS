# SP-12H hosted platform extraction — local acceptance matrix

The existing legacy migration workstation and media store are the only destination
authority. All four integrations accept explicit versioned operator-supplied
snapshots, require the global operator, stage native drafts in an isolated site,
and separately verify and activate. The source systems are never mutated.
The table shows the documented source capability and this implementation boundary,
not proof that a live account or source site has been accessed.

| Source                                                                                                      | Documented acquisition path                                                                                | Renegade local boundary                                                                                                       | Local evidence                             | Live blocker                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Webflow                                                                                                     | Data v2 site, collection schema, published live CMS items; offset/total and locale/refs                    | Reviewed public primary-locale snapshot; native posts/pages, tags and local images                                            | [Webflow](WEBFLOW-DATA-SNAPSHOT.md)        | Owner-authorized site token, CMS read/information scope/entitlement, applicable terms, rate budget, actual complete source and anonymous receipts                                          |
| Wix                                                                                                         | Data v2 native collection details, Query Items and Query Referenced Items                                  | Reviewed published-only CMS snapshot; exact site/schema/query/field receipts; non-native/restricted content rejected          | [Wix](WIX-DATA-SNAPSHOT.md)                | Owner-authorized site identity and Data read scope, account entitlement, current terms/budget, complete real source reference capture                                                      |
| Framer                                                                                                      | Server API, inspected SDK 5.2.1, getProjectInfo/getCollections/Collection.getFields/getItems               | Reviewed user-managed public CMS capture; no SDK transport or provider dependency                                             | [Framer](FRAMER-CMS-SNAPSHOT.md)           | Owner-approved project binding and credential/use scope, entitlement, terms/budget, real anonymous field and asset receipts; project credential may allow writes, so no unapproved SDK use |
| Squarespace                                                                                                 | Published site WordPress-format XML export, one blog; unsupported page types require manual reconstruction | Reviewed local WXR wrapper only; public posts/pages, referenced terms, local authorized images                                | [Squarespace](SQUARESPACE-WXR-SNAPSHOT.md) | Owner's authorized eligible public-site export, verified real WXR shape and anonymous access/rights receipts                                                                               |
| Hosted layouts, scripts, apps, custom CSS, restricted private/account content, comments/membership/commerce | No general portable or authorized content extraction guarantee                                             | Not imported by these adapters; explicitly reviewed native reconstruction, commerce requires separate Commerce owner contract | See individual limitations                 | Separate owner-approved scope and source rights; no provider bypass                                                                                                                        |

## Provider eligibility and cost checklist

Before a separate real provider capture: verify operator ownership/permission,
specific source identity and selected project/site, plan/entitlement, read scopes
and absence of source mutation, rights to export and reuse each selected asset,
applicable provider terms and retention, rate/credits/budget and stop condition,
complete pagination/refs and primary locale, and observed anonymous route/field/asset
evidence. No live traffic or paid request is authorized by this pass. Source transport
retry/backoff and live quota behavior are NOT VERIFIED; these offline adapters never
make a request and cannot establish those facts. Destination preflight/replay,
authorization, draft isolation and revision-guarded rollback are tested by local
PostgreSQL/browser receipts. 1 MiB input and 25 MiB supplied-media limits apply.
No real large-scale, 2-vCPU/4-GiB workload or production LCP certification is claimed.

Disabling or not configuring any provider leaves Renegade's native content and
existing legacy import paths available. There is no new provider registry, key,
background worker, or persistent provider account. Hosted visual fidelity and
entire-site migration are not claimed. This is a local implementation checkpoint;
live provider acceptance remains blocked until approved real inputs are supplied.
