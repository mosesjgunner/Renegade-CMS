# UX-14: Public accessibility and mobile review

This pass covers the bundled public shell and representative visitor routes. It does not establish WCAG conformance for Renegade, arbitrary site content or third-party themes.

## What changed

- The mobile menu expands in normal page flow instead of covering the page from a sticky header. It is a native disclosure, gives keyboard users a visible focus path, restores focus on Escape, and closes on internal navigation. Long branding and menu text wrap. An adjacent wordmark is the accessible name; its redundant logo image is decorative. The shared shell keeps its existing skip target and theme slots.
- The article date and discussion loading/empty text had low contrast in the two bundled themes tested. The corrected text uses a stronger tone, without replacing theme tokens or changing article content.
- Checkout and cart no longer label a failed read as an empty cart. They expose the error and retry only the cart read, restoring focus to the page heading on recovery. The existing pricing and payment paths are unchanged.
- Public commerce components import browser-safe currency helpers rather than taking a dependency on the catalog's server-side hash code. Formatting and validation rules are unchanged.

## Automated evidence

Run `npm run test:browser -- tests/browser/v1-ux14-public.spec.ts` in the seeded, disposable release browser environment. The fixture covers:

| Criteria sampled | Evidence |
| --- | --- |
| Bypass blocks and keyboard operation | The first Tab reaches the skip link; Enter moves focus past the navigation; the mobile disclosure is keyboard-operable and Escape restores focus. |
| Focus visibility, name/role/value, target size | Focus and visibility are checked for the skip link and mobile controls; the menu trigger is at least 44 CSS px high; the current route is exposed programmatically. The header also runs axe. |
| Reflow and motion | 320 CSS px viewport, long navigation labels, a short landscape viewport, and reduced-motion scrolling. The route sample includes home, article, archive, search, video archive, community, member sign-in, store, cart, checkout, and the RSS link/response. |
| Error identification and recovery | A simulated 503 on cart read is announced, never reported as empty, and retried against the actual local server. The retry makes no commerce mutation or payment request. |
| Additional automated WCAG signals | The per-route axe output is attached by the browser test. The sample gates article contrast in both bundled themes; other findings are recorded, not treated as conformance. The second theme is sampled on the same article, not across every route. |

## Unverified / manual evidence still needed

- Run phone and desktop journeys on agreed physical devices and browsers, including iOS Safari and Android Chrome. Verify actual browser zoom at 200%, text enlargement, real touch, dark mode and high contrast, target spacing, and visible/unobscured focus across the full journey.
- Run NVDA/Firefox, VoiceOver/Safari and TalkBack/Chrome (or the agreed support matrix). Record the announcements for the skip target, disclosure/current page, empty-versus-unavailable cart and form errors. Confirm behavior with screen readers rather than inferring it from DOM roles.
- Audit real published media alternatives and caption controls, signed-in community and passkey journeys, a populated checkout and hosted payment handoffs, and the administrative custom widgets/editor. Existing admin accessibility tests are not blanket evidence of this pass.
- Record criterion, environment, observed result, exception and blocker in the accessibility matrix before claiming any conformance. PERF retains the quantitative budgets.
