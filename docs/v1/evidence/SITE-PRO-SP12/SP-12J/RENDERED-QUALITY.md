# SP-12J — local rendered quality, repair journeys and starter diagnostics

## Scope and disposition

- INSPECTED/TESTED: the native rendered audit, persisted findings, site-scoped repair routing, published page editor journey, and actual locally installed starter sites.
- TESTED: four industries in Chromium on Next 16.5.2 with PostgreSQL 17.6, synthetic local sites, default-off network integrations. Existing legacy finding keys remain readable. Site-scoped keys are distinct; only a complete recheck closes a same-site finding.
- NOT VERIFIED: production bundle/field Core Web Vitals, global device/network matrix, manual accessibility certification, live PageSpeed Insights/CrUX/Observatory or other provider/account. The opt-in loopback benchmark is not an external service or a guarantee of production latency.

## Actual repairs and negative cases

1. Detect skipped rendered headings and distinguish an omitted image alt from a valid empty decorative alt. The local browser journey published an H1→H3 mistake, measured the axe heading-order failure, used the finding's authoritative native builder repair target, changed H3 to H2, saved, republished, and rechecked. The published heading and axe finding changed, and the persisted same-site finding resolved. A draft remained unavailable to anonymous visitors before publication. Unsafe repair URLs, foreign scope and incomplete checks cannot assert closure.
2. Correct starter image dimensions using a bounded canonical same-site lookup. Project only matching media ID and verified local dimensions; do not trust caller-supplied dimensions or expose private/foreign media. A single lookup is reused per distinct image. Replacement checks remain in the existing media policy; the media route independently authorizes delivery. Original hero SVG ratio 1200×800 now matches the HTML width/height instead of guessing 1600×900.
3. The first image repair alone did **not** improve CLS. Real PerformanceObserver source rectangles proved that the main container moved upward 178.375 CSS pixels (y526.844→348.469) when the mobile menu collapsed on hydration. The server used to render its panel expanded and then close it on mount. Use a native initially closed details/summary disclosure instead, so mobile navigation is stable before hydration and functional with no script. Enhanced keyboard focus, Escape, current route and drawer focus cycle remain. The local-services test actually opened the menu via Enter with JavaScript disabled.

## Executed proof

- Initial quality/audit: 31 focused unit tests, 20 distinct PostgreSQL checks across runs, 232 fresh migrations on the Google foundation, actual published heading→native editor→repair→reaudit Chromium journey (1/1). The legacy direct-persistence test was corrected to supply the authoritative document repair mapping and passed on rerun.
- Dimension/resolution: 25 focused unit checks (composition, image credit, image layout); final navigation/image regression run 40 focused unit tests passed.
- Four final local starter browser checks: 4/4, approximately 5.1 minutes total. Each installed the actual starter, visited it as an anonymous mobile user (390×844, reduced motion) five times in fresh browser contexts and five repeat navigations, with network restricted to loopback. HTTP cache is disabled by routing, so “repeat” means same browser context/server, not browser-cache performance. Each checks intrinsic hero image aspect ratio, visible keyboard focus, no horizontal overflow, zero external requests, and no serious/critical automated axe violations.
- Optional pinned Lighthouse 13.9.1 local mobile lab run per starter (development server); axe-core 4.14.1. The benchmark records actual CLS, LCP, navigation, TTFB, transferred/script bytes and a two-frame scheduling proxy; the last is explicitly not INP.

## Local measurements

All 40 final cold/repeat observations and all four Lighthouse runs recorded **CLS 0**. Baselines had cold median 0.1442–0.1538 and Lighthouse 0.1462–0.1562. The benchmark fails if an observation or Lighthouse exceeds CLS 0.1.

| Starter               | Baseline cold CLS | Final cold/repeat median LCP (ms) | Final cold/repeat median TTFB (ms) | Lighthouse LCP (ms) | Lighthouse CLS | Dev lab performance / accessibility |
| --------------------- | ----------------: | --------------------------------: | ---------------------------------: | ------------------: | -------------: | ----------------------------------- |
| Local services        |            0.1442 |                        1256 / 736 |                         1109 / 595 |                 967 |              0 | 0.69 / 1.0                          |
| Restaurant/cafe       |            0.1538 |                       1872 / 1652 |                        1729 / 1437 |                 945 |              0 | 0.71 / 1.0                          |
| Creator portfolio     |            0.1442 |                       2304 / 1176 |                        1661 / 1030 |                 946 |              0 | 0.68 / 1.0                          |
| Professional practice |            0.1538 |                        1436 / 924 |                         1267 / 747 |                 979 |              0 | 0.71 / 1.0                          |

No axe violations in any of the four final fixtures. Three contrast nodes in each of the first three fixtures required manual review (not a clean manual accessibility certificate); professional practice had no incomplete findings. Dev-only Lighthouse TBT remains 4229, 1645, 4749 and 1376 ms respectively; production performance is not verified, and these numbers are not presented as production budgets passing.

## Reproduction

Use a disposable migrated/seeding-enabled PostgreSQL release-acceptance database and the existing browser rig, with local fixture mode enabled. Run the heading journey using `npm run test:browser -- tests/browser/sp12j-rendered-quality.spec.ts`. For the optional benchmark, install Lighthouse 13.9.1 separately as dev tooling (not a runtime dependency), set `SP12J_BENCHMARK=1`, `SP12J_LIGHTHOUSE_BIN` to its executable, and `CHROME_PATH` to a local Chromium binary for Lighthouse. Run `npm run test:browser -- tests/browser/sp12j-starter-diagnostics.spec.ts` using the fixed loopback origin. Without the optional Lighthouse executable, the same actual browser measurement and axe/no-script checks run, but Lighthouse is explicitly absent.

No real provider requests, accounts, keys, spend, customer data or externally hosted websites were used.
