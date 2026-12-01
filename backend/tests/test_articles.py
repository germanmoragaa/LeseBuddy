import unicodedata
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

import pytest
from factories import make_article, make_song, make_user
from fastapi.testclient import TestClient
from sqlalchemy import event, func, select, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from app.models import Article, ArticleVocabulary, Song, User, VocabularyItem

VALID_PASSWORD = "correct horse battery staple"


def _login_as(client: TestClient, db_session: Session, *, username: str, email: str) -> User:
    user = make_user(
        db_session, email=email, username=username, password=VALID_PASSWORD, email_verified=True
    )
    response = client.post(
        "/api/v1/auth/login", json={"identifier": username, "password": VALID_PASSWORD}
    )
    assert response.status_code == 200
    return user


class TestCreateArticle:
    def test_creates_and_returns_article(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")

        response = client.post(
            "/api/v1/articles",
            json={"title": "Der Froschkönig", "original_text": "Es war einmal..."},
        )

        assert response.status_code == 201
        body = response.json()
        assert body["title"] == "Der Froschkönig"
        assert body["original_text"] == "Es war einmal..."
        assert body["language"] == "de"

    def test_normalizes_text_to_nfc(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        # "ü" as a decomposed base letter + combining diaeresis (NFD), not the precomposed
        # NFC codepoint — must be stored normalized so later offset-based analysis is
        # consistent regardless of how the client encoded the input.
        decomposed = unicodedata.normalize("NFD", "Müller")
        assert decomposed != "Müller"

        response = client.post("/api/v1/articles", json={"original_text": decomposed})

        assert response.status_code == 201
        stored = response.json()["original_text"]
        assert stored == unicodedata.normalize("NFC", decomposed)
        assert stored == "Müller"

    def test_rejects_text_over_max_length(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")

        response = client.post("/api/v1/articles", json={"original_text": "a" * 50_001})

        assert response.status_code == 422

    def test_rejects_empty_text(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")

        response = client.post("/api/v1/articles", json={"original_text": ""})

        assert response.status_code == 422

    def test_unverified_user_gets_403(self, client: TestClient, db_session: Session) -> None:
        make_user(
            db_session, email="alex@example.com", username="alex_morgan", password=VALID_PASSWORD
        )
        client.post(
            "/api/v1/auth/login",
            json={"identifier": "alex_morgan", "password": VALID_PASSWORD},
        )

        response = client.post("/api/v1/articles", json={"original_text": "Hallo."})

        assert response.status_code == 403


class TestListArticles:
    def test_lists_only_own_articles_without_full_text(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        client.post("/api/v1/articles", json={"title": "First", "original_text": "Text eins."})
        client.post("/api/v1/articles", json={"title": "Second", "original_text": "Text zwei."})

        response = client.get("/api/v1/articles")

        assert response.status_code == 200
        body = response.json()
        assert body["total"] == 2
        assert body["page"] == 1
        assert body["page_size"] == 20
        items = body["items"]
        assert len(items) == 2
        assert {item["title"] for item in items} == {"First", "Second"}
        assert all("original_text" not in item for item in items)

    def test_response_has_exactly_the_paginated_shape_through_the_real_app(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        client.post("/api/v1/articles", json={"title": "First", "original_text": "Text eins."})

        response = client.get("/api/v1/articles")

        body = response.json()
        assert set(body.keys()) == {"items", "total", "page", "page_size", "counts"}
        assert set(body["items"][0].keys()) == {
            "id",
            "kind",
            "title",
            "source_url",
            "language",
            "created_at",
            "updated_at",
            "word_count",
            "excerpt",
            "last_opened_at",
            "song",
            "saved_words_count",
        }
        # Reading progress was removed: no per-item progress, not even as null.
        assert "progress_percent" not in body["items"][0]

    def test_does_not_list_other_users_articles(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        client.post("/api/v1/articles", json={"original_text": "Alex's text."})
        client.post("/api/v1/auth/logout")

        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")
        response = client.get("/api/v1/articles")

        assert response.status_code == 200
        assert response.json() == {
            "items": [],
            "total": 0,
            "page": 1,
            "page_size": 20,
            "counts": {"song": 0, "text": 0},
        }

    def test_orders_most_recently_created_first(
        self, client: TestClient, db_session: Session
    ) -> None:
        # The whole test runs inside one DB transaction (see conftest.db_session), so Postgres'
        # now() ties across both inserts — backdate the first article explicitly to exercise the
        # ORDER BY clause itself rather than relying on wall-clock gaps between requests.
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        first = client.post(
            "/api/v1/articles", json={"title": "First", "original_text": "Text eins."}
        ).json()
        client.post("/api/v1/articles", json={"title": "Second", "original_text": "Text zwei."})
        db_session.execute(
            text("UPDATE articles SET created_at = created_at - interval '1 hour' WHERE id = :id"),
            {"id": first["id"]},
        )
        db_session.commit()

        response = client.get("/api/v1/articles")

        titles = [item["title"] for item in response.json()["items"]]
        assert titles == ["Second", "First"]

    def test_includes_word_count_and_excerpt(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        client.post(
            "/api/v1/articles", json={"title": "First", "original_text": "Ein kurzer Text hier."}
        )

        item = client.get("/api/v1/articles").json()["items"][0]

        assert item["word_count"] == 4
        assert item["excerpt"] == "Ein kurzer Text hier."
        # No reading-time estimate: word_count / wpm is meaningless for song lyrics.
        assert not any("reading" in key or "minutes" in key for key in item)

    def test_long_excerpt_is_cut_with_a_real_ellipsis(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        client.post("/api/v1/articles", json={"original_text": "Wort " * 100})

        excerpt = client.get("/api/v1/articles").json()["items"][0]["excerpt"]

        # One U+2026 character, never a mis-decoded "â€¦".
        assert excerpt.endswith("Wort…")
        assert "â" not in excerpt

    def test_paginates_results(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        for index in range(3):
            client.post(
                "/api/v1/articles", json={"title": f"Text {index}", "original_text": "Hallo."}
            )

        response = client.get("/api/v1/articles", params={"page": 1, "page_size": 2})

        body = response.json()
        assert body["total"] == 3
        assert len(body["items"]) == 2

        second_page = client.get("/api/v1/articles", params={"page": 2, "page_size": 2}).json()
        assert len(second_page["items"]) == 1

    def test_default_sort_ignores_last_opened_at(
        self, client: TestClient, db_session: Session
    ) -> None:
        # Without sort=recent, ordering must stay creation-order even once an article has
        # been opened — opening an old article shouldn't reorder the default article list.
        # As in test_orders_most_recently_created_first above, the whole test runs inside one
        # DB transaction, so Postgres' now() ties across both inserts — backdate the first
        # article explicitly rather than relying on wall-clock gaps between requests.
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        first = client.post(
            "/api/v1/articles", json={"title": "First", "original_text": "Text eins."}
        ).json()
        client.post("/api/v1/articles", json={"title": "Second", "original_text": "Text zwei."})
        db_session.execute(
            text("UPDATE articles SET created_at = created_at - interval '1 hour' WHERE id = :id"),
            {"id": first["id"]},
        )
        db_session.commit()
        client.post(f"/api/v1/articles/{first['id']}/open")

        response = client.get("/api/v1/articles")

        titles = [item["title"] for item in response.json()["items"]]
        assert titles == ["Second", "First"]

    def test_sort_recent_orders_by_last_opened_then_created(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        first = client.post(
            "/api/v1/articles", json={"title": "First", "original_text": "Text eins."}
        ).json()
        client.post("/api/v1/articles", json={"title": "Second", "original_text": "Text zwei."})

        # Opening the older article should bump it to the top under sort=recent.
        open_response = client.post(f"/api/v1/articles/{first['id']}/open")
        assert open_response.status_code == 200

        response = client.get("/api/v1/articles", params={"sort": "recent"})

        titles = [item["title"] for item in response.json()["items"]]
        assert titles == ["First", "Second"]

    def test_sort_recent_falls_back_to_created_at_when_never_opened(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        first = client.post(
            "/api/v1/articles", json={"title": "First", "original_text": "Text eins."}
        ).json()
        client.post("/api/v1/articles", json={"title": "Second", "original_text": "Text zwei."})
        db_session.execute(
            text("UPDATE articles SET created_at = created_at - interval '1 hour' WHERE id = :id"),
            {"id": first["id"]},
        )
        db_session.commit()

        response = client.get("/api/v1/articles", params={"sort": "recent"})

        titles = [item["title"] for item in response.json()["items"]]
        assert titles == ["Second", "First"]

    def test_last_opened_at_is_null_until_the_article_is_opened(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post("/api/v1/articles", json={"original_text": "Ein kurzer Text."}).json()
        assert client.get("/api/v1/articles").json()["items"][0]["last_opened_at"] is None

        client.post(f"/api/v1/articles/{created['id']}/open")

        assert client.get("/api/v1/articles").json()["items"][0]["last_opened_at"] is not None


class TestGetArticle:
    def test_owner_can_fetch_their_article(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post(
            "/api/v1/articles", json={"title": "Mine", "original_text": "Mein Text."}
        ).json()

        response = client.get(f"/api/v1/articles/{created['id']}")

        assert response.status_code == 200
        assert response.json()["original_text"] == "Mein Text."

    def test_other_user_gets_404_not_403(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post(
            "/api/v1/articles", json={"original_text": "Alex's private text."}
        ).json()
        client.post("/api/v1/auth/logout")

        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")
        response = client.get(f"/api/v1/articles/{created['id']}")

        assert response.status_code == 404

    def test_unknown_id_gets_404(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")

        response = client.get("/api/v1/articles/00000000-0000-0000-0000-000000000000")

        assert response.status_code == 404


class TestUpdateArticle:
    def test_owner_can_rename_their_article(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post(
            "/api/v1/articles", json={"title": "Old title", "original_text": "Mein Text."}
        ).json()

        response = client.patch(f"/api/v1/articles/{created['id']}", json={"title": "New title"})

        assert response.status_code == 200
        assert response.json()["title"] == "New title"
        assert client.get(f"/api/v1/articles/{created['id']}").json()["title"] == "New title"

    def test_rejects_empty_title(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post(
            "/api/v1/articles", json={"title": "Old title", "original_text": "Mein Text."}
        ).json()

        response = client.patch(f"/api/v1/articles/{created['id']}", json={"title": ""})

        assert response.status_code == 422

    def test_other_user_gets_404_not_403(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post(
            "/api/v1/articles", json={"original_text": "Alex's private text."}
        ).json()
        client.post("/api/v1/auth/logout")

        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")
        response = client.patch(f"/api/v1/articles/{created['id']}", json={"title": "Hijacked"})

        assert response.status_code == 404


class TestDeleteArticle:
    def test_owner_can_delete_their_article(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post("/api/v1/articles", json={"original_text": "Mein Text."}).json()

        response = client.delete(f"/api/v1/articles/{created['id']}")

        assert response.status_code == 204
        assert client.get(f"/api/v1/articles/{created['id']}").status_code == 404

    def test_other_user_gets_404_not_403(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post(
            "/api/v1/articles", json={"original_text": "Alex's private text."}
        ).json()
        client.post("/api/v1/auth/logout")

        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")
        response = client.delete(f"/api/v1/articles/{created['id']}")

        assert response.status_code == 404


class TestOpenArticle:
    def test_sets_last_opened_at(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post("/api/v1/articles", json={"original_text": "Mein Text."}).json()
        assert created["last_opened_at"] is None

        response = client.post(f"/api/v1/articles/{created['id']}/open")

        assert response.status_code == 200
        assert response.json()["last_opened_at"] is not None

    def test_does_not_set_last_opened_at_on_get(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post("/api/v1/articles", json={"original_text": "Mein Text."}).json()

        client.get(f"/api/v1/articles/{created['id']}")

        assert client.get(f"/api/v1/articles/{created['id']}").json()["last_opened_at"] is None

    def test_other_user_gets_404_not_403(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post(
            "/api/v1/articles", json={"original_text": "Alex's private text."}
        ).json()
        client.post("/api/v1/auth/logout")

        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")
        response = client.post(f"/api/v1/articles/{created['id']}/open")

        assert response.status_code == 404

    def test_unknown_id_gets_404(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")

        response = client.post("/api/v1/articles/00000000-0000-0000-0000-000000000000/open")

        assert response.status_code == 404


class TestReadingProgressRemoved:
    def test_position_endpoint_no_longer_exists(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post("/api/v1/articles", json={"original_text": "Ein kurzer Text."}).json()

        response = client.patch(f"/api/v1/articles/{created['id']}/position", json={"offset": 8})

        # The router's own 404 (no such route), not the endpoint's "Article not found".
        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}

    def test_article_detail_has_no_position_or_progress(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post("/api/v1/articles", json={"original_text": "Ein kurzer Text."}).json()

        body = client.post(f"/api/v1/articles/{created['id']}/open").json()

        assert "reading_position" not in body
        assert "progress_percent" not in body
        assert body["last_opened_at"] is not None


@contextmanager
def _count_queries(engine: Engine) -> Iterator[list[str]]:
    statements: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany) -> None:  # noqa: ANN001
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", record)


EXPECTED_SONG_METADATA = {
    "title": "Nachtlicht",
    "primary_artist": "Die Erfundenen",
    "album": "Lieder aus Papier",
    "release_date": "2021-05-14",
    "release_date_display": "May 14, 2021",
    "cover_url": "https://images.genius.com/example-cover.jpg",
    "cover_thumbnail_url": "https://images.genius.com/example-cover-300x300.jpg",
    "genius_url": "https://genius.com/Die-erfundenen-nachtlicht-lyrics",
    "genius_linked": True,
}


class TestSongMetadataInResponses:
    def test_text_article_detail_has_kind_text_and_null_song(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        created = client.post("/api/v1/articles", json={"original_text": "Mein Text."}).json()

        assert created["kind"] == "text"
        assert created["song"] is None
        body = client.get(f"/api/v1/articles/{created['id']}").json()
        assert body["kind"] == "text"
        assert body["song"] is None

    def test_text_article_list_item_has_kind_text_and_null_song(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        client.post("/api/v1/articles", json={"original_text": "Mein Text."})

        item = client.get("/api/v1/articles").json()["items"][0]

        assert item["kind"] == "text"
        assert item["song"] is None

    def test_song_article_detail_includes_full_metadata(
        self, client: TestClient, db_session: Session
    ) -> None:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article = make_song(db_session, user)
        db_session.expire_all()

        body = client.get(f"/api/v1/articles/{article.id}").json()

        assert body["kind"] == "song"
        assert body["song"] == EXPECTED_SONG_METADATA
        assert body["original_text"] == article.original_text

    def test_song_article_list_item_includes_full_metadata(
        self, client: TestClient, db_session: Session
    ) -> None:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        make_song(db_session, user)
        client.post("/api/v1/articles", json={"title": "Plain", "original_text": "Text."})
        db_session.expire_all()

        items = client.get("/api/v1/articles").json()["items"]

        by_kind = {item["kind"]: item for item in items}
        assert by_kind["song"]["song"] == EXPECTED_SONG_METADATA
        assert by_kind["text"]["song"] is None

    def test_song_metadata_omits_internal_fields(
        self, client: TestClient, db_session: Session
    ) -> None:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article = make_song(db_session, user)

        song = client.get(f"/api/v1/articles/{article.id}").json()["song"]

        assert "genius_song_id" not in song
        assert "metadata_fetched_at" not in song

    def test_song_without_genius_metadata_returns_nulls(
        self, client: TestClient, db_session: Session
    ) -> None:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article = make_song(
            db_session,
            user,
            genius_song_id=None,
            album=None,
            release_date=None,
            release_date_display=None,
            cover_url=None,
            cover_thumbnail_url=None,
            genius_url=None,
        )

        song = client.get(f"/api/v1/articles/{article.id}").json()["song"]

        assert song == {
            "title": "Nachtlicht",
            "primary_artist": "Die Erfundenen",
            "album": None,
            "release_date": None,
            "release_date_display": None,
            "cover_url": None,
            "cover_thumbnail_url": None,
            "genius_url": None,
            "genius_linked": False,
        }

    def test_list_query_count_does_not_grow_with_number_of_songs(
        self, client: TestClient, db_session: Session, test_engine: Engine
    ) -> None:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        make_song(db_session, user, genius_song_id=1)
        # Expired, like a fresh request: a lazy-loaded Article.song would hit the database
        # once per row instead of finding the songs already in the identity map.
        db_session.expire_all()
        with _count_queries(test_engine) as with_one_song:
            assert len(client.get("/api/v1/articles").json()["items"]) == 1

        for genius_song_id in range(2, 7):
            make_song(db_session, user, genius_song_id=genius_song_id)
        db_session.expire_all()
        with _count_queries(test_engine) as with_six_songs:
            items = client.get("/api/v1/articles").json()["items"]

        assert len(items) == 6
        assert all(item["song"] is not None for item in items)
        assert len(with_six_songs) == len(with_one_song)
        song_selects = [s for s in with_six_songs if "FROM songs" in s or "JOIN songs" in s]
        assert len(song_selects) == 1


# --- Library: search, filters, sorts, saved-word counts, bulk delete -------------------------
# Song metadata and texts below are invented (ADR 0006).


def _library(db_session: Session, user: User) -> dict[str, Article]:
    base = datetime(2026, 1, 1, tzinfo=UTC)
    articles = {
        "nachtlicht": make_song(
            db_session, user, title="Nachtlicht", primary_artist="Die Erfundenen", genius_song_id=1
        ),
        "zebra": make_song(
            db_session,
            user,
            title="Zebrastreifen",
            primary_artist="Anna Ausgedacht",
            genius_song_id=2,
        ),
        "regen": make_song(
            db_session,
            user,
            title="Abendregen",
            primary_artist="Kapelle Ohnenamen",
            genius_song_id=3,
        ),
        "text": make_article(db_session, user, title="Mein Garten", original_text="Ein Text."),
    }
    # Distinct, known timestamps: added order nachtlicht < zebra < regen < text.
    for offset, article in enumerate(articles.values()):
        article.created_at = base + timedelta(days=offset)
    articles["nachtlicht"].last_opened_at = base + timedelta(days=30)
    db_session.flush()
    return articles


def _titles(client: TestClient, **params: str) -> list[str]:
    response = client.get("/api/v1/articles", params=params)
    assert response.status_code == 200
    return [item["title"] for item in response.json()["items"]]


def _save_words(db_session: Session, article: Article, lemmas: list[str]) -> None:
    for index, lemma in enumerate(lemmas):
        item = db_session.scalar(
            select(VocabularyItem).where(
                VocabularyItem.user_id == article.user_id, VocabularyItem.lemma == lemma
            )
        )
        if item is None:
            item = VocabularyItem(
                user_id=article.user_id, lemma=lemma, display_form=lemma, part_of_speech="NOUN"
            )
            db_session.add(item)
            db_session.flush()
        db_session.add(
            ArticleVocabulary(
                article_id=article.id,
                vocabulary_item_id=item.id,
                start_offset=index,
                end_offset=index + 1,
                context_sentence="-",
            )
        )
    db_session.flush()


ALL_ADDED_ORDER = ["Mein Garten", "Abendregen", "Zebrastreifen", "Nachtlicht"]


class TestLibraryListing:
    @pytest.mark.parametrize(
        ("q", "expected"),
        [
            ("nacht", ["Nachtlicht"]),  # song title, case-insensitive
            ("ERFUNDEN", ["Nachtlicht"]),  # primary artist
            ("garten", ["Mein Garten"]),  # text title
            ("ausgedacht", ["Zebrastreifen"]),
            ("%", []),  # LIKE wildcards are literal
            ("   ", ALL_ADDED_ORDER),  # blank means no search
        ],
    )
    def test_q_searches_title_song_title_and_artist(
        self, client: TestClient, db_session: Session, q: str, expected: list[str]
    ) -> None:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        _library(db_session, user)

        assert _titles(client, q=q, sort="added") == expected

    def test_kind_filter_and_counts(self, client: TestClient, db_session: Session) -> None:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        _library(db_session, user)

        songs = client.get("/api/v1/articles", params={"kind": "song"}).json()
        texts = client.get("/api/v1/articles", params={"kind": "text"}).json()
        everything = client.get("/api/v1/articles", params={"kind": "all"}).json()

        assert {item["kind"] for item in songs["items"]} == {"song"}
        assert (songs["total"], texts["total"], everything["total"]) == (3, 1, 4)
        assert [item["title"] for item in texts["items"]] == ["Mein Garten"]
        # counts always describe the whole library, whatever the filter.
        assert songs["counts"] == texts["counts"] == {"song": 3, "text": 1}
        searched = client.get("/api/v1/articles", params={"q": "zebra", "kind": "song"}).json()
        assert searched["total"] == 1

    def test_rejects_an_unknown_kind_or_sort(self, client: TestClient, db_session: Session) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")

        assert client.get("/api/v1/articles", params={"kind": "video"}).status_code == 422
        assert client.get("/api/v1/articles", params={"sort": "plays"}).status_code == 422

    @pytest.mark.parametrize(
        ("sort", "expected"),
        [
            ("recent", ["Nachtlicht", "Mein Garten", "Abendregen", "Zebrastreifen"]),
            ("added", ALL_ADDED_ORDER),
            ("created", ALL_ADDED_ORDER),
            ("title", ["Abendregen", "Mein Garten", "Nachtlicht", "Zebrastreifen"]),
            # By artist; the text has none and comes last.
            ("artist", ["Zebrastreifen", "Nachtlicht", "Abendregen", "Mein Garten"]),
        ],
    )
    def test_sorts(
        self, client: TestClient, db_session: Session, sort: str, expected: list[str]
    ) -> None:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        _library(db_session, user)

        assert _titles(client, sort=sort) == expected

    def test_saved_words_count_counts_distinct_words_in_one_query(
        self, client: TestClient, db_session: Session, test_engine: Engine
    ) -> None:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        articles = _library(db_session, user)
        # "Licht" twice in the same song still counts as one word.
        _save_words(db_session, articles["nachtlicht"], ["Licht", "Nacht", "Licht"])
        _save_words(db_session, articles["text"], ["Garten"])
        db_session.expire_all()

        with _count_queries(test_engine) as statements:
            items = client.get("/api/v1/articles", params={"sort": "added"}).json()["items"]

        counts = {item["title"]: item["saved_words_count"] for item in items}
        assert counts == {"Nachtlicht": 2, "Zebrastreifen": 0, "Abendregen": 0, "Mein Garten": 1}
        # One correlated subquery inside the list query, not one query per article.
        assert len([s for s in statements if "article_vocabulary" in s]) == 1

    def test_single_article_responses_do_not_compute_the_count(
        self, client: TestClient, db_session: Session
    ) -> None:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article = make_article(db_session, user)

        assert client.get(f"/api/v1/articles/{article.id}").json()["saved_words_count"] is None


class TestBulkDelete:
    def test_deletes_own_articles_only_and_keeps_vocabulary(
        self, client: TestClient, db_session: Session
    ) -> None:
        other = make_user(db_session, email="bailey@example.com", username="bailey_jones")
        foreign = make_article(db_session, other, title="Fremder Text")
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        articles = _library(db_session, user)
        _save_words(db_session, articles["nachtlicht"], ["Licht"])
        doomed = [articles["nachtlicht"].id, articles["text"].id]

        response = client.post(
            "/api/v1/articles/bulk-delete",
            json={"ids": [str(i) for i in [*doomed, foreign.id, uuid.uuid4()]]},
        )

        assert response.status_code == 200
        # Only the caller's own two count; foreign and unknown ids are silently ignored.
        assert response.json() == {"deleted": 2}
        db_session.expire_all()
        remaining = set(db_session.scalars(select(Article.title)).all())
        assert remaining == {"Zebrastreifen", "Abendregen", "Fremder Text"}
        assert db_session.scalar(select(func.count()).select_from(Song)) == 2
        assert db_session.scalar(select(func.count()).select_from(ArticleVocabulary)) == 0
        # The saved word itself survives its article.
        assert db_session.scalar(select(VocabularyItem.lemma)) == "Licht"

    def test_only_foreign_ids_deletes_nothing(
        self, client: TestClient, db_session: Session
    ) -> None:
        other = make_user(db_session, email="bailey@example.com", username="bailey_jones")
        foreign = make_article(db_session, other)
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")

        response = client.post("/api/v1/articles/bulk-delete", json={"ids": [str(foreign.id)]})

        assert response.json() == {"deleted": 0}
        db_session.expire_all()
        assert db_session.get(Article, foreign.id) is not None

    @pytest.mark.parametrize("body", [{"ids": []}, {"ids": ["not-a-uuid"]}, {}])
    def test_rejects_invalid_payloads(
        self, client: TestClient, db_session: Session, body: dict
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")

        assert client.post("/api/v1/articles/bulk-delete", json=body).status_code == 422

    def test_requires_login(self, client: TestClient) -> None:
        response = client.post("/api/v1/articles/bulk-delete", json={"ids": [str(uuid.uuid4())]})

        assert response.status_code == 401

    def test_requires_a_verified_email(self, client: TestClient, db_session: Session) -> None:
        make_user(
            db_session,
            email="new@example.com",
            username="new_user",
            password="correct horse battery staple",
        )
        client.post(
            "/api/v1/auth/login",
            json={"identifier": "new_user", "password": "correct horse battery staple"},
        )

        response = client.post("/api/v1/articles/bulk-delete", json={"ids": [str(uuid.uuid4())]})

        assert response.status_code == 403


# Invented lyric-style lines only (CLAUDE.md).
EDIT_LYRICS = "[Strophe 1]\nIch lauf durch die Nacht\nDie Stadt ist noch wach\nUnd ich denk an dich"


def _token_span(client: TestClient, article_id: str, word: str, nth: int = 0) -> tuple[int, int]:
    tokens = client.get(f"/api/v1/articles/{article_id}/analysis").json()["tokens"]
    matches = [token for token in tokens if token["text"] == word]
    return matches[nth]["start"], matches[nth]["end"]


def _save_word(client: TestClient, article_id: str, word: str, nth: int = 0) -> dict:
    start, end = _token_span(client, article_id, word, nth)
    response = client.post(
        "/api/v1/vocabulary", json={"article_id": article_id, "start": start, "end": end}
    )
    assert response.status_code == 201, response.text
    return response.json()


def _occurrences(db_session: Session, article_id: str) -> dict[str, ArticleVocabulary]:
    """The article's occurrences, keyed by the text they currently cover."""
    db_session.expire_all()
    article = db_session.get(Article, uuid.UUID(article_id))
    rows = db_session.scalars(
        select(ArticleVocabulary).where(ArticleVocabulary.article_id == article.id)
    ).all()
    return {article.original_text[row.start_offset : row.end_offset]: row for row in rows}


class TestEditArticleText:
    def _song(self, client: TestClient, db_session: Session, **kwargs) -> tuple[User, str]:
        user = _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article = make_song(db_session, user, lyrics=EDIT_LYRICS, **kwargs)
        return user, str(article.id)

    def _edit(self, client: TestClient, article_id: str, text: str, **extra):
        current = client.get(f"/api/v1/articles/{article_id}").json()
        body = {"text": text, "expected_updated_at": current["updated_at"], **extra}
        return client.patch(f"/api/v1/articles/{article_id}/text", json=body)

    def test_updated_at_round_trips_with_microseconds(
        self, client: TestClient, db_session: Session
    ) -> None:
        _user, article_id = self._song(client, db_session)
        article = db_session.get(Article, uuid.UUID(article_id))
        article.updated_at = datetime(2026, 3, 4, 5, 6, 7, 123456, tzinfo=UTC)
        db_session.flush()

        # Sent back exactly as the GET returned it.
        updated_at = client.get(f"/api/v1/articles/{article_id}").json()["updated_at"]
        assert "07.123456" in updated_at
        response = client.patch(
            f"/api/v1/articles/{article_id}/text",
            json={"text": EDIT_LYRICS + "\nNeue Zeile", "expected_updated_at": updated_at},
        )

        assert response.status_code == 200, response.text
        assert response.json()["updated_at"] != updated_at

    def test_stale_updated_at_gets_409(self, client: TestClient, db_session: Session) -> None:
        _user, article_id = self._song(client, db_session)
        stale = client.get(f"/api/v1/articles/{article_id}").json()["updated_at"]
        assert self._edit(client, article_id, EDIT_LYRICS + "\nErste Zeile").status_code == 200

        for method, path in (
            (client.patch, f"/api/v1/articles/{article_id}/text"),
            (client.post, f"/api/v1/articles/{article_id}/text/preview"),
        ):
            response = method(path, json={"text": "Zweite Fassung", "expected_updated_at": stale})
            assert response.status_code == 409
            assert response.json()["detail"]["code"] == "article_text_conflict"
        current = client.get(f"/api/v1/articles/{article_id}").json()["original_text"]
        assert current.endswith("Erste Zeile")

    def test_rejects_naive_expected_updated_at(
        self, client: TestClient, db_session: Session
    ) -> None:
        _user, article_id = self._song(client, db_session)

        response = client.patch(
            f"/api/v1/articles/{article_id}/text",
            json={"text": "Neu", "expected_updated_at": "2026-01-01T00:00:00"},
        )

        assert response.status_code == 422

    def test_opening_does_not_change_updated_at(
        self, client: TestClient, db_session: Session
    ) -> None:
        _user, article_id = self._song(client, db_session)
        before = client.get(f"/api/v1/articles/{article_id}").json()["updated_at"]

        opened = client.post(f"/api/v1/articles/{article_id}/open").json()

        assert opened["updated_at"] == before
        assert opened["last_opened_at"] is not None

    def test_other_user_gets_404(self, client: TestClient, db_session: Session) -> None:
        _user, article_id = self._song(client, db_session)
        updated_at = client.get(f"/api/v1/articles/{article_id}").json()["updated_at"]
        client.post("/api/v1/auth/logout")
        _login_as(client, db_session, username="bailey_jones", email="bailey@example.com")

        body = {"text": "Gekapert", "expected_updated_at": updated_at}
        assert client.patch(f"/api/v1/articles/{article_id}/text", json=body).status_code == 404
        preview = client.post(f"/api/v1/articles/{article_id}/text/preview", json=body)
        assert preview.status_code == 404

    def test_reanchors_occurrences_and_preview_matches(
        self, client: TestClient, db_session: Session, fake_translation_provider
    ) -> None:
        _user, article_id = self._song(client, db_session)
        nacht = _save_word(client, article_id, "Nacht")
        stadt = _save_word(client, article_id, "Stadt")
        dich = _save_word(client, article_id, "dich")
        before = {
            word: row.context_translation
            for word, row in _occurrences(db_session, article_id).items()
        }
        assert before["Stadt"] is not None
        calls_before = len(fake_translation_provider.calls)

        # A line inserted above (everything shifts), a word added in Stadt's line, and
        # dich's line deleted.
        new_text = (
            "[Strophe 1]\nEin neuer Anfang\nIch lauf durch die Nacht\nDie Stadt ist noch so wach"
        )
        updated_at = client.get(f"/api/v1/articles/{article_id}").json()["updated_at"]
        body = {"text": new_text, "expected_updated_at": updated_at}
        preview = client.post(f"/api/v1/articles/{article_id}/text/preview", json=body)
        assert preview.status_code == 200
        assert preview.json() == {
            "kept": 0,
            "moved": 2,
            "lost": [{"word": "dich", "line": "Und ich denk an dich"}],
            "context_changed": 1,
        }
        # The dry run wrote nothing.
        assert set(_occurrences(db_session, article_id)) == {"Nacht", "Stadt", "dich"}

        response = client.patch(f"/api/v1/articles/{article_id}/text", json=body)

        assert response.status_code == 200
        assert response.json()["original_text"] == new_text
        after = _occurrences(db_session, article_id)
        assert set(after) == {"Nacht", "Stadt"}
        assert after["Nacht"].start_offset == new_text.index("Nacht")
        assert after["Nacht"].context_line == "Ich lauf durch die Nacht"
        assert after["Nacht"].context_translation == before["Nacht"]
        assert after["Stadt"].start_offset == new_text.index("Stadt")
        assert after["Stadt"].context_line == "Die Stadt ist noch so wach"
        assert after["Stadt"].context_translation is None
        # The lost word's item stays, even though that was its last occurrence.
        assert client.get(f"/api/v1/vocabulary/{dich['item']['id']}").status_code == 200
        detail = client.get(f"/api/v1/vocabulary/{stadt['item']['id']}").json()
        assert detail["occurrences"][0]["needs_translation"] is True
        assert client.get(f"/api/v1/vocabulary/{nacht['item']['id']}").status_code == 200
        # Neither the preview nor the save called DeepL.
        assert len(fake_translation_provider.calls) == calls_before
        # Highlights follow: the occurrence summaries carry the new offsets.
        summaries = client.get(f"/api/v1/articles/{article_id}/vocabulary-occurrences").json()
        assert sorted(s["start_offset"] for s in summaries) == [
            new_text.index("Nacht"),
            new_text.index("Stadt"),
        ]

    def test_analysis_is_recomputed_for_the_new_text(
        self, client: TestClient, db_session: Session
    ) -> None:
        _user, article_id = self._song(client, db_session)
        client.get(f"/api/v1/articles/{article_id}/analysis")

        assert self._edit(client, article_id, EDIT_LYRICS + "\nMorgenrot").status_code == 200

        tokens = client.get(f"/api/v1/articles/{article_id}/analysis").json()["tokens"]
        assert "Morgenrot" in [token["text"] for token in tokens]
        count = db_session.scalar(
            text("SELECT count(*) FROM article_analyses WHERE article_id = :id"),
            {"id": article_id},
        )
        assert count == 1

    def test_applies_lyrics_cleanup_and_rejects_only_leftovers(
        self, client: TestClient, db_session: Session
    ) -> None:
        _user, article_id = self._song(client, db_session)

        response = self._edit(
            client, article_id, "12 Contributors\nNachtlicht Lyrics\n" + EDIT_LYRICS + "3Embed"
        )

        assert response.status_code == 200
        assert response.json()["original_text"] == EDIT_LYRICS
        empty = self._edit(client, article_id, "12 Contributors\nEmbed")
        assert empty.status_code == 422
        assert empty.json()["detail"]["code"] == "lyrics_empty"

    def test_normalizes_to_nfc(self, client: TestClient, db_session: Session) -> None:
        _user, article_id = self._song(client, db_session)

        response = self._edit(client, article_id, unicodedata.normalize("NFD", "Über Brücken"))

        assert response.json()["original_text"] == "Über Brücken"

    def test_decks_song_metadata_and_last_opened_untouched(
        self, client: TestClient, db_session: Session
    ) -> None:
        _user, article_id = self._song(client, db_session)
        _save_word(client, article_id, "Nacht")
        client.post(f"/api/v1/articles/{article_id}/open")
        deck = client.post(f"/api/v1/decks/from-article/{article_id}").json()["deck"]
        before = client.get(f"/api/v1/articles/{article_id}").json()

        response = self._edit(client, article_id, "Neuer Anfang\n" + EDIT_LYRICS)

        after = response.json()
        assert after["song"] == before["song"]
        assert after["title"] == before["title"]
        assert after["last_opened_at"] == before["last_opened_at"]
        assert after["song_deck_id"] == deck["id"]
        assert client.get(f"/api/v1/decks/{deck['id']}").json()["total_count"] == 1

    def test_genius_metadata_is_read_only(self, client: TestClient, db_session: Session) -> None:
        _user, article_id = self._song(client, db_session)

        response = self._edit(client, article_id, EDIT_LYRICS, title="Anderer Titel")

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "metadata_read_only"

    def test_manual_song_can_change_title_and_artist(
        self, client: TestClient, db_session: Session
    ) -> None:
        _user, article_id = self._song(
            client, db_session, genius_song_id=None, genius_url=None, cover_url=None
        )

        response = self._edit(
            client, article_id, EDIT_LYRICS, title=" Morgenlicht ", artist="Die Ausgedachten"
        )

        assert response.status_code == 200
        body = response.json()
        assert body["title"] == "Morgenlicht"
        assert body["song"]["title"] == "Morgenlicht"
        assert body["song"]["primary_artist"] == "Die Ausgedachten"

    def test_text_article_reanchors_by_sentence(
        self, client: TestClient, db_session: Session
    ) -> None:
        _login_as(client, db_session, username="alex_morgan", email="alex@example.com")
        article_id = client.post(
            "/api/v1/articles", json={"original_text": "Der Hund schläft. Die Katze spielt."}
        ).json()["id"]
        _save_word(client, article_id, "Katze")
        translation = _occurrences(db_session, article_id)["Katze"].context_translation

        response = self._edit(client, article_id, "Der alte Hund schläft. Die Katze spielt.")

        assert response.status_code == 200
        katze = _occurrences(db_session, article_id)["Katze"]
        assert katze.context_line == "Die Katze spielt."
        assert katze.context_translation == translation
