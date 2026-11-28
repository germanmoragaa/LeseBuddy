"""Apostrophe contractions in lyrics: the pure normalizer, the offset map back to the original
text, POS/lemma quality, and the dictionary/analysis/vocabulary integration.

Every line here is an INVENTED lyric-style line - never real song lyrics (CLAUDE.md, ADR 0006).
"""

from pathlib import Path

import pytest
from factories import make_article, make_song, make_user
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ArticleAnalysis, User, VocabularyItem
from app.scripts.import_dictionary import import_dictionary
from app.services import dictionary_service
from app.services.analysis_service import CURRENT_ANALYSIS_VERSION, get_or_create_analysis
from app.services.nlp.analyze import analyze_text
from app.services.nlp.contractions import (
    OVERRIDES,
    candidate_words,
    normalize,
    plan_replacements,
)
from app.services.nlp.pipeline import get_nlp
from app.services.translation.fake_provider import FakeTranslationProvider

FIXTURE_PATH = str(Path(__file__).parent / "fixtures" / "dictionary" / "contractions.jsonl")
VALID_PASSWORD = "correct horse battery staple"

# Stands in for the dictionary in the pure tests: lower-cased words that "exist".
KNOWN = {
    "rauskommen",
    "spielen",
    "habe",
    "zähle",
    "rufe",
    "ruf",
    "augen",
    "auge",
    "keinem",
    "geh",
}


def _normalized(text: str, known: set[str] = KNOWN) -> str:
    return normalize(text, known).text


def _known(words: set[str]) -> set[str]:
    return words & KNOWN


class TestOverrides:
    @pytest.mark.parametrize(("contracted", "expanded"), sorted(OVERRIDES.items()))
    def test_every_override(self, contracted: str, expanded: str) -> None:
        # Overrides need no dictionary confirmation at all.
        assert _normalized(f"und {contracted} da", known=set()) == f"und {expanded} da"

    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            ("Nich' heute", "Nicht heute"),
            ("'Ne Nacht", "Eine Nacht"),
            ("mit dei’m Blick", "mit deinem Blick"),  # curly apostrophe
            ("MANCHMA' laut", "Manchmal laut"),
        ],
    )
    def test_case_and_curly_apostrophes(self, text: str, expected: str) -> None:
        assert _normalized(text, known=set()) == expected

    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            ("geht's los", "geht es los"),
            ("Gibt’s noch Licht", "Gibt es noch Licht"),
            ("wie 's kommt", "wie es kommt"),
        ],
    )
    def test_apostrophe_s_becomes_a_separate_es(self, text: str, expected: str) -> None:
        assert _normalized(text, known=set()) == expected


class TestRules:
    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            ("wir rauskomm'n", "wir rauskommen"),  # X'n -> Xen
            ("wir spiel'n", "wir spielen"),  # X'n -> Xen
            ("ich hab' Zeit", "ich habe Zeit"),  # X' -> Xe
            ("ich zähl' die Tage", "ich zähle die Tage"),  # X' -> Xe
            ("geh' weg", "geh weg"),  # X' -> X when Xe is unknown
            ("mit kein'm Wort", "mit keinem Wort"),  # X'm -> Xem
            ("Die Aug'n sind müde", "Die Augen sind müde"),  # case kept for nouns
            ("Mein Aug' brennt", "Mein Auge brennt"),
        ],
    )
    def test_first_validated_candidate_wins(self, text: str, expected: str) -> None:
        assert _normalized(text) == expected

    def test_xm_falls_back_to_xnem(self) -> None:
        assert _normalized("mit ei'm Lied", known={"einem"}) == "mit einem Lied"

    def test_xne_rule(self) -> None:
        assert _normalized("die klein'ne", known={"kleinene"}) == "die kleinene"

    @pytest.mark.parametrize(
        "text",
        [
            "wir tanz'n",  # neither "tanzen" nor "tanzn" is known here
            "ein Rock'n'Roll Abend",  # several apostrophes
            "die 90'er",  # no rule for "'er"
            "Ku'damm bei Nacht",  # apostrophe inside, no suffix rule
            "sie sagte 'Hallo' leise",  # quoted word
            "'Morgen' kommt",
        ],
    )
    def test_unvalidated_or_unknown_shapes_stay_unchanged(self, text: str) -> None:
        assert _normalized(text) == text

    def test_text_without_apostrophes_is_untouched_and_needs_no_lookup(self) -> None:
        text = "Ich laufe durch die Nacht"

        assert candidate_words(text) == set()
        assert plan_replacements(text, KNOWN) == []
        assert _normalized(text) == text

    def test_candidates_are_collected_for_one_batched_lookup(self) -> None:
        assert candidate_words("Wir spiel'n, ich zähl' und geh' - mei'm Herz") == {
            "spielen",
            "spieln",
            "zähle",
            "zähl",
            "gehe",
            "geh",
        }

    def test_is_deterministic(self) -> None:
        text = "Wir rauskomm'n, geht's los, hab' ich 'ne Idee"

        assert normalize(text, KNOWN) == normalize(text, KNOWN)


class TestOffsetMap:
    def test_maps_every_normalized_character_back(self) -> None:
        text = "Ich hab' 'ne Idee"
        result = normalize(text, KNOWN)

        assert result.text == "Ich habe eine Idee"
        start = result.text.index("habe")
        assert result.to_original(start, start + 4) == (4, 8)
        start = result.text.index("eine")
        assert text.__getitem__(slice(*result.to_original(start, start + 4))) == "'ne"
        start = result.text.index("Idee")
        assert result.to_original(start, start + 4) == (13, 17)


INVARIANT_LINES = [
    pytest.param("Wenn wir rauskomm'n, geht's los, ich zähl' bis drei", id="several"),
    pytest.param("Mit mei’m Herz hab’ ich ’ne Idee", id="curly_apostrophes"),
    pytest.param("Über Brücken spiel'n wir, manchma' nich' müde", id="umlauts"),
    pytest.param("Ich hab' dich 🙂 und geht's dir gut?", id="emoji"),
    pytest.param("Zeile eins, geh' weiter\n[Hook]\nZeile zwei, 's wird hell", id="multiline"),
]


class TestAnalysisOffsets:
    @pytest.mark.parametrize("text", INVARIANT_LINES)
    def test_every_token_slice_matches_its_original_text(self, text: str) -> None:
        result = analyze_text(text, _known)

        for token in result.tokens:
            assert text[token.start : token.end] == token.text
        assert "".join(t.text + t.whitespace_after for t in result.tokens) == text
        for sentence in result.sentences:
            assert 0 <= sentence.start < sentence.end <= len(text)

    def test_gehts_produces_two_tokens_on_the_original_spans(self) -> None:
        text = "Und dann geht's los"
        result = analyze_text(text, _known)

        geht, es = (t for t in result.tokens if t.text in {"geht", "'s"})
        assert (geht.start, geht.end, geht.normalized) == (9, 13, None)
        assert (es.start, es.end, es.text, es.normalized) == (13, 15, "'s", "es")
        assert geht.whitespace_after == ""
        assert es.lemma == "es"

    def test_tokens_without_contractions_have_no_normalized_form(self) -> None:
        result = analyze_text("Ich hab' Zeit", _known)

        assert [(t.text, t.normalized) for t in result.tokens] == [
            ("Ich", None),
            ("hab'", "habe"),
            ("Zeit", None),
        ]

    @pytest.mark.parametrize(
        "text",
        [
            "Der große Käfer läuft über die Straße.",
            "Ich rufe dich morgen an.\nZweite Zeile  mit Leerraum.",
            "Ich liebe 🐶 Hunde.",
        ],
    )
    def test_text_without_apostrophes_matches_plain_spacy(self, text: str) -> None:
        calls: list[set[str]] = []
        result = analyze_text(text, lambda words: calls.append(words) or set())

        doc = get_nlp()(text)
        assert calls == []  # no dictionary query at all
        assert [
            (t.text, t.start, t.end, t.whitespace_after, t.lemma, t.pos, t.morph, t.normalized)
            for t in result.tokens
        ] == [
            (t.text, t.idx, t.idx + len(t.text), t.whitespace_, t.lemma_, t.pos_,
             t.morph.to_dict(), None)
            for t in doc
        ]  # fmt: skip
        assert [(s.start, s.end) for s in result.sentences] == [
            (s.start_char, s.end_char) for s in doc.sents
        ]


class TestPosAndLemma:
    def test_rauskommn_is_a_verb_with_the_standard_lemma(self) -> None:
        result = analyze_text("Wenn wir heute rauskomm'n, wird es hell", _known)

        (token,) = (t for t in result.tokens if t.text == "rauskomm'n")
        assert (token.pos, token.lemma, token.normalized) == ("VERB", "rauskommen", "rauskommen")

    def test_meim_is_a_possessive(self) -> None:
        result = analyze_text("Mit mei'm Herz lauf ich los", _known)

        (token,) = (t for t in result.tokens if t.text == "mei'm")
        assert token.pos in {"DET", "PRON"}
        assert token.lemma == "mein"
        assert token.normalized == "meinem"

    @pytest.mark.parametrize(
        "text",
        ["Ruf' mich an, wenn die Nacht beginnt", "Und dann ruf' mich morgen an"],
    )
    def test_separable_verb_with_a_contracted_verb(self, text: str) -> None:
        result = analyze_text(text, _known)

        (verb,) = result.separable_verbs
        assert verb.lemma == "anrufen"
        assert result.tokens[verb.verb_token_index].text.lower() == "ruf'"
        assert result.tokens[verb.particle_token_index].text == "an"


@pytest.fixture
def dictionary(db_session: Session) -> None:
    import_dictionary(FIXTURE_PATH, "test-version", db=db_session)


def _login_as(client: TestClient, db_session: Session) -> User:
    user = make_user(
        db_session,
        email="alex@example.com",
        username="alex_morgan",
        password=VALID_PASSWORD,
        email_verified=True,
    )
    response = client.post(
        "/api/v1/auth/login", json={"identifier": "alex_morgan", "password": VALID_PASSWORD}
    )
    assert response.status_code == 200
    return user


def _span(text: str, word: str) -> tuple[int, int]:
    start = text.index(word)
    return start, start + len(word)


SONG_LINES = (
    "[Strophe 1]\nWenn wir heute rauskomm'n, wird es hell\nRuf' mich an, wenn die Nacht beginnt"
)


class TestDictionaryIntegration:
    def test_known_words_is_one_case_insensitive_query(
        self, db_session: Session, dictionary: None
    ) -> None:
        found = dictionary_service.known_words(
            db_session, {"rauskommen", "rauskommn", "zähle", "zähl", "augen", "tanzen"}
        )

        assert found == {"rauskommen", "zähle", "augen"}
        assert dictionary_service.known_words(db_session, set()) == set()

    def test_dictionary_endpoint_finds_the_expanded_lemma(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        user = _login_as(client, db_session)
        article = make_song(db_session, user, lyrics=SONG_LINES)
        start, end = _span(SONG_LINES, "rauskomm'n")

        response = client.get(
            f"/api/v1/articles/{article.id}/dictionary", params={"start": start, "end": end}
        )

        assert response.status_code == 200
        assert response.json()["entry"]["glosses"] == ["umgangssprachlich: herauskommen"]

    def test_dictionary_endpoint_resolves_a_contracted_separable_verb(
        self, client: TestClient, db_session: Session, dictionary: None
    ) -> None:
        user = _login_as(client, db_session)
        article = make_song(db_session, user, lyrics=SONG_LINES)
        start, end = _span(SONG_LINES, "Ruf'")

        response = client.get(
            f"/api/v1/articles/{article.id}/dictionary", params={"start": start, "end": end}
        )

        assert response.status_code == 200
        assert response.json()["entry"]["glosses"] == ["telefonisch kontaktieren"]

    def test_vocabulary_save_uses_the_standard_lemma_and_the_original_line(
        self,
        client: TestClient,
        db_session: Session,
        dictionary: None,
        fake_translation_provider: FakeTranslationProvider,
    ) -> None:
        user = _login_as(client, db_session)
        article = make_song(db_session, user, lyrics=SONG_LINES)
        start, end = _span(SONG_LINES, "rauskomm'n")

        response = client.post(
            "/api/v1/vocabulary",
            json={"article_id": str(article.id), "start": start, "end": end},
        )

        assert response.status_code == 201
        item = db_session.scalar(select(VocabularyItem).where(VocabularyItem.user_id == user.id))
        assert item.lemma == "rauskommen"
        line = "Wenn wir heute rauskomm'n, wird es hell"
        occurrence = client.get(f"/api/v1/vocabulary/{item.id}").json()["occurrences"][0]
        assert occurrence["context_line"] == line
        assert (occurrence["start_offset"], occurrence["end_offset"]) == (start, end)
        # DeepL gets the original, colloquial line - never the normalized copy.
        assert any(call[0] == line for call in fake_translation_provider.calls)
        assert all("rauskommen" not in call[0] for call in fake_translation_provider.calls)


class TestAnalysisVersion:
    def test_old_version_rows_are_recomputed_lazily(
        self, db_session: Session, dictionary: None
    ) -> None:
        user = make_user(db_session, email="alex@example.com")
        article = make_article(db_session, user, original_text="Ich hab' Zeit.")
        db_session.add(
            ArticleAnalysis(
                article_id=article.id,
                analysis_version=CURRENT_ANALYSIS_VERSION - 1,
                results={"tokens": [], "sentences": [], "separable_verbs": []},
            )
        )
        db_session.flush()

        result = get_or_create_analysis(db_session, article)

        assert CURRENT_ANALYSIS_VERSION == 2
        assert result.analysis_version == CURRENT_ANALYSIS_VERSION
        assert [t.normalized for t in result.tokens if t.text == "hab'"] == ["habe"]
        versions = db_session.scalars(
            select(ArticleAnalysis.analysis_version).where(ArticleAnalysis.article_id == article.id)
        ).all()
        assert sorted(versions) == [1, 2]
