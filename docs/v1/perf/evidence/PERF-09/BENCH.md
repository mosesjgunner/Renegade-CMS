# PERF-09 — Bench

Two measurements, both taken on this rig with the lane's own
harnesses in this directory. PERF budgets remain PROVISIONAL — no
budget PASS is claimed anywhere in this lane.

## 1. Discussion tree build (PERF-08 B-F11, folded in)

`bench-perf09.tsx`, run with
`npx tsx docs/v1/perf/evidence/PERF-09/bench-perf09.tsx`.
Fixture: deterministic threads (one root per six posts, chained
replies, orphan parents), medians of 15 runs, three full repetitions.

Before this lane, `ForumThreadView` and `CommentSection` called
`discussionRows()` — an O(n) map + recursive tree build — inline in
the render body, so the build re-ran on **every** render, including
every keystroke in the reply/edit boxes. After: `useMemo` on the
posts/comments array identity; a keystroke render reuses the rows.

| Posts | Build per render (before) | Memoized reuse per render (after) |
| ----- | ------------------------- | --------------------------------- |
| 200   | 0.198–0.206 ms            | ~0.015 ms                         |
| 1,000 | 0.475–0.703 ms            | 0.011–0.048 ms                    |
| 5,000 | 5.0–6.0 ms                | 0.07–0.15 ms                      |

At a 5,000-post thread that is ~5–6 ms of main-thread work removed
from every keystroke. `discussionRows` itself is unchanged; its
output is unit-pinned by
`tests/unit/rc1-10b-discussion-operations.test.ts`.

## 2. Global public CSS (compiled)

`compile-css.mjs` compiles `src/app/(frontend)/styles.css` through
the app's own PostCSS pipeline (postcss + @tailwindcss/postcss —
the same plugins as `postcss.config.mjs`, Tailwind v4 automatic
content scan), A/B against the lane base through the identical
pipeline. This measures the generated global stylesheet without a
Next production build, which OOMs on this rig.

|                       | Before  | After   |
| --------------------- | ------- | ------- |
| Compiled bytes (raw)  | 134,546 | 134,944 |
| Compiled bytes (gzip) | 18,692  | 18,684  |

Transfer impact is **neutral** (gzip −8 B). Raw bytes grew +398
because the starter.css changes carry explanatory comments, which
production minification strips; the authored-file delta is dead-code
removal (2 unused palette variables, a duplicated rule) against
longer `color-mix()` expressions replacing decomposed rgba literals.
This lane claims **no CSS byte win**: its CSS changes are contract
and correctness fixes (token-derived colors, consumed variables),
measured by the ratchets in
`tests/unit/perf09-css-ratchets.test.ts`, not by size.

## Not measured here

- Production-build bundle/CSS figures: the build OOMs on this rig;
  PERF-07's bundle gate remains the build-side instrument and CI
  arbitrates.
- Screenshot/visual comparison: harness ships in `tests/visual/`
  (outside the gate), baselines not yet generated — NOT RUN, see
  `tests/visual/README.md` for the procedure and promotion criteria.
- Interaction traces on live surfaces: same build constraint; the
  discussion bench above is the component-level substitute, in the
  PERF-08 bench tradition.
