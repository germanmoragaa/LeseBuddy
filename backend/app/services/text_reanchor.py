"""Moves saved-word spans from an article's old text onto its edited text.

Pure: no database, no spaCy. Offsets are code points (Python `str` indices), like every
offset in the app.

How a span is mapped:

1. The two texts are diffed line by line (`difflib.SequenceMatcher` over the lists of
   lines). A line inside an "equal" block is unchanged; inside a "replace" block each old
   line is paired with the most similar new line of the same block, in order.
2. A span on an unchanged line keeps its column on the line's new position.
3. A span on a changed line is mapped through the character-level diff of the two lines.
   If the mapped span no longer holds the same surface form (or now sits inside a longer
   word), the same surface form is searched in the new line instead, nearest to the old
   column.
4. Anything else (the line was deleted, the word is gone from its line) is lost.

A character-level diff of the whole text isn't used: with `autojunk` difflib ignores
frequent characters (every letter, in a long text), and without it the diff is far too slow
for 50,000 characters. Lines are short, so the per-line character diff is cheap.
"""

from collections.abc import Hashable, Sequence
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Literal

# Below this similarity, a changed old line has no counterpart in the new text: its words
# are lost rather than searched for in an unrelated line.
PAIR_MIN_RATIO = 0.5

# Pairing compares every old line of a replaced block with every new one; past this many
# comparisons (a wholesale rewrite) lines are paired by position instead.
MAX_PAIR_COMPARISONS = 40_000

Status = Literal["kept", "moved", "lost"]


@dataclass(frozen=True)
class SpanToAnchor:
    key: Hashable
    start: int
    end: int


@dataclass(frozen=True)
class AnchorResult:
    key: Hashable
    status: Status
    # None when lost.
    start: int | None
    end: int | None
    # The text of the span in the old text.
    surface: str
    # The old line the span was on (stripped), for "these words will be lost" lists.
    old_line: str
    # True when the span's line text is different in the new text (kept/moved only).
    line_changed: bool


@dataclass(frozen=True)
class _Line:
    start: int
    text: str

    @property
    def end(self) -> int:
        return self.start + len(self.text)


def _split_lines(text: str) -> list[_Line]:
    lines: list[_Line] = []
    position = 0
    for raw in text.split("\n"):
        lines.append(_Line(position, raw))
        position += len(raw) + 1
    return lines


def _line_index(lines: list[_Line], offset: int) -> int:
    """The line containing `offset` (a line's end offset, its "\\n", still counts as it)."""
    low, high = 0, len(lines) - 1
    while low < high:
        middle = (low + high + 1) // 2
        if lines[middle].start <= offset:
            low = middle
        else:
            high = middle - 1
    return low


def _is_word_char(char: str) -> bool:
    return char.isalnum() or char == "_"


def _boundary_classes(text: str, start: int, end: int) -> tuple[bool, bool]:
    before = start > 0 and _is_word_char(text[start - 1])
    after = end < len(text) and _is_word_char(text[end])
    return before, after


def _ratio(a: str, b: str) -> float:
    matcher = SequenceMatcher(None, a, b, autojunk=False)
    if matcher.real_quick_ratio() < PAIR_MIN_RATIO or matcher.quick_ratio() < PAIR_MIN_RATIO:
        return 0.0
    return matcher.ratio()


def _pair_lines(old_lines: list[_Line], new_lines: list[_Line]) -> tuple[dict[int, int], set[int]]:
    """(old line index -> new line index, old line indices whose text is unchanged)."""
    pairs: dict[int, int] = {}
    unchanged: set[int] = set()
    matcher = SequenceMatcher(
        None, [line.text for line in old_lines], [line.text for line in new_lines], autojunk=False
    )
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for offset in range(i2 - i1):
                pairs[i1 + offset] = j1 + offset
                unchanged.add(i1 + offset)
        elif tag == "replace":
            if (i2 - i1) * (j2 - j1) > MAX_PAIR_COMPARISONS:
                for offset in range(min(i2 - i1, j2 - j1)):
                    pairs[i1 + offset] = j1 + offset
                continue
            next_new = j1
            for old_index in range(i1, i2):
                best, best_ratio = None, PAIR_MIN_RATIO
                for new_index in range(next_new, j2):
                    ratio = _ratio(old_lines[old_index].text, new_lines[new_index].text)
                    if ratio >= best_ratio and (best is None or ratio > best_ratio):
                        best, best_ratio = new_index, ratio
                if best is not None:
                    pairs[old_index] = best
                    next_new = best + 1
    return pairs, unchanged


def _map_column(old_line: str, new_line: str, start: int, end: int) -> int | None:
    """Where [start, end) of `old_line` lands in `new_line`, if it lies inside one unchanged
    block of their character diff."""
    matcher = SequenceMatcher(None, old_line, new_line, autojunk=False)
    for tag, i1, i2, j1, _j2 in matcher.get_opcodes():
        if tag == "equal" and i1 <= start and end <= i2:
            return j1 + (start - i1)
    return None


def _find_in_line(
    line: str, surface: str, boundaries: tuple[bool, bool], near: int, taken: set[int]
) -> int | None:
    """The column of `surface` in `line` nearest to `near`, with the same word boundaries as
    the original span and not already `taken`."""
    candidates: list[int] = []
    position = line.find(surface)
    while position != -1:
        if (
            position not in taken
            and _boundary_classes(line, position, position + len(surface)) == boundaries
        ):
            candidates.append(position)
        position = line.find(surface, position + 1)
    if not candidates:
        return None
    return min(candidates, key=lambda column: (abs(column - near), column))


def reanchor(old_text: str, new_text: str, spans: Sequence[SpanToAnchor]) -> list[AnchorResult]:
    """One result per span, in the order given. No two kept/moved results share a span."""
    old_lines = _split_lines(old_text)
    new_lines = _split_lines(new_text)
    pairs, unchanged = _pair_lines(old_lines, new_lines)

    results: dict[int, AnchorResult] = {}
    used: set[tuple[int, int]] = set()

    def lost(index: int, span: SpanToAnchor, old_line: str) -> None:
        results[index] = AnchorResult(
            span.key, "lost", None, None, old_text[span.start : span.end], old_line, False
        )

    def keep(index: int, span: SpanToAnchor, start: int, old_line: str, changed: bool) -> None:
        end = start + (span.end - span.start)
        used.add((start, end))
        status: Status = "kept" if (start, end) == (span.start, span.end) else "moved"
        results[index] = AnchorResult(
            span.key, status, start, end, old_text[span.start : span.end], old_line, changed
        )

    # Spans on unchanged lines first, so a word searched for on a changed line can never
    # take a position an unchanged occurrence already holds.
    deferred: list[tuple[int, SpanToAnchor]] = []
    for index, span in enumerate(spans):
        first = _line_index(old_lines, span.start)
        last = _line_index(old_lines, max(span.start, span.end - 1))
        old_line = old_lines[first].text.strip()
        lines = range(first, last + 1)
        if all(line in unchanged for line in lines):
            # Multi-line spans (texts only) survive only if their lines stay together.
            if all(pairs[line] == pairs[first] + (line - first) for line in lines):
                start = new_lines[pairs[first]].start + (span.start - old_lines[first].start)
                keep(index, span, start, old_line, False)
            else:
                lost(index, span, old_line)
        elif first == last and first in pairs:
            deferred.append((index, span))
        else:
            lost(index, span, old_line)

    for index, span in deferred:
        line_index = _line_index(old_lines, span.start)
        old_line = old_lines[line_index]
        new_line = new_lines[pairs[line_index]]
        surface = old_text[span.start : span.end]
        column, column_end = span.start - old_line.start, span.end - old_line.start
        boundaries = _boundary_classes(old_line.text, column, column_end)
        taken = {
            start - new_line.start for start, _ in used if new_line.start <= start <= new_line.end
        }

        mapped = _map_column(old_line.text, new_line.text, column, column_end)
        if (
            mapped is not None
            and mapped not in taken
            and new_line.text[mapped : mapped + len(surface)] == surface
            and _boundary_classes(new_line.text, mapped, mapped + len(surface)) == boundaries
        ):
            new_column: int | None = mapped
        else:
            new_column = _find_in_line(
                new_line.text, surface, boundaries, column if mapped is None else mapped, taken
            )
        if new_column is None:
            lost(index, span, old_line.text.strip())
        else:
            keep(index, span, new_line.start + new_column, old_line.text.strip(), True)

    return [results[index] for index in range(len(spans))]
