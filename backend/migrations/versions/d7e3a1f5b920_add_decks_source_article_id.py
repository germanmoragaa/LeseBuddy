"""add decks.source_article_id for song decks

Revision ID: d7e3a1f5b920
Revises: c5d2b8e41a09
Create Date: 2026-11-28 07:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d7e3a1f5b920"
down_revision: str | Sequence[str] | None = "c5d2b8e41a09"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("decks", sa.Column("source_article_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_decks_source_article_id_articles",
        "decks",
        "articles",
        ["source_article_id"],
        ["id"],
        ondelete="SET NULL",
    )
    # At most one song deck per user and article; unlinked decks are unrestricted.
    op.create_index(
        "ix_decks_user_id_source_article_id",
        "decks",
        ["user_id", "source_article_id"],
        unique=True,
        postgresql_where=sa.text("source_article_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_decks_user_id_source_article_id", table_name="decks")
    op.drop_constraint("fk_decks_source_article_id_articles", "decks", type_="foreignkey")
    op.drop_column("decks", "source_article_id")
