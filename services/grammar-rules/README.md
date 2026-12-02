# Renegade grammar rules service

The custom-rules layer of the grammar stack (see
`docs/editorial/GRAMMAR_ENGINE.md` for the full story). A small
localhost HTTP service wrapping a spaCy dependency-parse rule set:
subject-verb agreement first, then comma splice, homophone confusion
sets, and punctuation patterns.

## Run

```sh
pip install -r requirements.txt
python3 server.py            # 127.0.0.1:8077 (GRAMMAR_RULES_HOST/PORT override)
```

or with Docker:

```sh
docker build -t renegade-grammar-rules .
docker run -p 8077:8077 renegade-grammar-rules
```

## API

- `GET /health` → `{"ok": true, "engine": "renegade-grammar-rules"}`
- `POST /check` with `{"text": "..."}` →
  `{"findings": [{"rule", "category", "message", "span": {"start", "end"}, "spanText", "suggestions"}]}`

Spans are character offsets into the submitted text. The service is
optional: when it is not running, grammar checks degrade to
LanguageTool alone or to the bundled Harper floor.

## Regression harness

```sh
python3 test_rules.py        # both corpora, per-category floors
```

The corpora live in `tests/fixtures/grammar/` and are fixtures, not
tuning sources — see the harness header before touching a rule.
