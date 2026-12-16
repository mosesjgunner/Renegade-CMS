# SOI-13A — Owner real-device test matrix (F16 / M5 / M12)

**Status: NOT RUN — prepared for the owner, 2026-12-15.**

Everything in this matrix needs Matthew's own devices, browser and
X account. No row has been executed by the build lane; no result is
claimed. Automated contract tests (unit + integration) cover the
deterministic halves of these journeys against local fixtures — X
itself is only ever tested manually, never with automated website
interactions (SOI-13A §5).

For each row record: date, device, OS version, browser + version,
X app version (or "browser only"), signed-in account handle,
payload shape where relevant, observed result, screenshot (no
secrets, no tokens), and any blocked case verbatim.

## A. Assisted publish journey (F01/F02)

| #   | Case                                         | Expected                                                                          |
| --- | -------------------------------------------- | --------------------------------------------------------------------------------- |
| A1  | Desktop Chrome: prepare a package, Open in X | Composer pre-filled with caption; destination in the URL field; link present once |
| A2  | Desktop Firefox / Edge / Safari: same        | Same; note any prefill differences                                                |
| A3  | Mobile browser, no X app installed           | Composer opens in web X; manual attach works from saved media                     |
| A4  | Android Chrome with X app installed          | Intent hands off to app or web per OS choice; nothing auto-posts                  |
| A5  | iOS Safari with X app installed              | Same honesty: operator confirms inside X                                          |

## B. Native share shapes (M2 — EXPERIMENTAL until these rows run)

| #   | Case                                                            | Record                                                        |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------- |
| B1  | Android Chrome → Share image + link (shape A: URL in text) to X | Image present? URL present + clickable? Duplicated? Alt text? |
| B2  | Android Chrome → shape B (separate URL field) to X              | Same four checks                                              |
| B3  | iOS Safari → shape A to X                                       | Same four checks                                              |
| B4  | iOS Safari → shape B to X                                       | Same four checks                                              |
| B5  | Cancel the share sheet                                          | Item preserved; state stays ready/opened; fallback offered    |
| B6  | Share to a non-X target                                         | Behavior noted; no X-specific claim made                      |

## C. Media + link assembly (M1/M3/M5)

| #   | Case                                                  | Expected                                                                                     |
| --- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| C1  | One JPEG + link via universal fallback (no share API) | Copy caption+link, save image, open intent, attach manually, link clickable in posted result |
| C2  | Multiple images                                       | All files save with exact filenames; attach in X                                             |
| C3  | One supported video                                   | Same path; note size/duration limits observed                                                |
| C4  | Non-ASCII / emoji caption                             | Text survives round-trip byte-identical                                                      |
| C5  | Copy alt text per image                               | Alt text pastes into X's description field                                                   |

## D. Native scheduling (F06)

| #   | Case                                       | Expected                                                                                    |
| --- | ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| D1  | Schedule in X's composer for a future time | Renegade requested vs reported times recorded distinctly; post appears at the X-chosen time |
| D2  | Withdraw content in Renegade after handoff | Operator alerted to cancel in X; Renegade claims no remote deletion                         |

## E. Engagement capture (F08/F09)

| #   | Case                                                                                      | Expected                                                |
| --- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| E1  | Share an X post to the installed Renegade PWA (when a manifest exists) / paste on desktop | Work item created after explicit review; no auto-import |
| E2  | Reply via workbench reply intent                                                          | Composer targets the exact post; operator sends in X    |

## F. Link cards (M4/M09/M10)

| #   | Case                                               | Expected                                                                                                        |
| --- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| F1  | Paste a public destination URL into the X composer | Card renders with the page's OG image/title (rendering is X's choice; the local preview is labeled "estimated") |
| F2  | A private/held destination                         | No metadata leaks; the visible body URL + manual attachment path remain the fallback                            |

## Blockers / notes

- B-rows decide whether native combined sharing graduates from
  EXPERIMENTAL; until then the M3 fallback is the supported path.
- Live posting happens only on the owner's authorized test account
  with public test assets; no API purchases are needed or permitted
  for any row here.
