import uuid
from typing import TYPE_CHECKING

from sqlalchemy import ForeignKey, Index, String, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin

if TYPE_CHECKING:
    from app.models.article import Article
    from app.models.song import Song


class Deck(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A user-defined, named grouping of vocabulary items for focused review.

    Decks are a pure filter over which flashcards get reviewed - SRS scheduling state lives
    entirely on Flashcard (one row per vocabulary item, never duplicated per deck), so
    reviewing a word while studying one deck updates its due date everywhere, including
    "All cards" and any other deck the same word happens to belong to.

    A "song deck" is one created from a song article (POST /decks/from-article/{id}) and
    keeps a link to it in `source_article_id`: at most one per user and article (partial
    unique index below). Deleting the song nulls the link (ON DELETE SET NULL) and leaves
    the deck and its words alone. The FK is single-column, so ownership (deck and article
    belong to the same user) is enforced by deck_service.create_deck_from_article, the only
    writer of this column.
    """

    __tablename__ = "decks"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    description: Mapped[str | None] = mapped_column(String(200), nullable=True)
    source_article_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("articles.id", ondelete="SET NULL"), nullable=True
    )

    vocabulary_items: Mapped[list["VocabularyItem"]] = relationship(  # noqa: F821
        "VocabularyItem", secondary="deck_items", back_populates="decks", viewonly=True
    )
    # The database nulls the column when the article goes (ON DELETE SET NULL).
    source_article: Mapped["Article | None"] = relationship()

    @property
    def source_song(self) -> "Song | None":
        """Song metadata of the linked article, for covers next to song decks. Queries that
        serialize decks in bulk eager-load it (deck_service.list_decks_for_user)."""
        return self.source_article.song if self.source_article is not None else None

    __table_args__ = (
        Index("ix_decks_user_id_name_lower", "user_id", func.lower(name), unique=True),
        Index(
            "ix_decks_user_id_source_article_id",
            "user_id",
            "source_article_id",
            unique=True,
            postgresql_where=source_article_id.is_not(None),
        ),
    )
