"""drop articles.reading_position (reading progress removed)

Revision ID: e4b8c2d6f013
Revises: d7e3a1f5b920
Create Date: 2026-11-28 09:00:00.000000

The saved scroll position and the progress bars built on it are gone; last_opened_at (and
its index) stays for sort=recent and "Opened … ago". The downgrade brings the column back
empty: the dropped positions can't be restored.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e4b8c2d6f013"
down_revision: str | Sequence[str] | None = "d7e3a1f5b920"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_column("articles", "reading_position")


def downgrade() -> None:
    op.add_column("articles", sa.Column("reading_position", sa.Integer(), nullable=True))
