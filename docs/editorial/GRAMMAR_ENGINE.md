# Grammar engine — Harper floor + LanguageTool/custom-rules deep layer

Grammar (area #7) is built into Renegade and always local: no text
leaves the install for a check, and no install requires an external
service. Since owner call #2 (Dec 2, 2026) the engine is a two-layer
stack:

| Layer          | What it is                                                           | When it runs                                                   |
| -------------- | -------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Floor**      | Harper, bundled with the product, in-process WASM                    | Always available; runs whenever the deep layer does not answer |
| **Deep layer** | LanguageTool (self-hosted sidecar) + Renegade's custom rules service | When the sidecars are running (optional install components)    |

A grammar check asks the deep layer first. LanguageTool's findings
form the base and the custom-rules findings are layered on top
(span-overlap merge; the base wins ties). Harper is deliberately _not_
unioned into the deep result — measured, its false positives cost
more trust than its extra detections buy. If neither sidecar answers,
the check runs on Harper exactly as it always has. Degradation is a
ladder, never an error:

both sidecars → LT + rules · one sidecar → that one alone · none → Harper

## Why a custom rules layer at all

No stock local engine clears an enterprise bar, and on
subject-verb agreement — the category the owner personally misses
most — the best stock engine (LanguageTool) still misses half. The
custom layer is four targeted check families, built agreement-first:

- **Subject-verb agreement** — dependency-parse driven: the verb is
  judged against the subject head the parser attaches, so "The list
  of items are…" is caught on _list_. Handles attraction, indefinite
  pronouns (_each_, _neither_), collectives as singular (AmE),
  pluralia tantum (_scissors_, _pliers_), _data_ as plural, and
  _don't_ against a singular subject.
- **Comma splice** — two independent clauses joined by a comma alone
  (a blind spot of both stock engines: 1/20 and 0/20 measured).
- **Homophone confusion sets** — their/there/they're, your/you're,
  its/it's, and the classic pairs, judged by grammatical context.
- **Punctuation patterns** — possessive apostrophes, apostrophe-less
  contractions, uncomma'd lists, question tags, indirect questions,
  quote-introducing commas.

## Measured quality (Dec 2026, labeled corpora)

Detection = at least one finding on a sentence carrying a seeded
error; FP = share of correct sentences flagged. Two corpora of 170
sentences (7 error categories × 20 + 30 clean controls): the tuning
corpus behind the original bake-off, and a held-out **blind** corpus
frozen before measurement (SHA-256 pinned in
`tests/unit/grammar-deep.test.ts`).

| Engine                                           | Overall           | Agreement (SVA)   | Clean FP        |
| ------------------------------------------------ | ----------------- | ----------------- | --------------- |
| Harper alone (tuning / blind)                    | 57.1% / 51.4%     | 4/20 / 1/20       | 6.7% / 0.0%     |
| LanguageTool 6.6 alone (tuning / blind)          | 62.1% / 61.4%     | 10/20 / 7/20      | 3.3% / 3.3%     |
| **LanguageTool + custom rules (tuning / blind)** | **95.7% / 94.3%** | **20/20 / 20/20** | **3.3% / 3.3%** |

Known residue, stated plainly: semantic homophone distinctions
(_waist/waste_, _sail/sale_ as an event noun, _stationary/stationery_)
can still be missed — the blind run caught 14/20 homophones — and a
clean result means "no issues found", never "error-free". Every
suggestion stays a human accept/dismiss decision; nothing is
auto-applied. One observed quirk of the live stack: headline
fragments (a title like "Grammar live watch", where a word can read
as a verb with no subject) can draw an agreement finding from the
rules layer — the corpora are sentence prose, so this class is
outside the measured rates, and the dismiss button is the designed
answer.

## Running the sidecars (optional)

The base install does not change and does not grow: without the
sidecars, grammar is Harper, full stop. To enable the deep layer:

**With the compose profile** (from the repo root):

```sh
docker compose --profile grammar up -d languagetool grammar-rules
```

**Or manually:**

```sh
# LanguageTool 6.6 (Java 17+), listening on 8081
java -jar languagetool-server.jar --port 8081

# Custom rules service (Python 3.12), listening on 8077
cd services/grammar-rules
pip install -r requirements.txt
python3 server.py
# …or: docker build -t renegade-grammar-rules . && docker run -p 8077:8077 renegade-grammar-rules
```

Then point the app at them (defaults shown — with the defaults, no
configuration is needed at all when the sidecars run on the same
host):

| Variable                            | Default                 | Meaning                                                                                                       |
| ----------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `RENEGADE_GRAMMAR_LANGUAGETOOL_URL` | `http://127.0.0.1:8081` | LanguageTool base URL                                                                                         |
| `RENEGADE_GRAMMAR_RULES_URL`        | `http://127.0.0.1:8077` | Rules service base URL                                                                                        |
| `RENEGADE_GRAMMAR_DEEP_TIMEOUT_MS`  | `8000`                  | Per-sidecar answer timeout (a cold LanguageTool's first check loads language data and can take a few seconds) |
| `RENEGADE_GRAMMAR_DEEP`             | _(unset = on)_          | Set to `off` to disable the deep layer entirely                                                               |

**Footprint (measured):** LanguageTool ≈ 449 MB RSS (heap capped at
768 MB in our runs), the rules service ≈ 159 MB RSS, ~0.9 s for a
post-length deep check vs ~63 ms for Harper. Both fit comfortably
beside the app inside the 2 GB-class floor; Harper remains the
as-you-type-fast layer.

**Not adopted, on measurement:** LanguageTool's n-gram data pack
(+1.5 points, all homophone, for a ~9 GB download, 2× memory, ~10×
latency — and zero gain once the custom rules are layered). Do not
enable it expecting an agreement improvement; there is none.

## Maintaining the rules

The rules are product code (`services/grammar-rules/rules.py`) and
grow by accretion as users report misses — the same way
LanguageTool's own rule set grew. The corpora in
`tests/fixtures/grammar/` are regression fixtures, guarded by
`services/grammar-rules/test_rules.py` (per-category floors). Two
disciplines keep the numbers honest:

1. Never tune rules against the blind corpus; it is the held-out
   proof. If it is ever edited, its pinned hash fails the unit test
   and every blind number is void — commission a new blind set.
2. A rule change must hold every floor in `test_rules.py` on both
   corpora, including zero clean false positives from the rules
   layer.

The BYO-model deep proofread (the author's own key, per-check
opt-in) is a designed later leg, intentionally not built here; the
local stack above is complete without it.
