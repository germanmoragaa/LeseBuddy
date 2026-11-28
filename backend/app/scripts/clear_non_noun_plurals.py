"""One-off cleanup: removes plurals that were never plurals, without a full re-import.

    uv run python -m app.scripts.clear_non_noun_plurals

import_dictionary.py used to store the first form tagged "plural" for every entry, so verbs
and adjectives got inflected forms as their "plural" (e.g. "wissen" -> "wisset!", an
imperative plural). The import now keeps a plural for nouns only (their nominative plural),
and this script brings existing data in line:

1. dictionary_entries: `plural` = NULL for every entry whose pos isn't "noun". Noun rows are
   left alone: their first plural-tagged form already was the nominative plural.
2. vocabulary_items: drops the `plural`/`plural_only` snapshot keys from grammar_metadata of
   items whose part_of_speech isn't a noun, so no card or drawer shows them.

Same approach as backfill_dictionary_gender.py: the affected ids are loaded first, then
updated by primary key in short, separately committed batches on the untimed engine (an
UPDATE filtered on pos/plural directly would scan the whole table per batch). Idempotent: a
second run finds nothing to change.
"""

import time
import uuid

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.orm import Session

from app.core.db import UntimedSessionLocal
from app.models import DictionaryEntry, VocabularyItem
from app.models.dictionary_entry import DATASET_NOUN_POS

BATCH_SIZE = 5000
# spaCy UPOS values whose saved snapshot may keep a plural (see review_service.NOUN_POS).
NOUN_PART_OF_SPEECH = ("NOUN", "PROPN")
PLURAL_SNAPSHOT_KEYS = ("plural", "plural_only")


def _clear_dictionary_plurals(session: Session, batch_size: int) -> int:
    ids: list[uuid.UUID] = list(
        session.scalars(
            select(DictionaryEntry.id).where(
                DictionaryEntry.pos != DATASET_NOUN_POS, DictionaryEntry.plural.is_not(None)
            )
        ).all()
    )
    for start in range(0, len(ids), batch_size):
        batch = ids[start : start + batch_size]
        session.execute(
            update(DictionaryEntry).where(DictionaryEntry.id.in_(batch)).values(plural=None)
        )
        session.commit()
        print(f"  ...{min(start + batch_size, len(ids))}/{len(ids)} dictionary entries", flush=True)
    return len(ids)


def _clear_vocabulary_plurals(session: Session) -> int:
    has_plural_key = VocabularyItem.grammar_metadata.has_any(array(PLURAL_SNAPSHOT_KEYS))
    # jsonb - text[]: drops every listed key in one go.
    stripped = VocabularyItem.grammar_metadata.op("-")(array(PLURAL_SNAPSHOT_KEYS))
    result = session.execute(
        update(VocabularyItem)
        .where(VocabularyItem.part_of_speech.not_in(NOUN_PART_OF_SPEECH), has_plural_key)
        .values(grammar_metadata=stripped)
        .returning(VocabularyItem.id)
    )
    cleared = len(result.all())
    session.commit()
    return cleared


def clear_non_noun_plurals(
    db: Session | None = None, batch_size: int = BATCH_SIZE
) -> tuple[int, int]:
    """Returns (dictionary_entries_cleared, vocabulary_items_cleared). `db` is optional so
    tests can pass the savepoint-joined db_session; the CLI uses the untimed engine."""
    owns_session = db is None
    session = db if db is not None else UntimedSessionLocal()
    try:
        entries = _clear_dictionary_plurals(session, batch_size)
        items = _clear_vocabulary_plurals(session)
    except BaseException:
        session.rollback()
        raise
    finally:
        if owns_session:
            session.close()
    return entries, items


def main() -> None:
    started = time.perf_counter()
    entries, items = clear_non_noun_plurals()
    print(
        f"Done: cleared the plural on {entries} non-noun dictionary entries and on {items} "
        f"non-noun vocabulary items, {time.perf_counter() - started:.1f}s.",
        flush=True,
    )


if __name__ == "__main__":
    main()
