# PERF-08 — Bench

Component-level A/B bench: `bench-perf08.tsx` in this directory,
run with `npx tsx docs/v1/perf/evidence/PERF-08/bench-perf08.tsx`.
Every "legacy" algorithm is copied verbatim from the component as
it stood on the lane base (`bb9ccab`); every "PERF-08" figure runs
the shipped replacement on the same deterministic fixture. Figures
are medians after warmup on this rig; three full runs were taken
and the spread is reported as a range. Raw final run:
`metrics.json` in this directory.

This lane measures client render cost, not request cost: the
PERF-00 request bench does not apply, and PERF-06's published
public-article figure (112.1 DB calls/req) is untouched. PERF
budgets remain PROVISIONAL — no budget PASS is claimed anywhere in
this lane.

## Calendar grid (CalendarCenter)

Fixture: 200 entries × 42 month-grid cells, America/Chicago.

|                                        | Legacy    | PERF-08               |
| -------------------------------------- | --------- | --------------------- |
| Intl formatters constructed per render | 8,400     | ≤ 1 per zone (cached) |
| ms per grid render                     | 794–1,034 | 0.53–0.81             |

Parity is proven by unit characterization: bucket contents equal
the legacy per-cell filter for every day key across five zones,
including DST spring-forward/fall-back instants.

## Draft autosave signature (DraftAutosave)

Fixture: 122 form fields; rich-text body of 1,200 paragraphs
(128 KB serialized) and a large variant of 12,000 paragraphs
(1.26 MB serialized). The timed quantity is the per-render cost of
computing the change signature itself (both versions pay it on
every render of the autosave component, which subscribes to the
whole form).

| Document | Legacy JSON.stringify | PERF-08 identity signature |
| -------- | --------------------- | -------------------------- |
| 128 KB   | 0.37–0.42 ms          | 0.02–0.18 ms               |
| 1.26 MB  | 3.89–5.69 ms          | 0.02 ms                    |

The legacy cost scales with document size; the identity signature
is flat. Change-detection semantics are pinned by unit tests
(primitive change, immutable object replacement, field add/remove,
type discrimination).

## Social queue row lookups (SocialCommandCenter)

Fixture: 100 queue rows × 200 external posts × 200 publish
attempts, one render of the persisted-queue table.

|                                      | Legacy per-row `find` | PERF-08 indexed |
| ------------------------------------ | --------------------- | --------------- |
| ms per render                        | 0.32–0.40             | 0.03–0.05       |
| index build (once per source change) | —                     | 0.08–0.23 ms    |

Parity: the indexed lookup returns the identical object the
legacy `find` returned on every fixture row, including
duplicate-variant first-match and cross-key earliest-index cases
(unit characterization).

## Media picker list (MediaPicker)

Fixture: the 5,000-item result set the library endpoint can
return, rendered with the real list component to static markup.

|                  | All rows (legacy) | 60-row window (PERF-08) |
| ---------------- | ----------------- | ----------------------- |
| ms per render    | 78–126            | 0.76–1.49               |
| HTML bytes       | 592,823           | 6,923                   |
| items in the DOM | 5,000             | 60                      |

"Show more" reveals the next 60 in place; order and selection
semantics are unchanged (unit tests pin both).

## Media command-center filter (MediaCommandCenter)

Fixture: 1,000 assets (the endpoint cap), a search query matching 313. Per-pass cost is **parity** (legacy 0.19–0.20 ms, indexed
0.16–0.27 ms; index build 0.12–0.41 ms once per asset set). The
fix's value is not per-pass speed: the pass now runs only when
its inputs change (`useMemo`) instead of on every render of the
center, and the rendered table is bounded by progressive reveal
(100 rows initially, "Show more" in place). Result ids and order
are identical to the legacy filter across 11 filter combinations
(unit characterization).

## Recipe validation (MediaEditWorkspace, audit B-F8)

Fixture: a max-size valid recipe (16 clips, 150 captions,
12 layers). One `recipeSchema.safeParse` = 0.96 ms median.

|                                                      | Parses | ms   |
| ---------------------------------------------------- | ------ | ---- |
| Legacy per keystroke (render body + autosave effect) | 2      | 1.29 |
| PERF-08 per recipe change                            | 1      | 0.96 |
| PERF-08 per render, recipe unchanged                 | 0      | 0    |

The workspace re-renders for many reasons besides recipe edits
(playhead updates at video `timeupdate` rate among them); every
such render previously re-paid the parse while dirty.

## Behavior fixes (not benched)

- **Telemetry dashboard double-fetch**: the loader set the very
  state it depended on, guaranteeing two dashboard fetches on
  first load. Now exactly one; the loader is parameterized and
  sequence/abort guarded.
- **MediaCommandCenter tab refetch**: the mount effect depended
  on `tab`, which the fetch never used — every tab switch
  refetched the full library (up to 1,000 assets). Removed.
- **Audience CRM search race**: one unguarded fetch per keystroke;
  out-of-order responses could overwrite newer results. Now
  250 ms debounce + AbortController + latest-wins sequencing
  (the same idioms MediaPicker and EmailComposer already used).
