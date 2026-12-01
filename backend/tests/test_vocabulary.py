import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from factories import make_song, make_user
from fastapi.testclient import TestClient
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models import (
    ArticleVocabulary,
    DictionaryEntry,
    Flashcard,
    ReviewLog,
    User,
    VocabularyItem,
)
from app.scripts.import_dictionary import import_dictionary
from app.services import vocabulary_service

FIXTURE_PATH = str(Path(__file__).parent / "fixtures" / "dictionary" / "sample.jsonl")
VALID_PASSWORD = "correct horse battery staple"


@pytest.fixture
def dictionary(db_session: Session) -> None:
    import_dictionary(FIXTURE_PATH, "test-version", db=db_session)


def _login_as(client: TestClient, db_session: Session, *, username: str, email: str) -> None:
    make_user(
        db_session, email=email, username=username, password=VALID_PASSWORD, email_verified=True
    )
    response = client.post(
        "/api/v1/auth/login", json={"identifier": username, "password": VALID_PASSWORD}
    )
    assert response.status_code == 200


def _create_article(client: TestClient, text: str) -> str:
    response = client.post("/api/v1/articles", json={"original_text": text})
    assert response.status_code == 201
    return response.json()["id"]


def _token_span(client: TestClient, article_id: str, text: str) -> tuple[int, int]:
    analysis = client.get(f"/api/v1/articles/{article_id}/analysis").json()
    for token in analysis["tokens"]:
        if token["text"] == text:
            return token["start"], token["end"]
    raise AssertionError(f"no token with text {text!r} in analysis")


def _save(client: TestClient, article_id: str, start: int, end: int):
    return client.post(
        "/api/v1/vocabulary", json={"article_id": article_id, "start": start, "end": end}
    )


class TestSaveVocabulary:
    def test_creates_item_and_occurrence_with_dictionary_data(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft.")
        start, end = _token_span(client, article_id, "Hund")

        response = _save(client, article_id, start, end)

        assert response.status_code == 201
        body = response.json()
        assert body["already_saved"] is False
        item = body["item"]
        assert item["lemma"] == "Hund"
        assert item["display_form"] == "Hund"
        assert item["grammar_metadata"]["gender"] == "Masc"
        assert item["grammar_metadata"]["plural"] == "Hunde"
        assert item["meaning"] == "dog"

    def test_saving_same_occurrence_again_is_not_duplicated(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft.")
        start, end = _token_span(client, article_id, "Hund")

        first = _save(client, article_id, start, end)
        second = _save(client, article_id, start, end)

        assert first.status_code == second.status_code == 201
        assert first.json()["already_saved"] is False
        assert second.json()["already_saved"] is True
        assert first.json()["item"]["id"] == second.json()["item"]["id"]
        assert db_session.query(ArticleVocabulary).count() == 1
        assert db_session.query(VocabularyItem).count() == 1

    def test_saving_same_lemma_in_a_different_article_reuses_item_new_occurrence(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_1 = _create_article(client, "Der Hund schläft.")
        start_1, end_1 = _token_span(client, article_1, "Hund")
        article_2 = _create_article(client, "Ein Hund bellt.")
        start_2, end_2 = _token_span(client, article_2, "Hund")

        first = _save(client, article_1, start_1, end_1)
        second = _save(client, article_2, start_2, end_2)

        assert first.json()["item"]["id"] == second.json()["item"]["id"]
        assert second.json()["already_saved"] is False
        assert db_session.query(VocabularyItem).count() == 1
        assert db_session.query(ArticleVocabulary).count() == 2

    def test_concurrent_save_race_reuses_item_not_integrity_error(
        self, client: TestClient, db_session: Session, dictionary: None, monkeypatch
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft.")
        start, end = _token_span(client, article_id, "Hund")

        real_find = vocabulary_service._find_item_by_lemma
        calls = {"n": 0}

        def flaky_find(db, user_id, lemma):
            calls["n"] += 1
            if calls["n"] == 1:
                return None
            return real_find(db, user_id, lemma)

        monkeypatch.setattr(vocabulary_service, "_find_item_by_lemma", flaky_find)

        response = _save(client, article_id, start, end)

        assert response.status_code == 201
        assert db_session.query(VocabularyItem).count() == 1

    def test_phrase_and_separable_verb_save_correctly(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Ich rufe dich morgen an. Vor allem mag ich das.")

        verb_start, verb_end = _token_span(client, article_id, "rufe")
        verb_response = _save(client, article_id, verb_start, verb_end)
        assert verb_response.status_code == 201
        assert verb_response.json()["item"]["lemma"] == "anrufen"

        vor_start, _ = _token_span(client, article_id, "Vor")
        _, allem_end = _token_span(client, article_id, "allem")
        phrase_response = _save(client, article_id, vor_start, allem_end)
        assert phrase_response.status_code == 201
        assert phrase_response.json()["item"]["lemma"] == "Vor allem"

    def test_other_user_article_gets_404(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft.")
        client.post("/api/v1/auth/logout")

        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")
        response = _save(client, article_id, 0, 3)

        assert response.status_code == 404

    def test_unverified_user_gets_403(self, client: TestClient, db_session: Session) -> None:
        make_user(
            db_session, email="alex@example.com", username="alex_morgan", password=VALID_PASSWORD
        )
        client.post(
            "/api/v1/auth/login",
            json={"identifier": "alex_morgan", "password": VALID_PASSWORD},
        )

        response = _save(client, "00000000-0000-0000-0000-000000000000", 0, 3)

        assert response.status_code == 403


class TestListVocabulary:
    def test_lists_newest_first(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft. Das Buch liegt da.")
        hund_start, hund_end = _token_span(client, article_id, "Hund")
        buch_start, buch_end = _token_span(client, article_id, "Buch")
        _save(client, article_id, hund_start, hund_end)
        _save(client, article_id, buch_start, buch_end)
        # Both saves happen inside this test's single savepoint-joined transaction, where
        # Postgres's now() is transaction-scoped — back-to-back inserts can get an identical
        # created_at. Force an unambiguous order rather than relying on real-time ticking.
        db_session.query(VocabularyItem).filter_by(lemma="Buch").update(
            {"created_at": datetime.now(UTC) + timedelta(seconds=1)}
        )
        db_session.commit()

        response = client.get("/api/v1/vocabulary")

        assert response.status_code == 200
        body = response.json()
        assert body["total"] == 2
        assert [item["lemma"] for item in body["items"]] == ["Buch", "Hund"]

    def test_search_filters_by_text(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft. Das Buch liegt da.")
        hund_start, hund_end = _token_span(client, article_id, "Hund")
        buch_start, buch_end = _token_span(client, article_id, "Buch")
        _save(client, article_id, hund_start, hund_end)
        _save(client, article_id, buch_start, buch_end)

        response = client.get("/api/v1/vocabulary", params={"search": "hun"})

        assert response.status_code == 200
        body = response.json()
        assert [item["lemma"] for item in body["items"]] == ["Hund"]

    def test_pos_filter(self, client: TestClient, db_session: Session, dictionary: None) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Ich rufe dich morgen an. Der Hund schläft.")
        verb_start, verb_end = _token_span(client, article_id, "rufe")
        noun_start, noun_end = _token_span(client, article_id, "Hund")
        _save(client, article_id, verb_start, verb_end)
        _save(client, article_id, noun_start, noun_end)

        response = client.get("/api/v1/vocabulary", params={"pos": "NOUN"})

        assert response.status_code == 200
        assert [item["lemma"] for item in response.json()["items"]] == ["Hund"]

    def test_pagination(self, client: TestClient, db_session: Session, dictionary: None) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft. Das Buch liegt da.")
        hund_start, hund_end = _token_span(client, article_id, "Hund")
        buch_start, buch_end = _token_span(client, article_id, "Buch")
        _save(client, article_id, hund_start, hund_end)
        _save(client, article_id, buch_start, buch_end)

        response = client.get("/api/v1/vocabulary", params={"page": 1, "page_size": 1})

        assert response.status_code == 200
        body = response.json()
        assert len(body["items"]) == 1
        assert body["total"] == 2

    def test_does_not_list_other_users_items(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft.")
        start, end = _token_span(client, article_id, "Hund")
        _save(client, article_id, start, end)
        client.post("/api/v1/auth/logout")

        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")
        response = client.get("/api/v1/vocabulary")

        assert response.status_code == 200
        assert response.json()["items"] == []


class TestGetEditDeleteVocabulary:
    def _save_hund(self, client: TestClient, db_session: Session) -> tuple[str, str]:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft.")
        start, end = _token_span(client, article_id, "Hund")
        item_id = _save(client, article_id, start, end).json()["item"]["id"]
        return article_id, item_id

    def test_get_item_includes_occurrences(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        article_id, item_id = self._save_hund(client, db_session)

        response = client.get(f"/api/v1/vocabulary/{item_id}")

        assert response.status_code == 200
        body = response.json()
        assert len(body["occurrences"]) == 1
        assert body["occurrences"][0]["article_id"] == article_id

    def test_patch_updates_editable_fields(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _, item_id = self._save_hund(client, db_session)

        response = client.patch(
            f"/api/v1/vocabulary/{item_id}",
            json={"meaning": "my own note on meaning", "notes": "remember this one"},
        )

        assert response.status_code == 200
        body = response.json()
        assert body["meaning"] == "my own note on meaning"
        assert body["notes"] == "remember this one"

    def test_delete_removes_item(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _, item_id = self._save_hund(client, db_session)

        delete_response = client.delete(f"/api/v1/vocabulary/{item_id}")
        assert delete_response.status_code == 204

        get_response = client.get(f"/api/v1/vocabulary/{item_id}")
        assert get_response.status_code == 404

    def test_other_user_cannot_get_edit_or_delete(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _, item_id = self._save_hund(client, db_session)
        client.post("/api/v1/auth/logout")

        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")
        assert client.get(f"/api/v1/vocabulary/{item_id}").status_code == 404
        assert client.patch(f"/api/v1/vocabulary/{item_id}", json={"notes": "x"}).status_code == 404
        assert client.delete(f"/api/v1/vocabulary/{item_id}").status_code == 404


def _token_spans(client: TestClient, article_id: str, text: str) -> list[tuple[int, int]]:
    analysis = client.get(f"/api/v1/articles/{article_id}/analysis").json()
    return [(t["start"], t["end"]) for t in analysis["tokens"] if t["text"] == text]


def _remove(client: TestClient, item_id: str, article_id: str):
    return client.delete(
        f"/api/v1/vocabulary/{item_id}/occurrences", params={"article_id": article_id}
    )


def _flashcard_for(db_session: Session, item_id: str) -> Flashcard | None:
    return db_session.scalars(
        select(Flashcard).where(Flashcard.vocabulary_item_id == uuid.UUID(item_id))
    ).one_or_none()


class TestRemoveFromArticle:
    """DELETE /api/v1/vocabulary/{item_id}/occurrences?article_id= (the Reader's toggle)."""

    def test_last_occurrence_deletes_item_and_card_but_keeps_review_logs(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft.")
        item_id = _save(client, article_id, *_token_span(client, article_id, "Hund")).json()[
            "item"
        ]["id"]
        flashcard = _flashcard_for(db_session, item_id)
        review = client.post(
            "/api/v1/reviews", json={"flashcard_id": str(flashcard.id), "rating": "good"}
        )
        assert review.status_code == 201

        response = _remove(client, item_id, article_id)

        assert response.status_code == 200
        assert response.json() == {
            "item_deleted": True,
            "remaining_occurrences": 0,
            "remaining_articles": 0,
        }
        db_session.expire_all()
        assert client.get(f"/api/v1/vocabulary/{item_id}").status_code == 404
        assert _flashcard_for(db_session, item_id) is None
        log = db_session.scalars(select(ReviewLog)).one()
        assert log.flashcard_id is None
        assert log.lemma == "Hund"

    def test_other_occurrences_keep_the_item(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        first = _create_article(client, "Der Hund schläft.")
        second = _create_article(client, "Ein Hund bellt.")
        item_id = _save(client, first, *_token_span(client, first, "Hund")).json()["item"]["id"]
        _save(client, second, *_token_span(client, second, "Hund"))

        response = _remove(client, item_id, first)

        assert response.json() == {
            "item_deleted": False,
            "remaining_occurrences": 1,
            "remaining_articles": 1,
        }
        detail = client.get(f"/api/v1/vocabulary/{item_id}").json()
        assert [o["article_id"] for o in detail["occurrences"]] == [second]
        assert _flashcard_for(db_session, item_id) is not None
        assert client.get(f"/api/v1/articles/{first}/vocabulary-occurrences").json() == []

    def test_counts_remaining_articles_not_just_occurrences(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        first = _create_article(client, "Der Hund schläft.")
        other = _create_article(client, "Der Hund bellt. Der Hund schläft.")
        item_id = _save(client, first, *_token_span(client, first, "Hund")).json()["item"]["id"]
        for span in _token_spans(client, other, "Hund"):
            _save(client, other, *span)

        response = _remove(client, item_id, first)

        assert response.json() == {
            "item_deleted": False,
            "remaining_occurrences": 2,
            "remaining_articles": 1,
        }

    def test_removes_every_occurrence_in_that_article(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund bellt. Der Hund schläft.")
        spans = _token_spans(client, article_id, "Hund")
        assert len(spans) == 2
        item_ids = {_save(client, article_id, *span).json()["item"]["id"] for span in spans}
        assert len(item_ids) == 1
        (item_id,) = item_ids

        response = _remove(client, item_id, article_id)

        assert response.json() == {
            "item_deleted": True,
            "remaining_occurrences": 0,
            "remaining_articles": 0,
        }
        assert db_session.query(ArticleVocabulary).count() == 0

    def test_item_moves_its_example_off_a_removed_occurrence(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        first = _create_article(client, "Der Hund schläft.")
        second = _create_article(client, "Ein Hund bellt.")
        saved = _save(client, first, *_token_span(client, first, "Hund")).json()
        item_id = saved["item"]["id"]
        _save(client, second, *_token_span(client, second, "Hund"))
        client.patch(
            f"/api/v1/vocabulary/{item_id}", json={"example_occurrence_id": saved["occurrence_id"]}
        )

        _remove(client, item_id, first)

        # The pinned example pointed at the removed occurrence: the FK nulls it, and the
        # item stays readable (falls back to its first remaining occurrence).
        detail = client.get(f"/api/v1/vocabulary/{item_id}")
        assert detail.status_code == 200
        assert detail.json()["example_occurrence_id"] is None

    def test_other_users_item_or_article_gets_404(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        alex_article = _create_article(client, "Der Hund schläft.")
        item_id = _save(client, alex_article, *_token_span(client, alex_article, "Hund")).json()[
            "item"
        ]["id"]
        client.post("/api/v1/auth/logout")

        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")
        bailey_article = _create_article(client, "Der Hund bellt.")
        bailey_item = _save(
            client, bailey_article, *_token_span(client, bailey_article, "Hund")
        ).json()["item"]["id"]

        assert _remove(client, item_id, alex_article).status_code == 404
        assert _remove(client, bailey_item, alex_article).status_code == 404
        assert db_session.query(ArticleVocabulary).count() == 2

    def test_item_not_saved_in_that_article_gets_404_and_is_kept(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        saved_in = _create_article(client, "Der Hund schläft.")
        unrelated = _create_article(client, "Das Buch liegt da.")
        item_id = _save(client, saved_in, *_token_span(client, saved_in, "Hund")).json()["item"][
            "id"
        ]

        response = _remove(client, item_id, unrelated)

        assert response.status_code == 404
        assert response.json()["detail"]["code"] == "not_saved_in_article"
        assert client.get(f"/api/v1/vocabulary/{item_id}").status_code == 200

    def test_requires_article_id(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft.")
        item_id = _save(client, article_id, *_token_span(client, article_id, "Hund")).json()[
            "item"
        ]["id"]

        assert client.delete(f"/api/v1/vocabulary/{item_id}/occurrences").status_code == 422


class TestOccurrenceSummaries:
    """GET /articles/{id}/vocabulary-occurrences: what the Reader's toggle decides from."""

    def test_reports_total_occurrences_and_review_count(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        first = _create_article(client, "Der Hund schläft. Das Buch liegt da.")
        second = _create_article(client, "Ein Hund bellt.")
        hund_id = _save(client, first, *_token_span(client, first, "Hund")).json()["item"]["id"]
        buch_id = _save(client, first, *_token_span(client, first, "Buch")).json()["item"]["id"]
        _save(client, second, *_token_span(client, second, "Hund"))
        hund_card = _flashcard_for(db_session, hund_id)
        for rating in ("again", "good"):
            client.post(
                "/api/v1/reviews", json={"flashcard_id": str(hund_card.id), "rating": rating}
            )

        rows = client.get(f"/api/v1/articles/{first}/vocabulary-occurrences").json()

        by_item = {row["vocabulary_item_id"]: row for row in rows}
        assert by_item[hund_id]["total_occurrences"] == 2
        # Counted from review_logs: "again" reset repetitions, it still counts as a review.
        assert by_item[hund_id]["review_count"] == 2
        assert by_item[buch_id]["total_occurrences"] == 1
        assert by_item[buch_id]["review_count"] == 0


class TestArticleDeletionPolicy:
    def test_deleting_article_keeps_item_removes_occurrence(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Der Hund schläft.")
        start, end = _token_span(client, article_id, "Hund")
        item_id = _save(client, article_id, start, end).json()["item"]["id"]

        delete_response = client.delete(f"/api/v1/articles/{article_id}")
        assert delete_response.status_code == 204

        get_item_response = client.get(f"/api/v1/vocabulary/{item_id}")
        assert get_item_response.status_code == 200
        assert get_item_response.json()["occurrences"] == []
        assert db_session.query(ArticleVocabulary).count() == 0


PLURALS_FIXTURE_PATH = str(Path(__file__).parent / "fixtures" / "dictionary" / "plurals.jsonl")


class TestPluralSnapshotNounsOnly:
    def test_verb_snapshot_has_no_plural_even_with_a_stale_dictionary_row(
        self, client: TestClient, db_session: Session
    ) -> None:
        import_dictionary(PLURALS_FIXTURE_PATH, "test-version", db=db_session)
        # A row as the old import left it.
        db_session.execute(
            update(DictionaryEntry)
            .where(DictionaryEntry.lemma == "wissen")
            .values(plural="wisset!")
        )
        db_session.flush()
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Ich wüsste es gern.")
        start, end = _token_span(client, article_id, "wüsste")

        item = _save(client, article_id, start, end).json()["item"]

        assert item["part_of_speech"] == "VERB"
        assert "plural" not in item["grammar_metadata"]
        assert "plural_only" not in item["grammar_metadata"]

    def test_noun_snapshot_keeps_its_plural(self, client: TestClient, db_session: Session) -> None:
        import_dictionary(PLURALS_FIXTURE_PATH, "test-version", db=db_session)
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = _create_article(client, "Das Haus ist alt.")
        start, end = _token_span(client, article_id, "Haus")

        item = _save(client, article_id, start, end).json()["item"]

        assert item["grammar_metadata"]["plural"] == "Häuser"


class TestSongAndArtistFilters:
    """Invented lyric-style lines only (CLAUDE.md)."""

    @pytest.fixture
    def library(self, client: TestClient, db_session: Session) -> dict[str, str]:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        user = db_session.scalar(select(User).where(User.username == "alex_morgan"))
        nachtlicht = make_song(
            db_session,
            user,
            title="Nachtlicht",
            primary_artist="Die Erfundenen",
            genius_song_id=1,
            lyrics="Ich lauf durch die Nacht\nDie Stadt ist noch wach\nUnd ich lauf allein",
        )
        morgenrot = make_song(
            db_session,
            user,
            title="Morgenrot",
            primary_artist="die erfundenen",
            genius_song_id=2,
            lyrics="Die Stadt erwacht im Licht\nIch lauf nach Haus",
        )
        tanz = make_song(
            db_session,
            user,
            title="Tanzfläche",
            primary_artist="Andere Band",
            genius_song_id=3,
            lyrics="Wir tanzen bis zum Morgen",
        )
        text_id = _create_article(client, "Der Hund schläft.")
        ids = {
            "nachtlicht": str(nachtlicht.id),
            "morgenrot": str(morgenrot.id),
            "tanz": str(tanz.id),
            "text": text_id,
        }

        def save(article: str, word: str, nth: int = 0) -> str:
            tokens = client.get(f"/api/v1/articles/{ids[article]}/analysis").json()["tokens"]
            token = [t for t in tokens if t["text"] == word][nth]
            response = _save(client, ids[article], token["start"], token["end"])
            assert response.status_code == 201
            return response.json()["item"]["id"]

        ids["Nacht"] = save("nachtlicht", "Nacht")
        ids["Stadt"] = save("nachtlicht", "Stadt")
        # The same word twice in one song, and again in another song by the same artist:
        # still one item, never a duplicate row.
        ids["lauf"] = save("nachtlicht", "lauf", 0)
        assert save("nachtlicht", "lauf", 1) == ids["lauf"]
        assert save("morgenrot", "lauf") == ids["lauf"]
        assert save("morgenrot", "Stadt") == ids["Stadt"]
        ids["Licht"] = save("morgenrot", "Licht")
        ids["tanzen"] = save("tanz", "tanzen")
        ids["Hund"] = save("text", "Hund")
        return ids

    def _ids(self, client: TestClient, **params: str) -> list[str]:
        body = client.get("/api/v1/vocabulary", params={"page_size": 100, **params}).json()
        ids = [item["id"] for item in body["items"]]
        assert body["total"] == len(ids)
        assert len(ids) == len(set(ids)), "duplicate rows"
        return ids

    def test_filters_by_article(self, client: TestClient, library: dict[str, str]) -> None:
        ids = self._ids(client, article_id=library["nachtlicht"])

        assert sorted(ids) == sorted([library["Nacht"], library["Stadt"], library["lauf"]])

    def test_filters_by_artist_case_insensitively(
        self, client: TestClient, library: dict[str, str]
    ) -> None:
        ids = self._ids(client, artist="  DIE ERFUNDENEN ")

        assert sorted(ids) == sorted(
            [library["Nacht"], library["Stadt"], library["lauf"], library["Licht"]]
        )

    def test_combines_with_search_deck_and_each_other(
        self, client: TestClient, library: dict[str, str]
    ) -> None:
        deck = client.post("/api/v1/decks", json={"name": "Licht und Nacht"}).json()
        client.post(
            f"/api/v1/decks/{deck['id']}/items",
            json={"vocabulary_item_ids": [library["Licht"], library["Nacht"], library["Hund"]]},
        )

        assert self._ids(client, artist="die erfundenen", search="sta") == [library["Stadt"]]
        assert sorted(self._ids(client, artist="die erfundenen", deck_id=deck["id"])) == sorted(
            [library["Licht"], library["Nacht"]]
        )
        assert self._ids(
            client, article_id=library["morgenrot"], artist="Die Erfundenen", deck_id=deck["id"]
        ) == [library["Licht"]]
        assert self._ids(client, article_id=library["tanz"], artist="Die Erfundenen") == []

    def test_unknown_article_or_artist_matches_nothing(
        self, client: TestClient, library: dict[str, str]
    ) -> None:
        assert self._ids(client, article_id=str(uuid.uuid4())) == []
        assert self._ids(client, artist="Niemand") == []

    def test_sources_counts(self, client: TestClient, library: dict[str, str]) -> None:
        body = client.get("/api/v1/vocabulary/sources").json()

        by_id = {source["article_id"]: source for source in body["sources"]}
        assert {
            key: by_id[library[key]]["saved_words_count"]
            for key in ("nachtlicht", "morgenrot", "tanz", "text")
        } == {"nachtlicht": 3, "morgenrot": 3, "tanz": 1, "text": 1}
        assert by_id[library["text"]]["song"] is None
        assert by_id[library["text"]]["kind"] == "text"
        song = by_id[library["nachtlicht"]]["song"]
        assert song["primary_artist"] == "Die Erfundenen"
        assert song["cover_thumbnail_url"] is not None
        # Distinct words per artist (Stadt and lauf are in both songs), both spellings merged.
        artists = {
            artist["name"].lower(): artist["saved_words_count"] for artist in body["artists"]
        }
        assert artists == {"die erfundenen": 4, "andere band": 1}

    def test_sources_are_only_the_users_own(
        self, client: TestClient, db_session: Session, library: dict[str, str]
    ) -> None:
        client.post("/api/v1/auth/logout")
        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")

        assert client.get("/api/v1/vocabulary/sources").json() == {"sources": [], "artists": []}
        assert self._ids(client, article_id=library["nachtlicht"]) == []
