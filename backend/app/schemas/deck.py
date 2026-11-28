from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _non_empty_stripped(value: str) -> str:
    stripped = value.strip()
    if not stripped:
        raise ValueError("Deck name cannot be empty.")
    return stripped


class DeckCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    description: str | None = Field(default=None, max_length=200)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        return _non_empty_stripped(value)


class DeckUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    description: str | None = Field(default=None, max_length=200)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str | None) -> str | None:
        return _non_empty_stripped(value) if value is not None else value


class DeckSourceSong(BaseModel):
    """Just enough of the linked song to draw its cover next to the deck name."""

    model_config = ConfigDict(from_attributes=True)

    title: str
    primary_artist: str
    cover_url: str | None
    cover_thumbnail_url: str | None


class DeckRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    description: str | None
    # Set for song decks (created from a song article); null once that song is deleted.
    source_article_id: UUID | None
    source_song: DeckSourceSong | None
    created_at: datetime
    updated_at: datetime


class DeckListItem(DeckRead):
    total_count: int
    due_count: int


class DeckFromArticleRequest(BaseModel):
    # Add every word already saved from this article to the new deck.
    include_saved_words: bool = True


class DeckFromArticleResponse(BaseModel):
    deck: DeckListItem
    # Words added to the deck by this call: 0 when the song deck already existed.
    added_count: int
    created: bool


class DeckListResponse(BaseModel):
    items: list[DeckListItem]


class DeckItemsAddRequest(BaseModel):
    vocabulary_item_ids: list[UUID] = Field(min_length=1)
