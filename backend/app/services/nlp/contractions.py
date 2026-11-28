"""Expands colloquial apostrophe contractions ("rauskomm'n", "mei'm", "geht's") so spaCy and
the dictionary see standard German, while every offset can still be mapped back to the stored
original text.

Pure and deterministic: the only outside knowledge is the `known` set of lower-cased words the
caller has confirmed exist in the dictionary (one batched query per text, see
`candidate_words`). Only words containing an apostrophe (' or ’) are ever touched.

Order per word:
1. Curated overrides (OVERRIDES) - irregular or ambiguous forms a suffix rule can't get right.
2. "X's" -> "X es" (two words: "geht's" -> "geht es", "gibt's" -> "gibt es").
3. Suffix rules, first candidate the dictionary knows wins:
   X'n -> Xen / Xn, X'm -> Xem / Xnem, X'ne -> Xene, X' -> Xe / X.
   No validated candidate -> the word is left unchanged.
"""

import re
from dataclasses import dataclass

APOSTROPHES = "'’"

# Curated overrides, keyed by the lower-cased word with ’ folded to '. Values are lower-case;
# an initial capital in the original is carried over ("Nich'" -> "Nicht").
OVERRIDES: dict[str, str] = {
    "ma'": "mal",
    "manchma'": "manchmal",
    "nich'": "nicht",
    "is'": "ist",
    "'n": "ein",
    "'ne": "eine",
    "'nen": "einen",
    "'s": "es",
    "mei'm": "meinem",
    "dei'm": "deinem",
    "sei'm": "seinem",
    "mei'n": "meinen",
    "dei'n": "deinen",
}

# Suffix rules: (apostrophe suffix, candidate endings in preference order).
SUFFIX_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("'ne", ("ene",)),
    ("'n", ("en", "n")),
    ("'m", ("em", "nem")),
    ("'", ("e", "")),
)

# A run of letters/digits with apostrophes inside or at either end: "rauskomm'n", "'ne",
# "hab'", "geht's".
_WORD = re.compile(r"[\w'’]+")
_QUOTED = re.compile(r"^['’].*['’]$")


@dataclass(frozen=True)
class Replacement:
    """Original text [start, end) is replaced by `text` in the normalized copy."""

    start: int
    end: int
    text: str


@dataclass(frozen=True)
class _Plan:
    start: int
    end: int
    word: str
    # Fixed result (override / 's), or None when the candidates decide.
    fixed: tuple[Replacement, ...] | None
    candidates: tuple[str, ...]


def _fold(word: str) -> str:
    return word.replace("’", "'").lower()


def _match_case(original: str, replacement: str) -> str:
    first_letter = next((char for char in original if char.isalpha()), "")
    return replacement[:1].upper() + replacement[1:] if first_letter.isupper() else replacement


def _plan(match: re.Match[str]) -> _Plan | None:
    word, start, end = match.group(), match.start(), match.end()
    if not any(char in word for char in APOSTROPHES) or not any(c.isalpha() for c in word):
        return None
    folded = _fold(word)

    override = OVERRIDES.get(folded)
    if override is not None:
        return _Plan(start, end, word, (Replacement(start, end, _match_case(word, override)),), ())

    # Anything else starting with an apostrophe is a quote mark, not a contraction ('Hallo').
    if word[0] in APOSTROPHES or _QUOTED.match(word):
        return None

    stem = word[:-2]
    if folded.endswith("'s") and stem and not any(char in stem for char in APOSTROPHES):
        # Two words: the stem keeps its own characters, " es" replaces the "'s".
        return _Plan(start, end, word, (Replacement(end - 2, end, " es"),), ())

    for suffix, endings in SUFFIX_RULES:
        if not folded.endswith(suffix):
            continue
        stem = word[: len(word) - len(suffix)]
        if not stem or any(char in stem for char in APOSTROPHES) or not stem[-1].isalpha():
            return None
        return _Plan(start, end, word, None, tuple(stem + ending for ending in endings))
    return None


def _plans(text: str) -> list[_Plan]:
    return [plan for match in _WORD.finditer(text) if (plan := _plan(match)) is not None]


def candidate_words(text: str) -> set[str]:
    """Every lower-cased candidate the dictionary must confirm - check them all in one query."""
    return {candidate.lower() for plan in _plans(text) for candidate in plan.candidates}


def plan_replacements(text: str, known: set[str]) -> list[Replacement]:
    """The replacements to apply, in text order. `known` holds the lower-cased candidates the
    dictionary confirmed (a subset of candidate_words(text))."""
    replacements: list[Replacement] = []
    for plan in _plans(text):
        if plan.fixed is not None:
            replacements.extend(plan.fixed)
            continue
        chosen = next((c for c in plan.candidates if c.lower() in known), None)
        if chosen is not None and chosen != plan.word:
            replacements.append(Replacement(plan.start, plan.end, chosen))
    return replacements


@dataclass(frozen=True)
class NormalizedText:
    text: str
    # For every normalized character i: the original span [orig_start[i], orig_end[i]) it
    # stands for. Unchanged characters map 1:1; every character of a replacement maps to the
    # whole replaced original span.
    orig_start: tuple[int, ...]
    orig_end: tuple[int, ...]
    # Normalized [start, end) of each replacement, in order.
    replaced_spans: tuple[tuple[int, int], ...]

    def to_original(self, start: int, end: int) -> tuple[int, int]:
        """Maps a non-empty normalized span to original coordinates."""
        return self.orig_start[start], self.orig_end[end - 1]


def normalize(text: str, known: set[str]) -> NormalizedText:
    pieces: list[str] = []
    orig_start: list[int] = []
    orig_end: list[int] = []
    replaced: list[tuple[int, int]] = []
    position = 0
    length = 0

    for replacement in plan_replacements(text, known):
        unchanged = text[position : replacement.start]
        pieces.append(unchanged)
        orig_start.extend(range(position, replacement.start))
        orig_end.extend(range(position + 1, replacement.start + 1))
        length += len(unchanged)

        pieces.append(replacement.text)
        orig_start.extend([replacement.start] * len(replacement.text))
        orig_end.extend([replacement.end] * len(replacement.text))
        replaced.append((length, length + len(replacement.text)))
        length += len(replacement.text)
        position = replacement.end

    pieces.append(text[position:])
    orig_start.extend(range(position, len(text)))
    orig_end.extend(range(position + 1, len(text) + 1))

    return NormalizedText("".join(pieces), tuple(orig_start), tuple(orig_end), tuple(replaced))
