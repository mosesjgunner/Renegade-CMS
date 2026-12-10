# Visual regression harness (PERF-09)

Screenshot comparison for the public shell, kept **outside the release
gate** on purpose: the gate's Playwright config only loads
`tests/browser`, and a screenshot spec without committed baselines
would fail its first gated run instead of proving anything.

## Baseline procedure (build-capable host required)

The production build does not complete on the 6 GB authoring rig
(OOM), so baselines are generated where the build fits:

1. `npm ci && npm run build`
2. Prepare the acceptance database the same way the browser gate does
   (`src/scripts/verify-browser.ts` documents the machinery; the
   harness reuses `tests/browser/global-setup.ts` for fixtures).
3. First run — generate baselines:
   `npx playwright test --config playwright.visual.config.ts --update-snapshots`
4. Review every generated PNG by eye (default theme, both bundled
   themes if the fixture site can be switched, light + dark scheme),
   then commit the `*-snapshots/` directory next to the spec.
5. Later runs compare:
   `npx playwright test --config playwright.visual.config.ts`
   A failure prints the diff image under `test-results/`.

## Tolerance

`maxDiffPixelRatio: 0.01` (config): absorbs cross-host font
rasterization and anti-aliasing. Anything structural — a moved block,
a recolored surface, a missing region — changes far more than 1% of
pixels. If a capture proves volatile (timestamps, rotating content),
mask that element in the spec (`mask: [page.locator(...)]`) and note
why here rather than raising the global tolerance.

## Promotion criteria

This harness may join the release gate only when all three hold:
baselines are committed and were eyeballed at generation time; one
full green run exists on the exact gated build; and a PERF-15 or
UX-17 decision records the promotion. Until then it is an opt-in
check, and PERF-09 reports it as NOT RUN.
