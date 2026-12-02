#!/usr/bin/env python3
"""Renegade custom grammar rules — production service module.

The rule layer of the adopted grammar stack (owner call #2, Dec 2, 2026):
LanguageTool (sidecar) + these rules, with Harper as the bundled floor.
The four check families below are the bake-off prototype, ported
unchanged: subject-verb agreement first (parser-driven: the verb is
judged against the subject head the dependency parse attaches), then
comma splice, homophone confusion sets, and punctuation patterns.

Measured (see docs/editorial/GRAMMAR_ENGINE.md): on the tuning corpus
this layer alone scores SVA 20/20, splice 20/20, punctuation 20/20,
homophone 15/20, clean false positives 0/30; on the held-out blind
corpus (frozen before measurement) SVA 20/20, splice 18/20,
punctuation 19/20, homophone 9/20, clean false positives 0/30.
Layered over LanguageTool: 95.7% overall (tuning) / 94.3% (blind).

The corpora are regression fixtures, not tuning sources — the blind
corpus in particular must never be edited to make a number move; its
SHA-256 is pinned in tests/unit/grammar-deep.test.ts.
"""
import json, re, sys
import spacy

nlp = spacy.load('en_core_web_sm')

# ---------------- subject-verb agreement ----------------
PLURALIA = {'scissors', 'pants', 'trousers', 'shorts', 'glasses', 'pliers', 'clothes', 'earnings'}
COLLECTIVE_SING = {'team', 'committee', 'family', 'government', 'group', 'council', 'company',
                   'staff', 'class', 'audience', 'organization', 'management'}
INDEF_SING = {'each', 'everybody', 'everyone', 'somebody', 'someone', 'anybody', 'anyone',
              'nobody', 'either', 'neither', 'one', 'everything', 'something', 'anything', 'nothing'}
BE = {'am': 'S', 'is': 'S', 'are': 'P', 'was': 'S', 'were': 'P'}
HAVE = {'has': 'S', 'have': 'P'}
DO = {'does': 'S', 'do': 'P'}
MODALS = {'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must'}

def subject_number(tok):
    """Return 'S', 'P', or None (unknown/skip) for a subject token."""
    low = tok.text.lower()
    if tok.tag_ == 'PRP':
        if low in ('he', 'she', 'it'):
            return 'S'
        if low in ('we', 'they', 'you'):
            return 'P'
        if low == 'i':
            return 'P'  # I takes plural-form verbs (except be-past; guarded by caller context)
        return None
    if low in INDEF_SING:
        return 'S'
    if low in ('this', 'that'):
        return 'S'
    if low in ('these', 'those'):
        return 'P'
    if low in PLURALIA:
        return 'P'
    if low == 'data':
        return 'P'  # corpus + formal convention: data is plural
    if low in COLLECTIVE_SING:
        return 'S'
    if low == 'news':
        return 'S'
    # coordination with 'and' -> plural
    for ch in tok.children:
        if ch.dep_ == 'conj':
            for gc in tok.children:
                pass
            return 'P'
    num = tok.morph.get('Number')
    if num:
        return 'S' if num[0] == 'Sing' else 'P'
    if tok.tag_ in ('NNS', 'NNPS'):
        return 'P'
    if tok.tag_ in ('NN', 'NNP'):
        return 'S'
    return None

def finite_element_number(head):
    """Number marked by the finite element of the verb chain headed by `head`.
    Returns (number or None, finite_token, skip_reason)."""
    auxes = [c for c in head.children if c.dep_ in ('aux', 'auxpass')]
    if any(a.text.lower() in MODALS or a.tag_ == 'MD' for a in auxes):
        return None, None, 'modal'
    fin = auxes[0] if auxes else head
    low = fin.text.lower()
    if fin.lemma_.lower() == 'be' or low in BE:
        return BE.get(low), fin, None
    if low in HAVE:
        return HAVE[low], fin, None
    if low in DO:
        return DO[low], fin, None
    if fin is head:
        if head.tag_ == 'VBZ':
            return 'S', fin, None
        if head.tag_ == 'VBP':
            return 'P', fin, None
        if head.tag_ == 'VB':
            return 'P', fin, None  # bare form in finite position = non-3rd-singular form
        return None, fin, 'past-or-nonfinite'
    return None, fin, 'aux-nonfinite'

def check_sva(doc):
    findings = []
    for tok in doc:
        if tok.dep_ not in ('nsubj', 'nsubjpass'):
            continue
        subj, head = tok, tok.head
        if subj.text.lower() == 'there':
            continue  # existential: agreement is with the postposed NP; skip in prototype
        if subj.text.lower() in ('who', 'which', 'that'):
            continue  # relative-clause subject: antecedent resolution out of prototype scope
        # subject coordination joined by 'or/nor' -> proximity agreement; skip
        if any(c.dep_ == 'cc' and c.text.lower() in ('or', 'nor') for c in subj.children):
            continue
        snum = subject_number(subj)
        if snum is None:
            continue
        vnum, fin, skip = finite_element_number(head)
        if vnum is None or fin is None:
            continue
        # subjunctive guard: 'were' after an if-clause subject context
        if fin.text.lower() == 'were' and any(t.text.lower() == 'if' for t in doc):
            continue
        # 'I was/were' first-person be-past is special-cased; subject_number('i')='P'
        # would flag 'I was' — guard: skip be-past with subject 'i'
        if subj.text.lower() == 'i' and fin.text.lower() in ('was', 'were'):
            continue
        if snum != vnum:
            findings.append({
                'rule': 'CUSTOM_SVA', 'category': 'CUSTOM',
                'message': f'Subject-verb agreement: subject "{subj.text}" is '
                           f'{"singular" if snum == "S" else "plural"} but verb form "{fin.text}" is '
                           f'{"singular" if vnum == "S" else "plural"}.',
                'span': {'start': fin.idx, 'end': fin.idx + len(fin.text)},
                'spanText': fin.text, 'suggestions': []})
    return findings

# ---------------- comma splice ----------------
SUBORDINATORS = {'when', 'because', 'if', 'although', 'though', 'while', 'since', 'unless',
                 'until', 'after', 'before', 'as', 'once', 'whenever', 'whereas'}

def check_splice(doc):
    findings = []
    for tok in doc:
        if tok.text != ',':
            continue
        nxt = doc[tok.i + 1] if tok.i + 1 < len(doc) else None
        if nxt is not None and nxt.dep_ == 'cc':
            continue  # comma + coordinating conjunction is legitimate
        left_has_finite = any(t.pos_ in ('VERB', 'AUX') and t.tag_ in ('VBZ', 'VBP', 'VBD', 'MD')
                              for t in doc[:tok.i])
        if not left_has_finite:
            continue
        # a new independent clause after the comma: a subject whose head is a
        # finite verb that is not the left clause's verb and carries no subordinator
        for t in doc[tok.i + 1:]:
            if t.dep_ in ('nsubj', 'nsubjpass') and t.head.i > tok.i:
                v = t.head
                has_mark = any(c.dep_ == 'mark' or (c.dep_ == 'advmod' and c.text.lower() in SUBORDINATORS)
                               for c in v.children)
                finite = v.tag_ in ('VBZ', 'VBP', 'VBD') or any(
                    c.dep_ in ('aux', 'auxpass') for c in v.children)
                if finite and not has_mark and v.dep_ in ('ROOT', 'conj', 'parataxis', 'advcl', 'ccomp'):
                    if v.dep_ == 'advcl':
                        continue
                    findings.append({
                        'rule': 'CUSTOM_SPLICE', 'category': 'CUSTOM',
                        'message': 'Possible comma splice: two independent clauses joined by a '
                                   'comma alone (use a conjunction, semicolon, or period).',
                        'span': {'start': tok.idx, 'end': tok.idx + 1},
                        'spanText': ',', 'suggestions': []})
                    break
    return findings

# ---------------- homophones ----------------
def check_homophones(doc, text):
    findings = []
    def add(tok, msg, fix):
        findings.append({'rule': 'CUSTOM_HOMOPHONE', 'category': 'CUSTOM', 'message': msg,
                         'span': {'start': tok.idx, 'end': tok.idx + len(tok.text)},
                         'spanText': tok.text, 'suggestions': [fix] if fix else []})
    toks = list(doc)
    for i, t in enumerate(toks):
        low = t.text.lower()
        nxt = toks[i + 1] if i + 1 < len(toks) else None
        prv = toks[i - 1] if i > 0 else None
        if low == 'their' and nxt is not None and (nxt.tag_ == 'VBG' or nxt.pos_ == 'AUX'):
            add(t, '"Their" before a verb suggests "they\'re" (they are).', "they're")
        elif low == 'their' and prv is not None and prv.text.lower() in ('the', 'a', 'an'):
            add(t, 'Double determiner: "the their" is not grammatical here.', None)
        elif low == 'there' and nxt is not None and nxt.pos_ in ('NOUN', 'PROPN'):
            add(t, '"There" before a noun suggests possessive "their".', 'their')
        elif low == 'they' and nxt is not None and nxt.text.lower() in ("'re", '\u2019re'):
            after = toks[i + 2] if i + 2 < len(toks) else None
            if after is not None and after.pos_ == 'ADP':
                add(t, '"They\'re" before a preposition suggests locative "there".', 'there')
        elif low == "they're" and nxt is not None and nxt.pos_ == 'ADP':
            add(t, '"They\'re" before a preposition suggests locative "there".', 'there')
        elif low == 'your' and nxt is not None and nxt.pos_ == 'ADJ':
            after = toks[i + 2] if i + 2 < len(toks) else None
            if after is None or after.pos_ != 'NOUN':
                add(t, '"Your" before a predicative adjective suggests "you\'re" (you are).', "you're")
            elif after is not None and after.text.lower() == 'to':
                add(t, '"Your ... to" suggests "you\'re" (you are).', "you're")
        elif low == 'your' and nxt is not None and nxt.pos_ in ('NOUN', 'VERB') \
                and i + 2 < len(toks) and toks[i + 2].text.lower() == 'to':
            add(t, '"Your ... to <verb>" suggests "you\'re" (you are).', "you're")
        elif low == 'its' and nxt is not None and (nxt.tag_ == 'VBG' or nxt.pos_ in ('DET',)
                                                  or nxt.text.lower().endswith('ing')):
            add(t, '"Its" before a verb/determiner suggests "it\'s" (it is).', "it's")
        elif low == 'hear' and i == 0 and nxt is not None and nxt.text.lower() in ('is', 'are', 'was'):
            add(t, '"Hear is..." suggests locative "here is".', 'here')
        elif low == 'past' and (t.pos_ == 'VERB' or t.dep_ == 'ROOT') \
                and not (prv is not None and prv.pos_ == 'AUX'):
            add(t, '"Past" used as a verb suggests "passed".', 'passed')
        elif low == 'loose' and t.pos_ == 'VERB':
            add(t, '"Loose" used as a verb suggests "lose".', 'lose')
        elif low == 'whether' and nxt is not None and nxt.pos_ in ('NOUN', 'PROPN'):
            add(t, '"Whether" before a noun suggests "weather".', 'weather')
        elif low == 'road' and t.pos_ == 'VERB':
            add(t, '"Road" used as a verb suggests "rode".', 'rode')
        elif low == 'pear' and nxt is not None and nxt.text.lower() == 'of':
            add(t, '"A pear of..." suggests "a pair of".', 'pair')
        elif low == 'not' and prv is not None and prv.text.lower() in ('the', 'a', 'an'):
            add(t, '"The not" as a noun suggests "knot".', 'knot')
        elif low == 'knight' and prv is not None and prv.text.lower() == 'dark':
            add(t, '"Dark knight" (time context) suggests "night".', 'night')
        elif low == 'flower' and re.search(r'\b(bak\w*|cook\w*|recipe|cake|bread|dough)\b', text, re.I):
            add(t, '"Flower" in a baking context suggests "flour".', 'flour')
    return findings

# ---------------- punctuation ----------------
CONTRACTIONS = {'cant', 'wont', 'dont', 'doesnt', 'didnt', 'isnt', 'arent', 'couldnt',
                'shouldnt', 'wouldnt', 'hasnt', 'havent', 'wasnt', 'werent'}
IRREG_S_PLURAL = {'childrens', 'womens', 'mens', 'peoples'}
SAY_VERBS = {'said', 'whispered', 'asked', 'shouted', 'replied', 'yelled', 'murmured'}

def check_punctuation(doc, text):
    findings = []
    def add(tok, msg, fix=None):
        findings.append({'rule': 'CUSTOM_PUNCT', 'category': 'CUSTOM', 'message': msg,
                         'span': {'start': tok.idx, 'end': tok.idx + len(tok.text)},
                         'spanText': tok.text, 'suggestions': [fix] if fix else []})
    toks = list(doc)
    # apostrophe-less contractions: raw-text regex (the tokenizer splits e.g.
    # "cant" into ca+nt, so token matching alone misses them)
    for m in re.finditer(r"\b(cant|wont|dont|doesnt|didnt|isnt|arent|couldnt|shouldnt|wouldnt|aint)\b",
                         text, re.I):
        findings.append({'rule': 'CUSTOM_PUNCT', 'category': 'CUSTOM',
                         'message': f'Missing apostrophe in contraction "{m.group(0)}".',
                         'span': {'start': m.start(), 'end': m.end()}, 'spanText': m.group(0),
                         'suggestions': []})
    for i, t in enumerate(toks):
        low = t.text.lower()
        nxt = toks[i + 1] if i + 1 < len(toks) else None
        if low == 'lets' and nxt is not None and nxt.pos_ == 'VERB':
            add(t, '"Lets" before a verb suggests "let\'s".', "let's")
        # missing possessive apostrophe: s-ending noun directly before another noun
        # (guard: a following temporal adverbial noun — "points tonight" — is not a possessed noun)
        if (re.fullmatch(r"[a-z']+s", low) and not low.endswith(('ss', 'us', 'is'))
                and t.pos_ in ('NOUN', 'PROPN') and nxt is not None and nxt.pos_ in ('NOUN', 'PROPN')
                and nxt.dep_ != 'npadvmod'
                and nxt.text.lower() not in ('today', 'tonight', 'tomorrow', 'yesterday')
                and ("'" not in t.text)):
            if t.tag_ == 'NNS' or low in IRREG_S_PLURAL or t.tag_ == 'NN':
                add(t, f'Possible missing possessive apostrophe: "{t.text} {nxt.text}".', None)
        # uncomma'd list: plural noun directly followed by plural noun with 'and' after
        if (t.tag_ == 'NNS' and nxt is not None and nxt.tag_ == 'NNS'
                and i + 3 < len(toks) and toks[i + 2].text.lower() == 'and'):
            add(t, 'Possible missing comma in a list (e.g. "apples, oranges and bread").', None)
        # ', however' without a following comma, mid-sentence
        if (low == 'however' and i > 0 and toks[i - 1].text == ','
                and nxt is not None and nxt.text != ','):
            add(t, '"However" joining two clauses needs a semicolon/period before it '
                   'and a comma after it.', None)
        # comma before a sentence-final subordinate clause
        if t.text == ',' and nxt is not None and nxt.text.lower() in SUBORDINATORS:
            add(t, f'Possible unnecessary comma before "{nxt.text}" clause.', None)
    # question tag ending in a period
    if re.search(r"\b(doesn['’]t|don['’]t|isn['’]t|aren['’]t|can['’]t|couldn['’]t|won['’]t)\s+"
                 r"(it|you|we|they|he|she)\.$", text, re.I):
        findings.append({'rule': 'CUSTOM_PUNCT', 'category': 'CUSTOM',
                         'message': 'Question tag at the end of a sentence takes a question mark.',
                         'span': {'start': len(text) - 1, 'end': len(text)}, 'spanText': '.',
                         'suggestions': ['?']})
    # indirect question ending in '?'
    if re.search(r"\b(asked|wondered|questioned)\s+(if|whether)\b", text, re.I) and text.rstrip().endswith('?'):
        findings.append({'rule': 'CUSTOM_PUNCT', 'category': 'CUSTOM',
                         'message': 'An indirect (reported) question takes a period, not a question mark.',
                         'span': {'start': len(text.rstrip()) - 1, 'end': len(text.rstrip())},
                         'spanText': '?', 'suggestions': ['.']})
    # speech verb directly followed by a quote with no comma
    for m in re.finditer(r"\b(said|whispered|asked|shouted|replied|yelled|murmured)\s+['\u201c\"]", text, re.I):
        findings.append({'rule': 'CUSTOM_PUNCT', 'category': 'CUSTOM',
                         'message': 'A comma normally introduces a quotation after a speech verb.',
                         'span': {'start': m.start(), 'end': m.end()}, 'spanText': m.group(0),
                         'suggestions': []})
    return findings


# ---------------- service entry point ----------------
_nlp = None


def _load():
    global _nlp
    if _nlp is None:
        _nlp = spacy.load('en_core_web_sm')
    return _nlp


def check_text(text):
    """Run all four check families over one text; findings use the
    shared shape: {rule, category, message, span{start,end}, spanText,
    suggestions[]} — spans are character offsets into `text`."""
    doc = _load()(text)
    return (check_sva(doc) + check_splice(doc) + check_homophones(doc, text)
            + check_punctuation(doc, text))
