from collections.abc import Callable

from spacy.tokens import Doc

from app.services.nlp.contractions import NormalizedText, candidate_words, normalize
from app.services.nlp.pipeline import get_nlp
from app.services.nlp.types import AnalysisResult, Sentence, SeparableVerb, Token

# Given lower-cased candidate words, returns the subset the dictionary knows. Called at most
# once per text (one batched query); None disables the rule-based contraction candidates.
KnownWords = Callable[[set[str]], set[str]]


def _merge_split_replacements(doc: Doc, normalized: NormalizedText) -> None:
    """A replacement must stay one token so its original span maps to exactly one token. The
    "'s" -> " es" expansion is the only intended two-word one, and its two words come from
    two separate pieces of original text, so it never needs merging."""
    spans = []
    for start, end in normalized.replaced_spans:
        text = normalized.text[start:end]
        stripped_start = start + (len(text) - len(text.lstrip()))
        span = doc.char_span(stripped_start, end, alignment_mode="expand")
        if span is not None and len(span) > 1:
            spans.append(span)
    if spans:
        with doc.retokenize() as retokenizer:
            for span in spans:
                retokenizer.merge(span)


VERB_TAG_PREFIXES = ("VV", "VA", "VM")


def _repair_expanded_verb_lemmas(
    doc: Doc, normalized: NormalizedText, expanded: set[int]
) -> dict[int, str]:
    """spaCy mis-lemmatizes a capitalized, sentence-initial verb ("Rufe mich an" -> lemma
    "Rufe", so the separable verb would be "anrufe"; "Komme" -> "Kommen"). For expanded
    tokens only, re-run the pipeline once with those words lower-cased (same length, same
    offsets) and take the lemma it finds there. Texts without contractions are never
    affected."""
    targets = [
        token
        for token in doc
        if token.i in expanded
        and token.tag_.startswith(VERB_TAG_PREFIXES)
        and token.text[:1].isupper()
        # A verb's lemma is never capitalized: "Rufe" -> "Rufe", "Komme" -> "Kommen".
        and token.lemma_[:1].isupper()
    ]
    if not targets:
        return {}
    chars = list(normalized.text)
    for token in targets:
        chars[token.idx] = chars[token.idx].lower()
    redo = {token.idx: token for token in get_nlp()("".join(chars))}
    repaired: dict[int, str] = {}
    for token in targets:
        again = redo.get(token.idx)
        if again is not None and again.text == token.text.lower() and again.lemma_ != again.text:
            repaired[token.i] = again.lemma_
    return repaired


def analyze_text(text: str, known_words: KnownWords | None = None) -> AnalysisResult:
    """Runs the German spaCy pipeline and returns our own types.

    `text` must already be the stored, NFC-normalized original_text — offsets below are
    Unicode code points into exactly that string (Python `str` indices already are code
    points; see docs/decisions/0003-nlp-pipeline.md for why the UTF-16-vs-code-point
    conversion happens on the frontend instead).

    Apostrophe contractions ("rauskomm'n", "geht's") are expanded in a normalized copy that
    spaCy analyses (app/services/nlp/contractions.py); every token, sentence and separable
    verb is then mapped back, so `text[token.start:token.end] == token.text` always holds and
    `token.normalized` carries the expanded form. Text without apostrophes is analysed as is.
    """
    candidates = candidate_words(text)
    known = known_words(candidates) if candidates and known_words is not None else set()
    normalized = normalize(text, known)

    doc = get_nlp()(normalized.text)
    _merge_split_replacements(doc, normalized)

    spans = [normalized.to_original(token.idx, token.idx + len(token.text)) for token in doc]
    unchanged = normalized.text == text
    expanded = {
        token.i
        for token, (start, end) in zip(doc, spans, strict=True)
        if token.text != text[start:end]
    }
    lemmas = [token.lemma_ for token in doc]
    for index, lemma in _repair_expanded_verb_lemmas(doc, normalized, expanded).items():
        lemmas[index] = lemma
    tokens = []
    for index, token in enumerate(doc):
        start, end = spans[index]
        surface = text[start:end]
        next_start = spans[index + 1][0] if index + 1 < len(spans) else len(text)
        tokens.append(
            Token(
                text=surface,
                start=start,
                end=end,
                # Recomputed from the original when something was expanded: an expansion
                # may add a space ("geht es") that the original text doesn't have.
                whitespace_after=token.whitespace_ if unchanged else text[end:next_start],
                is_punct=token.is_punct,
                is_space=token.is_space,
                lemma=lemmas[index],
                pos=token.pos_,
                morph=token.morph.to_dict(),
                normalized=token.text if token.text != surface else None,
            )
        )

    sentences = [
        Sentence(start=start, end=end)
        for start, end in (
            normalized.to_original(sent.start_char, sent.end_char) for sent in doc.sents
        )
    ]

    # "svp" (separable verb particle) is the German dependency scheme's label for exactly
    # this relation; "PTKVZ" is the matching STTS fine-grained tag. Requiring both cuts false
    # positives from either signal alone. Known miss: in a "zu"-infinitive construction (e.g.
    # "fing ... an zu weinen"), the particle gets dep_="pm" with the infinitive as its head,
    # not dep_="svp" with the finite verb — undetected by design, see the ADR.
    separable_verbs = [
        SeparableVerb(
            lemma=f"{lemmas[token.i].lower()}{lemmas[token.head.i].lower()}",
            verb_token_index=token.head.i,
            particle_token_index=token.i,
        )
        for token in doc
        if token.dep_ == "svp" and token.tag_ == "PTKVZ"
    ]

    return AnalysisResult(tokens=tokens, sentences=sentences, separable_verbs=separable_verbs)
