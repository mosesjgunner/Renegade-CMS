#!/usr/bin/env python3
"""Corpus regression harness for the custom grammar rules.

Runs rules.check_text over BOTH labeled corpora (fixtures in
tests/fixtures/grammar/) and asserts per-category floors. The corpora
are fixtures, not tuning sources: the tuning corpus (170 sentences)
backs the original bake-off measurement, and the blind corpus (170
sentences, frozen 2026-12-02 before any run against it, SHA-256
23d829adccf3db691f8f789aed936c25fa7672c7a09f6c80c307f65b311d9890)
backs the held-out validation. If a number below the floor moves, the
rules regressed — do not edit a corpus to make it pass.

Scoring matches the bake-off: a sentence counts as detected when the
rules report >= 1 finding anywhere in it; the clean false-positive
rate is the share of clean controls with >= 1 finding.

Measured values for this layer alone (spaCy 3.8.18 / en_core_web_sm
3.8.0) — floors sit just under them:

  corpus   SVA    splice  punct   homophone  clean FP
  tuning   20/20  20/20   20/20   15/20      0/30
  blind    20/20  18/20   19/20   9/20       0/30

Usage:  python3 test_rules.py [fixtures-dir]
Requires: pip install -r requirements.txt
Exit code 0 = all floors hold; 1 = a floor broke (details printed).
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rules import check_text  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_FIXTURES = os.path.join(HERE, '..', '..', 'tests', 'fixtures', 'grammar')

# category -> (floor, measured) per corpus; clean is a false-positive ceiling.
FLOORS = {
    'corpus-tuning.json': {
        'agreement': 19, 'splice': 19, 'punctuation': 19, 'homophone': 13,
        'clean_fp_max': 0,
    },
    'corpus-blind.json': {
        'agreement': 19, 'splice': 17, 'punctuation': 18, 'homophone': 8,
        'clean_fp_max': 0,
    },
}
CATEGORIES = ['spelling', 'agreement', 'article', 'splice', 'homophone',
              'capitalization', 'punctuation']


def run_corpus(path):
    corpus = json.load(open(path))
    per = {}
    fp = clean_total = 0
    for cat, sentences in corpus.items():
        detected = 0
        for text in sentences:
            if check_text(text):
                detected += 1
        if cat == 'clean':
            fp, clean_total = detected, len(sentences)
        else:
            per[cat] = (detected, len(sentences))
    return per, fp, clean_total


def main():
    fixtures = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_FIXTURES
    failures = []
    for name, floors in FLOORS.items():
        per, fp, clean_total = run_corpus(os.path.join(fixtures, name))
        print(f'== {name} (custom rules alone)')
        for cat in CATEGORIES:
            detected, total = per.get(cat, (0, 0))
            line = f'  {cat:<15} {detected}/{total}'
            if cat in floors:
                ok = detected >= floors[cat]
                line += f'  floor {floors[cat]}: {"OK" if ok else "BROKEN"}'
                if not ok:
                    failures.append(f'{name} {cat}: {detected} < floor {floors[cat]}')
            print(line)
        ok = fp <= floors['clean_fp_max']
        print(f'  clean FP        {fp}/{clean_total}  ceiling {floors["clean_fp_max"]}: '
              f'{"OK" if ok else "BROKEN"}')
        if not ok:
            failures.append(f'{name} clean FP: {fp} > ceiling {floors["clean_fp_max"]}')
    if failures:
        print('\nREGRESSION — floors broken:')
        for failure in failures:
            print(' -', failure)
        return 1
    print('\nAll floors hold.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
