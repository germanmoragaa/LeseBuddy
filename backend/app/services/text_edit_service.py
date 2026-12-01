"""Editing an article's text (a song's lyrics) after saving, without losing saved words.

Saved occurrences are re-anchored onto the new text (`text_reanchor.reanchor`) and then
validated against the new text's analysis with the same `resolve_selection` every save goes
through, so a surviving occurrence always sits on real token boundaries inside one context
unit. An occurrence whose line (texts: sentence) changed gets the new context_line and a
cleared context_translation: it shows as needing translation and is retried through the
existing retry endpoint. Editing never calls DeepL.

Occurrences that can't be found are deleted; their vocabulary items always stay, even when
that was their last occurrence. Decks, flashcards, song metadata and last_opened_at are
untouched. The stored analysis is replaced by the one computed from the new text, in the
same transaction (so a concurrent reader can't store an analysis of the old text after the
edit commits: its insert would conflict with this one).
"""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime

from sqlalchemy import delete, select
from sqlalchemy.orm import Session, joinedload

from app.models import Article, ArticleAnalysis, ArticleVocabulary, User
from app.schemas.analysis import ArticleAnalysisResult
from app.schemas.article import (
    ARTICLE_TEXT_MAX_LENGTH,
    ArticleTextImpact,
    ArticleTextUpdate,
    LostWordRead,
)
from app.services.analysis_service import CURRENT_ANALYSIS_VERSION
from app.services.article_service import normalize_article_text
from app.services.dictionary_service import known_words
from app.services.lyrics_cleanup import clean_pasted_lyrics
from app.services.nlp.analyze import analyze_text
from app.services.nlp.types import AnalysisResult
from app.services.selection import SelectionError, resolve_selection
from app.services.text_reanchor import SpanToAnchor, reanchor

# Moved occurrences are parked past any real offset before taking their final offsets, so
# the per-row UPDATEs never trip the (article_id, start_offset, end_offset) unique index
# while two occurrences swap or shift into each other's old positions.
_PARKING_OFFSET = 10 * ARTICLE_TEXT_MAX_LENGTH


class ArticleTextConflictError(Exception):
    """expected_updated_at no longer matches: the article changed since it was loaded."""


class ArticleTextEmptyError(Exception):
    """Nothing but lyrics-page leftovers (or whitespace) is left after cleanup."""


class ArticleTextTooLongError(Exception):
    """The text is over the size limit after normalization."""


class MetadataReadOnlyError(Exception):
    """Title/artist were sent for an article whose metadata can't be edited here (a text, or
    a song linked to Genius)."""


@dataclass
class _OccurrencePlan:
    occurrence: ArticleVocabulary
    word: str
    old_line: str
    # None when lost.
    start: int | None = None
    end: int | None = None
    context_line: str | None = None

    @property
    def lost(self) -> bool:
        return self.start is None


@dataclass
class TextEditPlan:
    new_text: str
    text_changed: bool
    analysis: AnalysisResult | None
    occurrences: list[_OccurrencePlan] = field(default_factory=list)
    kept: int = 0
    moved: int = 0
    context_changed: int = 0

    def impact(self) -> ArticleTextImpact:
        return ArticleTextImpact(
            kept=self.kept,
            moved=self.moved,
            lost=[
                LostWordRead(word=plan.word, line=plan.old_line)
                for plan in self.occurrences
                if plan.lost
            ],
            context_changed=self.context_changed,
        )


def prepare_text(article: Article, raw_text: str) -> str:
    """The same cleanup and normalization as on create: lyrics-page leftovers are stripped
    from songs, then the text is NFC-normalized through the one shared helper."""
    text = clean_pasted_lyrics(raw_text) if article.kind == "song" else raw_text
    text = normalize_article_text(text)
    if not text.strip():
        raise ArticleTextEmptyError
    if len(text) > ARTICLE_TEXT_MAX_LENGTH:
        raise ArticleTextTooLongError
    return text


def _check_metadata_editable(article: Article, data: ArticleTextUpdate) -> None:
    if data.title is None and data.artist is None:
        return
    if article.kind != "song" or article.song is None or article.song.genius_song_id is not None:
        raise MetadataReadOnlyError


def plan_text_edit(db: Session, article: Article, data: ArticleTextUpdate) -> TextEditPlan:
    """Everything an edit would do, without writing anything (the preview is exactly this)."""
    if article.updated_at != data.expected_updated_at:
        raise ArticleTextConflictError
    _check_metadata_editable(article, data)
    new_text = prepare_text(article, data.text)
    old_text = article.original_text

    rows = db.scalars(
        select(ArticleVocabulary)
        .where(ArticleVocabulary.article_id == article.id)
        .order_by(ArticleVocabulary.start_offset, ArticleVocabulary.id)
    ).all()

    if new_text == old_text:
        plan = TextEditPlan(new_text=new_text, text_changed=False, analysis=None)
        for occurrence in rows:
            plan.occurrences.append(
                _OccurrencePlan(
                    occurrence,
                    word=old_text[occurrence.start_offset : occurrence.end_offset],
                    old_line="",
                    start=occurrence.start_offset,
                    end=occurrence.end_offset,
                    context_line=occurrence.context_line,
                )
            )
        plan.kept = len(rows)
        return plan

    analysis = analyze_text(new_text, known_words=lambda words: known_words(db, words))
    plan = TextEditPlan(new_text=new_text, text_changed=True, analysis=analysis)
    analysis_result = ArticleAnalysisResult(
        **analysis.model_dump(),
        analysis_version=CURRENT_ANALYSIS_VERSION,
        difficulty_estimate=None,
    )

    results = reanchor(
        old_text,
        new_text,
        [
            SpanToAnchor(index, occurrence.start_offset, occurrence.end_offset)
            for index, occurrence in enumerate(rows)
        ],
    )
    for occurrence, result in zip(rows, results, strict=True):
        occurrence_plan = _OccurrencePlan(occurrence, word=result.surface, old_line=result.old_line)
        plan.occurrences.append(occurrence_plan)
        if result.start is None or result.end is None:
            continue
        try:
            selection = resolve_selection(
                analysis_result, new_text, result.start, result.end, kind=article.kind
            )
        except SelectionError:
            # Found the same characters, but they no longer form whole tokens inside one
            # line/sentence: the word as saved isn't there any more.
            continue
        occurrence_plan.start, occurrence_plan.end = result.start, result.end
        occurrence_plan.context_line = selection.context_text(new_text)
        if result.status == "kept":
            plan.kept += 1
        else:
            plan.moved += 1
        if (
            occurrence.context_line is not None
            and occurrence_plan.context_line != occurrence.context_line
        ):
            plan.context_changed += 1
    return plan


def _lock_article(db: Session, user: User, article_id: uuid.UUID) -> Article | None:
    return db.scalar(
        select(Article)
        .options(joinedload(Article.song))
        .where(Article.id == article_id, Article.user_id == user.id)
        # Only the article row: the song is on the nullable side of an outer join.
        .with_for_update(of=Article)
        .execution_options(populate_existing=True)
    )


def preview_text_edit(db: Session, article: Article, data: ArticleTextUpdate) -> ArticleTextImpact:
    return plan_text_edit(db, article, data).impact()


def apply_text_edit(
    db: Session, user: User, article_id: uuid.UUID, data: ArticleTextUpdate
) -> tuple[Article, ArticleTextImpact] | None:
    """Applies an edit in one transaction; None when the article isn't the user's. The
    article row is locked first, so two concurrent edits with the same expected_updated_at
    can't both pass the check: the second sees the first's new updated_at and gets a 409."""
    article = _lock_article(db, user, article_id)
    if article is None:
        db.rollback()
        return None
    try:
        plan = plan_text_edit(db, article, data)
    except Exception:
        db.rollback()
        raise

    changed = False
    if plan.text_changed:
        changed = True
        for occurrence_plan in plan.occurrences:
            if occurrence_plan.lost:
                db.delete(occurrence_plan.occurrence)
        db.flush()

        moving = [
            occurrence_plan
            for occurrence_plan in plan.occurrences
            if not occurrence_plan.lost
            and (occurrence_plan.start, occurrence_plan.end)
            != (occurrence_plan.occurrence.start_offset, occurrence_plan.occurrence.end_offset)
        ]
        for occurrence_plan in moving:
            occurrence_plan.occurrence.start_offset += _PARKING_OFFSET
            occurrence_plan.occurrence.end_offset += _PARKING_OFFSET
        db.flush()
        for occurrence_plan in plan.occurrences:
            if occurrence_plan.lost:
                continue
            occurrence = occurrence_plan.occurrence
            occurrence.start_offset = occurrence_plan.start
            occurrence.end_offset = occurrence_plan.end
            if occurrence.context_line is None:
                occurrence.context_line = occurrence_plan.context_line
                occurrence.context_sentence = occurrence_plan.context_line
            elif occurrence_plan.context_line != occurrence.context_line:
                occurrence.context_line = occurrence_plan.context_line
                # Deprecated column, dual-written with context_line (docs/architecture.md).
                occurrence.context_sentence = occurrence_plan.context_line
                # The retry flag: the card shows the line as needing translation.
                occurrence.context_translation = None

        article.original_text = plan.new_text
        db.execute(delete(ArticleAnalysis).where(ArticleAnalysis.article_id == article.id))
        assert plan.analysis is not None
        db.add(
            ArticleAnalysis(
                article_id=article.id,
                analysis_version=CURRENT_ANALYSIS_VERSION,
                results=plan.analysis.model_dump(mode="json"),
            )
        )

    song = article.song
    if data.title is not None and song is not None and data.title != song.title:
        song.title = data.title
        article.title = data.title
        changed = True
    if data.artist is not None and song is not None and data.artist != song.primary_artist:
        song.primary_artist = data.artist
        changed = True

    if changed:
        # Set explicitly rather than left to the column's onupdate (now(), the transaction's
        # start time): the song row may be the only one that changed, and the new token must
        # differ from anything a client could already hold.
        article.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(article)
    return article, plan.impact()
