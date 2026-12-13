# SITE-04 CE-02 — Blind visual-scoring protocol (apparatus)

**Status: PREPARED.** The fixtures exist (CE-01, this sweep) and this
protocol is ready to execute. The scoring itself is an **OWNER LEG**:
it requires ≥2 independent human reviewers (CE-00 §6 item 3). Until
they score, every visual-quality claim for the SITE program is
**unverified** — AI critique may supplement the panel's work, it never
replaces it (draft §2.3).

## 1. Capture set

For each CE-01 fixture (F01–F03) and, when owner trials exist, each
matched competitor build of the same brief:

- Viewports: **320 / 375 / 768 / 1024 / 1280 / 1440** CSS px, full-page
  captures, plus a 200%-zoom reflow capture at 1280 and a
  reduced-motion capture set (same viewports, motion suppressed).
- States per fixture: home, one inner page, the form page, 404,
  search (where present), an empty state, an error state. No
  retouching, no selective cropping, no hiding of defects.
- Captures are taken on the same day, from production builds where
  they exist (dev-server captures are labeled as such and are
  provisional — the CE-04 precedent).

## 2. Anonymization

1. A coordinator who is **not** a scorer assembles the capture sets.
2. Each set is stripped of identifying marks where the brief allows
   (browser chrome removed; platform admin bars never captured;
   brand names in the fixture content are the brief's own, identical
   across sides by construction of the common content kit).
3. Sets are labeled with random codes (e.g. `K-7`, `M-2`) and their
   order is shuffled per dimension batch. The code key is sealed
   until all score sheets are submitted.
4. Scorers score independently; no discussion until sheets are in.

## 3. Rubric (frozen by CE-00 §5 — 8 dimensions, 1–5)

Anchors: 1 = broken/amateur, 3 = competent template, 5 = premium
custom work.

| #   | Dimension                    | What 5 looks like                                                | What 1 looks like                                |
| --- | ---------------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| 1   | Hierarchy / typography       | One clear reading order; type scale deliberate at every viewport | Competing headlines; arbitrary sizes             |
| 2   | Spacing / alignment          | Consistent rhythm; nothing crowds or drifts                      | Misaligned blocks; random gaps                   |
| 3   | Brand cohesion               | Palette/type/imagery read as one business everywhere             | Each page a different site                       |
| 4   | Image / art direction        | Imagery chosen, cropped and focal-pointed with intent            | Stock filler, stretched or orphaned images       |
| 5   | Responsive composition       | Each viewport composed, not just shrunk; nav survives many items | Overflow, crushed columns, broken nav            |
| 6   | Interaction polish           | Hover/focus/motion feel finished; reduced-motion still complete  | Dead states, jank, motion-dependent content      |
| 7   | Primary-action clarity       | The fixture's primary CTA is unmissable and honest               | CTA buried, or promises what the flow doesn't do |
| 8   | Non-happy-path state quality | 404/empty/error/search states are designed, on-brand, useful     | Raw framework defaults, dead ends                |

## 4. Score sheet (one per scorer per set)

```
Set code: ______  Scorer: __________  Date: __________
Dimension scores (1–5):  1:__ 2:__ 3:__ 4:__ 5:__ 6:__ 7:__ 8:__
Critical-journey note (any dimension where this set would lose a
customer on the fixture's primary journey): ____________________
Free notes: ____________________________________________________
```

## 5. Aggregation and the proposed gate

- Report per fixture: each dimension's individual scores, the mean,
  and the **disagreement range** (max − min) — disagreement is data,
  not noise to average away; any dimension with range ≥3 gets a
  recorded reconciliation note after unblinding.
- Critical capabilities are reported separately from totals (a high
  aggregate never hides a broken primary CTA).
- **PROPOSED gate (owner ruling outstanding — CE-00 §6 item 4):**
  average ≥4 across dimensions, no dimension <3, no material
  critical-journey inferiority. Until the owner rules, scores are
  reported as measurements against a proposed bar, never as PASS/FAIL
  against an adopted one.

## 6. Deterministic visual regression (companion, not substitute)

Once captures exist, a pixel-diff pass over consecutive candidate
builds (same fixtures, same viewports) with documented per-route
tolerances guards regressions between candidates. It detects
_change_, never _quality_ — the human panel remains the quality
instrument.
