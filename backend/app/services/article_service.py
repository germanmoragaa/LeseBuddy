import unicodedata
import uuid
from datetime import UTC, datetime
from typing import Literal, NamedTuple

from sqlalchemy import ColumnElement, delete, func, nulls_last, or_, select, update
from sqlalchemy.orm import Session, contains_eager, joinedload

from app.models import Article, ArticleVocabulary, Song, User
from app.schemas.article import ArticleCreate

# "created" is the original name of "added", kept so existing clients keep working.
ArticleSort = Literal["recent", "added", "created", "title", "artist"]
ArticleKindFilter = Literal["all", "song", "text"]


class ArticleRow(NamedTuple):
    article: Article
    saved_words_count: int


def _escape_like(value: str) -> str:
    """Makes the user's search text literal inside an ILIKE pattern (escape char: backslash)."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _list_filters(user: User, q: str | None, kind: ArticleKindFilter) -> list[ColumnElement]:
    """Filters shared by the list and its count; they reference Song, so both queries must
    outer-join it."""
    filters: list[ColumnElement] = [Article.user_id == user.id]
    if kind != "all":
        filters.append(Article.kind == kind)
    needle = (q or "").strip()
    if needle:
        pattern = f"%{_escape_like(needle)}%"
        filters.append(
            or_(
                Article.title.ilike(pattern, escape="\\"),
                Song.title.ilike(pattern, escape="\\"),
                Song.primary_artist.ilike(pattern, escape="\\"),
            )
        )
    return filters


def normalize_article_text(text: str) -> str:
    """NFC-normalizes article text. The one normalization call site: creating an article and
    editing its text both go through here, so every downstream consumer (NLP offsets,
    re-anchoring saved words) can rely on original_text being in a single canonical form."""
    return unicodedata.normalize("NFC", text)


def create_article(
    db: Session, user: User, data: ArticleCreate, *, song: Song | None = None
) -> Article:
    """Creates a "text" article, or a "song" article when `song` (its metadata row) is given.
    A song that violates the per-user Genius-id uniqueness raises IntegrityError on commit;
    rolling back and resolving that is the caller's job (see songs.library.save_genius_song)."""
    article = Article(
        user_id=user.id,
        kind="song" if song is not None else "text",
        title=data.title,
        source_url=data.source_url,
        original_text=normalize_article_text(data.original_text),
        language=data.language,
    )
    if song is not None:
        # The relationship copies article_id/user_id into the song row on flush.
        article.song = song
    db.add(article)
    db.commit()
    db.refresh(article)
    return article


def get_article_for_user(db: Session, user: User, article_id: uuid.UUID) -> Article | None:
    return db.scalar(
        select(Article)
        .options(joinedload(Article.song))
        .where(Article.id == article_id, Article.user_id == user.id)
    )


def list_articles_for_user(
    db: Session,
    user: User,
    *,
    page: int = 1,
    page_size: int = 20,
    sort: ArticleSort = "created",
    q: str | None = None,
    kind: ArticleKindFilter = "all",
) -> list[ArticleRow]:
    # Distinct words saved from this article: a correlated subquery in the same SELECT, so
    # the page costs one query however many articles it has.
    saved_words_count = (
        select(func.count(func.distinct(ArticleVocabulary.vocabulary_item_id)))
        .where(ArticleVocabulary.article_id == Article.id)
        .correlate(Article)
        .scalar_subquery()
        .label("saved_words_count")
    )
    display_title = func.lower(func.coalesce(Song.title, Article.title))
    order_by: list[ColumnElement] = {
        "recent": [func.coalesce(Article.last_opened_at, Article.created_at).desc()],
        "added": [Article.created_at.desc()],
        "created": [Article.created_at.desc()],
        "title": [nulls_last(display_title.asc())],
        # Texts have no artist and sort after every song.
        "artist": [nulls_last(func.lower(Song.primary_artist).asc()), display_title.asc()],
    }[sort]

    rows = db.execute(
        select(Article, saved_words_count)
        # One LEFT OUTER JOIN for the whole page (also used by search and sorting), loaded
        # into Article.song instead of a lazy load per song article.
        .outerjoin(Song, Song.article_id == Article.id)
        .options(contains_eager(Article.song))
        .where(*_list_filters(user, q, kind))
        # Article.id last: a stable order when the sort key ties.
        .order_by(*order_by, Article.id)
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return [ArticleRow(article, count) for article, count in rows]


def most_recently_opened_article(db: Session, user: User) -> Article | None:
    """The user's article with the latest last_opened_at; never-opened articles don't count."""
    return db.scalar(
        select(Article)
        .where(Article.user_id == user.id, Article.last_opened_at.is_not(None))
        .order_by(Article.last_opened_at.desc(), Article.id)
        .limit(1)
    )


def count_articles_for_user(
    db: Session, user: User, *, q: str | None = None, kind: ArticleKindFilter = "all"
) -> int:
    query = select(func.count()).select_from(Article)
    if (q or "").strip():
        # Only the search filter references Song.
        query = query.outerjoin(Song, Song.article_id == Article.id)
    return db.scalar(query.where(*_list_filters(user, q, kind)))


def count_articles_by_kind(db: Session, user: User) -> dict[str, int]:
    """Unfiltered per-kind totals for the library header ("12 songs · 3 texts")."""
    counts = dict(
        db.execute(
            select(Article.kind, func.count())
            .where(Article.user_id == user.id)
            .group_by(Article.kind)
        ).all()
    )
    return {"song": counts.get("song", 0), "text": counts.get("text", 0)}


def update_article(db: Session, article: Article, title: str) -> Article:
    article.title = title
    db.commit()
    db.refresh(article)
    return article


def open_article(db: Session, article: Article) -> Article:
    # updated_at is the text editor's concurrency token (PATCH /articles/{id}/text): merely
    # opening an article must not change it, or a Reader opened in another tab would make
    # every edit look stale. Setting it to itself keeps the column's onupdate from firing.
    db.execute(
        update(Article)
        .where(Article.id == article.id)
        .values(last_opened_at=datetime.now(UTC), updated_at=Article.updated_at)
    )
    db.commit()
    db.refresh(article)
    return article


def bulk_delete_articles(db: Session, user: User, ids: list[uuid.UUID]) -> int:
    """Deletes those of `ids` that belong to `user`, in one transaction; returns how many.
    Unknown and other users' ids are silently ignored, so the response never reveals whether
    an id exists. Songs, analyses and occurrences go with them via ON DELETE CASCADE;
    vocabulary_items are untouched, as with a single delete."""
    if not ids:
        return 0
    result = db.execute(delete(Article).where(Article.user_id == user.id, Article.id.in_(set(ids))))
    db.commit()
    return result.rowcount


def delete_article(db: Session, article: Article) -> None:
    """Deletes the article. Cascades (via FK ondelete="CASCADE") to its article_analyses and
    article_vocabulary rows only — vocabulary_items have no FK to articles and are
    untouched, per docs/blueprint.md section 7's deletion policy."""
    db.delete(article)
    db.commit()
