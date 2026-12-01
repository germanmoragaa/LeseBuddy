import uuid
from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_verified_user, get_translation_provider
from app.api.errors import selection_error_response, translation_error_response
from app.core.db import get_db
from app.models import Article, User
from app.schemas.analysis import ArticleAnalysisResult
from app.schemas.article import (
    ArticleBulkDeleteRequest,
    ArticleBulkDeleteResponse,
    ArticleCreate,
    ArticleKindCounts,
    ArticleListItem,
    ArticleListResponse,
    ArticleRead,
    ArticleTextImpact,
    ArticleTextUpdate,
    ArticleUpdate,
    SongMetadataRead,
)
from app.schemas.dictionary import (
    DictionaryEntryRead,
    DictionaryLookupResponse,
    DictionaryTranslationRead,
)
from app.schemas.translation import TranslateRequest, TranslateResponse
from app.schemas.vocabulary import VocabularyOccurrenceSummary
from app.services.analysis_service import get_or_create_analysis
from app.services.article_service import (
    ArticleKindFilter,
    ArticleSort,
    bulk_delete_articles,
    count_articles_by_kind,
    count_articles_for_user,
    create_article,
    delete_article,
    get_article_for_user,
    list_articles_for_user,
    open_article,
    update_article,
)
from app.services.deck_service import song_deck_id_for_article
from app.services.dictionary_service import dictionary_meanings, resolve_dictionary_entry
from app.services.lyrics import is_context_line
from app.services.selection import SelectionError, resolve_selection
from app.services.text_edit_service import (
    ArticleTextConflictError,
    ArticleTextEmptyError,
    ArticleTextTooLongError,
    MetadataReadOnlyError,
    apply_text_edit,
    preview_text_edit,
)
from app.services.translation.provider import TranslationProvider
from app.services.translation_service import RETRYABLE_TRANSLATION_ERRORS, translate_selection
from app.services.vocabulary_service import occurrence_summaries_for_article

router = APIRouter(prefix="/api/v1/articles", tags=["articles"])

EXCERPT_MAX_LENGTH = 160


def _word_count(text: str) -> int:
    return len(text.split())


def _excerpt(text: str, kind: str = "text") -> str | None:
    if kind == "song":
        # Start at the first lyric line: section lines like "[Intro: ...]" or "[Hook]" are
        # never part of the excerpt, and line breaks read as " / ".
        collapsed = " / ".join(
            " ".join(line.split()) for line in text.split("\n") if is_context_line(line)
        )
    else:
        collapsed = " ".join(text.split())
    if not collapsed:
        return None
    if len(collapsed) <= EXCERPT_MAX_LENGTH:
        return collapsed
    return collapsed[:EXCERPT_MAX_LENGTH].rstrip() + "…"


def _to_list_item(article: Article, saved_words_count: int | None = None) -> ArticleListItem:
    return ArticleListItem(
        id=article.id,
        kind=article.kind,
        title=article.title,
        source_url=article.source_url,
        language=article.language,
        created_at=article.created_at,
        updated_at=article.updated_at,
        word_count=_word_count(article.original_text),
        excerpt=_excerpt(article.original_text, article.kind),
        last_opened_at=article.last_opened_at,
        song=SongMetadataRead.model_validate(article.song) if article.song is not None else None,
        saved_words_count=saved_words_count,
    )


def to_article_read(article: Article, song_deck_id: uuid.UUID | None = None) -> ArticleRead:
    return ArticleRead(
        **_to_list_item(article).model_dump(),
        original_text=article.original_text,
        song_deck_id=song_deck_id,
    )


def _read_for_user(db: Session, user: User, article: Article) -> ArticleRead:
    """to_article_read plus the caller's song deck id, for an article that already existed
    (a just-created one can't have a song deck yet). One extra query, songs only."""
    song_deck_id = (
        song_deck_id_for_article(db, user, article.id) if article.kind == "song" else None
    )
    return to_article_read(article, song_deck_id)


@router.post("", status_code=status.HTTP_201_CREATED, response_model=ArticleRead)
def create(
    data: ArticleCreate,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ArticleRead:
    article = create_article(db, user, data)
    return to_article_read(article)


@router.get("", response_model=ArticleListResponse)
def list_articles(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    sort: ArticleSort = Query(default="created"),
    q: str | None = Query(default=None, max_length=200),
    kind: ArticleKindFilter = Query(default="all"),
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ArticleListResponse:
    """`q` searches the title, song title and primary artist (case-insensitive); `kind`
    filters songs/texts. `total` matches the filters; `counts` is the whole library."""
    rows = list_articles_for_user(
        db, user, page=page, page_size=page_size, sort=sort, q=q, kind=kind
    )
    return ArticleListResponse(
        items=[_to_list_item(*row) for row in rows],
        total=count_articles_for_user(db, user, q=q, kind=kind),
        page=page,
        page_size=page_size,
        counts=ArticleKindCounts(**count_articles_by_kind(db, user)),
    )


@router.post("/bulk-delete", response_model=ArticleBulkDeleteResponse)
def bulk_delete(
    data: ArticleBulkDeleteRequest,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ArticleBulkDeleteResponse:
    """Deletes the caller's own articles among `ids` in one transaction. Unknown or other
    users' ids are ignored - never an error - so the response can't reveal they exist."""
    return ArticleBulkDeleteResponse(deleted=bulk_delete_articles(db, user, data.ids))


@router.get("/{article_id}", response_model=ArticleRead)
def get_article(
    article_id: uuid.UUID,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ArticleRead:
    article = get_article_for_user(db, user, article_id)
    if article is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")
    return _read_for_user(db, user, article)


@router.patch("/{article_id}", response_model=ArticleRead)
def update(
    article_id: uuid.UUID,
    data: ArticleUpdate,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ArticleRead:
    article = get_article_for_user(db, user, article_id)
    if article is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")
    article = update_article(db, article, data.title)
    return _read_for_user(db, user, article)


@contextmanager
def _text_edit_errors_as_http() -> Iterator[None]:
    try:
        yield
    except ArticleTextConflictError:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "article_text_conflict",
                "message": "This text changed elsewhere. Reload to edit the latest version.",
            },
        ) from None
    except ArticleTextEmptyError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "lyrics_empty",
                "message": "Nothing is left once lyrics-page leftovers are removed.",
            },
        ) from None
    except ArticleTextTooLongError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "text_too_long", "message": "This text is too long."},
        ) from None
    except MetadataReadOnlyError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "metadata_read_only",
                "message": "Only songs saved without Genius can change their title or artist.",
            },
        ) from None


@router.post("/{article_id}/text/preview", response_model=ArticleTextImpact)
def preview_text(
    article_id: uuid.UUID,
    data: ArticleTextUpdate,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ArticleTextImpact:
    """Dry run of PATCH /text: which saved words would be kept, moved or lost. Writes
    nothing and never calls DeepL."""
    article = get_article_for_user(db, user, article_id)
    if article is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")
    with _text_edit_errors_as_http():
        return preview_text_edit(db, article, data)


@router.patch("/{article_id}/text", response_model=ArticleRead)
def update_text(
    article_id: uuid.UUID,
    data: ArticleTextUpdate,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ArticleRead:
    """Replaces the article's text (a song's lyrics), re-anchoring saved words onto it, in
    one transaction. 409 when `expected_updated_at` is stale. Never calls DeepL."""
    with _text_edit_errors_as_http():
        result = apply_text_edit(db, user, article_id, data)
    if result is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")
    article, _impact = result
    return _read_for_user(db, user, article)


@router.delete("/{article_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(
    article_id: uuid.UUID,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> None:
    article = get_article_for_user(db, user, article_id)
    if article is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")
    # Cascades to article_analyses and article_vocabulary only — vocabulary_items (no FK to
    # articles) are untouched. See docs/blueprint.md section 7's deletion policy.
    delete_article(db, article)


@router.post("/{article_id}/open", response_model=ArticleRead)
def open(
    article_id: uuid.UUID,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ArticleRead:
    article = get_article_for_user(db, user, article_id)
    if article is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")
    article = open_article(db, article)
    return _read_for_user(db, user, article)


@router.get("/{article_id}/analysis", response_model=ArticleAnalysisResult)
def get_analysis(
    article_id: uuid.UUID,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ArticleAnalysisResult:
    article = get_article_for_user(db, user, article_id)
    if article is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")
    return get_or_create_analysis(db, article)


@router.get("/{article_id}/dictionary", response_model=DictionaryLookupResponse)
def get_dictionary_entry(
    article_id: uuid.UUID,
    start: int = Query(..., ge=0),
    end: int = Query(..., gt=0),
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> DictionaryLookupResponse:
    article = get_article_for_user(db, user, article_id)
    if article is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")

    analysis = get_or_create_analysis(db, article)
    try:
        selection = resolve_selection(
            analysis, article.original_text, start, end, kind=article.kind
        )
    except SelectionError as exc:
        raise selection_error_response(exc) from None

    entry = resolve_dictionary_entry(db, selection)
    entry_read = None
    if entry is not None:
        entry_read = DictionaryEntryRead.model_validate(entry)
        entry_read.translations = [
            DictionaryTranslationRead(text=meaning["text"], sense_label=meaning.get("sense_label"))
            for meaning in dictionary_meanings(db, entry, user.translation_language)
        ]
    return DictionaryLookupResponse(
        lemma=selection.lemma,
        pos_detected=selection.pos,
        is_separable_verb=selection.is_separable_verb,
        entry=entry_read,
    )


@router.get(
    "/{article_id}/vocabulary-occurrences", response_model=list[VocabularyOccurrenceSummary]
)
def get_vocabulary_occurrences(
    article_id: uuid.UUID,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> list[VocabularyOccurrenceSummary]:
    """The article's saved words, used to highlight them while reading and by the word
    panel's "Saved" toggle — kept separate from /analysis, which is cached
    per-article-version independent of any user."""
    article = get_article_for_user(db, user, article_id)
    if article is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")

    rows = occurrence_summaries_for_article(db, article.id)
    return [VocabularyOccurrenceSummary(**row._asdict()) for row in rows]


@router.post("/{article_id}/translate", response_model=TranslateResponse)
def translate(
    article_id: uuid.UUID,
    data: TranslateRequest,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    provider: TranslationProvider = Depends(get_translation_provider),
) -> TranslateResponse:
    article = get_article_for_user(db, user, article_id)
    if article is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")

    try:
        result = translate_selection(
            db, provider, user, article, data.start, data.end, data.include_sentence
        )
    except SelectionError as exc:
        raise selection_error_response(exc) from None
    except RETRYABLE_TRANSLATION_ERRORS as exc:
        raise translation_error_response(exc) from None

    return TranslateResponse(
        selection_translation=result.selection_translation,
        sentence_translation=result.sentence_translation,
        quota_warning=result.quota_warning,
    )
