"""Table-driven tests for text_reanchor.reanchor (pure: no database, no spaCy).

Only invented lyric-style lines (CLAUDE.md: never real copyrighted lyrics)."""

from dataclasses import dataclass

import pytest

from app.services.text_reanchor import SpanToAnchor, reanchor

SONG = "[Hook]\nIch lauf durch die Nacht\nDie Stadt ist noch wach\nUnd ich denk an dich"


def span_of(text: str, word: str, nth: int = 0) -> tuple[int, int]:
    position = -1
    for _ in range(nth + 1):
        position = text.index(word, position + 1)
    return position, position + len(word)


@dataclass(frozen=True)
class Case:
    id: str
    old: str
    new: str
    # (word, nth occurrence in old)
    spans: list[tuple[str, int]]
    # Per span: (status, nth occurrence of the word in new or None, line_changed)
    expected: list[tuple[str, int | None, bool]]


CASES = [
    Case(
        "unchanged text",
        SONG,
        SONG,
        [("Nacht", 0), ("Stadt", 0)],
        [("kept", 0, False), ("kept", 0, False)],
    ),
    Case(
        "line inserted above shifts offsets",
        SONG,
        SONG.replace("[Hook]\n", "[Hook]\nEin neuer Anfang hier\n"),
        [("Nacht", 0), ("dich", 0)],
        [("moved", 0, False), ("moved", 0, False)],
    ),
    Case(
        "typo fixed inside the word's line",
        "Ich lauf durch die Nahct\nDie Stadt ist noch wach",
        "Ich laufe durch die Nacht\nDie Stadt ist noch wach",
        [("durch", 0), ("Stadt", 0)],
        [("moved", 0, True), ("moved", 0, False)],
    ),
    Case(
        "the word's line deleted",
        SONG,
        SONG.replace("Die Stadt ist noch wach\n", ""),
        [("Stadt", 0), ("dich", 0)],
        [("lost", None, False), ("moved", 0, False)],
    ),
    Case(
        "the word itself edited away inside its line",
        "Die Stadt ist noch wach",
        "Die Straße ist noch wach",
        [("Stadt", 0), ("wach", 0)],
        [("lost", None, False), ("moved", 0, True)],
    ),
    Case(
        "same word repeated in several lines keeps each its own line",
        "Ich lauf und lauf\nDu lauf nach Haus\nWir lauf zusammen",
        "Ich lauf und lauf\nDu, lauf nach Haus\nWir lauf zusammen",
        [("lauf", 0), ("lauf", 1), ("lauf", 2), ("lauf", 3)],
        [("kept", 0, False), ("kept", 1, False), ("moved", 2, True), ("moved", 3, False)],
    ),
    Case(
        "a word growing into a longer word is not matched",
        "Das Haus ist leer",
        "Das Hause ist leer",
        [("Haus", 0)],
        [("lost", None, False)],
    ),
    Case(
        "fallback finds the word moved within its line",
        "Ich seh den Mond heut Nacht",
        "Heut Nacht seh ich den Mond",
        [("Mond", 0)],
        [("moved", 0, True)],
    ),
    Case(
        "umlauts, curly quotes and an emoji before the word",
        "„Schön“ sagst du\nÜber Brücken gehen wir",
        "🌙 „Schön“ sagst du leise\nÜber Brücken gehen wir",
        [("Schön", 0), ("Brücken", 0)],
        [("moved", 0, True), ("moved", 0, False)],
    ),
]


@pytest.mark.parametrize("case", CASES, ids=[case.id for case in CASES])
def test_reanchor(case: Case) -> None:
    spans = [
        SpanToAnchor(index, *span_of(case.old, word, nth))
        for index, (word, nth) in enumerate(case.spans)
    ]

    results = reanchor(case.old, case.new, spans)

    assert len(results) == len(spans)
    for (word, _nth), span, result, (status, new_nth, line_changed) in zip(
        case.spans, spans, results, case.expected, strict=True
    ):
        assert result.key == span.key
        assert result.surface == word
        assert result.status == status, (word, result)
        if status == "lost":
            assert result.start is None and result.end is None
            continue
        assert new_nth is not None
        assert (result.start, result.end) == span_of(case.new, word, new_nth)
        assert case.new[result.start : result.end] == word
        assert result.line_changed is line_changed


def test_results_never_share_a_span() -> None:
    old = "Wach auf\nWach auf"
    new = "Wach auf, wach auf"
    spans = [SpanToAnchor(i, *span_of(old, "Wach", i)) for i in range(2)]

    results = reanchor(old, new, spans)

    anchored = [(r.start, r.end) for r in results if r.status != "lost"]
    assert len(anchored) == len(set(anchored))


def test_lost_result_reports_its_old_line() -> None:
    old = "Erste Zeile hier\n  Zweite Zeile dort  "
    new = "Erste Zeile hier"
    [result] = reanchor(old, new, [SpanToAnchor("x", *span_of(old, "dort"))])

    assert result.status == "lost"
    assert result.old_line == "Zweite Zeile dort"


def test_emoji_offsets_are_code_points() -> None:
    old = "Wir tanzen"
    new = "🎶🎶 Wir tanzen"
    [result] = reanchor(old, new, [SpanToAnchor(0, *span_of(old, "tanzen"))])

    # Two emoji are two code points (four UTF-16 units): offsets shift by 3, not 5.
    assert (result.start, result.end) == (7, 13)
    assert new[result.start : result.end] == "tanzen"
