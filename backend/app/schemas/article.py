from datetime import date, datetime
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from app.models.article import ArticleKind

ARTICLE_TEXT_MAX_LENGTH = 50_000


class ArticleCreate(BaseModel):
    title: str | None = Field(default=None, max_length=255)
    source_url: str | None = Field(default=None, max_length=2048)
    original_text: str = Field(min_length=1, max_length=ARTICLE_TEXT_MAX_LENGTH)
    language: str = Field(default="de", max_length=8)


class SongMetadataRead(BaseModel):
    """Song metadata shown alongside a "song" article. genius_song_id and
    metadata_fetched_at are internal and deliberately not exposed."""

    model_config = ConfigDict(from_attributes=True)

    title: str
    primary_artist: str
    album: str | None
    release_date: date | None
    release_date_display: str | None
    cover_url: str | None
    cover_thumbnail_url: str | None
    genius_url: str | None
    # False for songs saved with manually entered metadata, which the text editor lets the
    # user change (PATCH /articles/{id}/text's title/artist); Genius metadata is read-only.
    genius_linked: bool


class ArticleListItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    kind: ArticleKind
    title: str | None
    source_url: str | None
    language: str
    created_at: datetime
    updated_at: datetime
    word_count: int
    excerpt: str | None
    last_opened_at: datetime | None
    # Null unless kind == "song".
    song: SongMetadataRead | None
    # Distinct vocabulary items saved from this article. Computed by the list endpoint only;
    # None on single-article responses, which don't compute it.
    saved_words_count: int | None = None


class ArticleRead(ArticleListItem):
    original_text: str
    # The current user's song deck for this article (POST /decks/from-article/{id}), if any.
    # Always null for texts.
    song_deck_id: UUID | None = None


class ArticleKindCounts(BaseModel):
    song: int
    text: int


class ArticleListResponse(BaseModel):
    items: list[ArticleListItem]
    # Matching the current q/kind filters.
    total: int
    page: int
    page_size: int
    # The user's whole library per kind, ignoring q/kind (for "12 songs · 3 texts").
    counts: ArticleKindCounts


BULK_DELETE_MAX_IDS = 200


class ArticleBulkDeleteRequest(BaseModel):
    ids: list[UUID] = Field(min_length=1, max_length=BULK_DELETE_MAX_IDS)


class ArticleBulkDeleteResponse(BaseModel):
    deleted: int


class ArticleUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=255)


class ArticleTextUpdate(BaseModel):
    """PATCH /articles/{id}/text and its dry run, POST /articles/{id}/text/preview."""

    text: str = Field(min_length=1, max_length=ARTICLE_TEXT_MAX_LENGTH)
    # The article's updated_at exactly as a GET returned it: the edit is refused with a 409
    # when the article changed since (edited in another tab). Must carry a timezone.
    expected_updated_at: AwareDatetime
    # Only for songs saved without Genius (manually entered metadata); Genius-linked
    # metadata is read-only (422 metadata_read_only).
    title: str | None = Field(default=None, min_length=1, max_length=255)
    artist: str | None = Field(default=None, min_length=1, max_length=255)

    @field_validator("text")
    @classmethod
    def text_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("text must not be blank")
        return value

    @field_validator("title", "artist")
    @classmethod
    def strip_metadata(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("must not be blank")
        return stripped


class LostWordRead(BaseModel):
    word: str
    # The (old) line the word was on.
    line: str


class ArticleTextImpact(BaseModel):
    """What saving an edit does to the article's saved words."""

    # Saved occurrences left exactly where they were.
    kept: int
    # Saved occurrences that now sit at different offsets (same word, re-anchored).
    moved: int
    # Saved occurrences that can't be found in the new text and will be removed; their
    # vocabulary items stay.
    lost: list[LostWordRead]
    # Kept/moved occurrences whose line changed: their line translation is cleared and
    # shows as needing translation.
    context_changed: int
