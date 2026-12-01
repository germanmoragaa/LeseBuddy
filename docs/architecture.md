# Architecture

LeseBuddy has three components:

- **Frontend** — React + TypeScript (Vite), responsible for the reading workspace, vocabulary library, and flashcard review UI.
- **Backend** — Python + FastAPI, a typed REST API that owns business logic: text analysis, AI explanations, the spaced-repetition scheduler, and data ownership checks.
- **Database** — PostgreSQL, the durable store for articles, vocabulary, flashcards, and review logs, accessed through SQLAlchemy with Alembic migrations.

## Communication

The frontend talks to the backend exclusively over REST under a versioned prefix, `/api/v1`. Versioning the prefix lets the API evolve without breaking existing clients. The backend is the only component that talks to PostgreSQL and to the LLM provider.

## Authentication

Sessions are server-side, not JWTs: on register/login the backend creates a row in `sessions`
(user_id, a sha256 hash of a random token, `expires_at`, `last_used_at`) and sends the raw token
to the browser as an `HttpOnly`, `SameSite=Lax` cookie. The frontend never reads or stores the
token itself — it only ever asks `GET /api/v1/me` who's logged in. Every authenticated route
depends on `get_current_user` (`app/api/deps.py`), which reads that cookie, loads and validates
the session, bumps `last_used_at`, and raises 401 otherwise; health endpoints stay dependency-free
and public. Full reasoning (hashing, password policy, cookies, CSRF, brute-force, trade-offs) is
in [docs/decisions/0001-authentication.md](decisions/0001-authentication.md).

On registration, the user is logged in immediately but must verify their email before using the
app: a 6-digit code (hashed, 15-minute expiry, 5-attempt cap) is emailed via `BackgroundTasks`,
and `POST /api/v1/auth/verify-email` checks it against `email_verification_codes`, setting
`users.email_verified_at`. `get_current_user` (any logged-in user — needed by auth, `/me`,
logout, and the verification endpoints themselves) stays separate from
`get_current_verified_user`, which additionally requires verification and 403s with
`{"code": "email_not_verified"}` otherwise; every real app endpoint depends on the latter. Full
reasoning (code vs. link, hashing, rate limiting, account-expiry rule, send-after-commit) is in
[docs/decisions/0002-email-verification.md](decisions/0002-email-verification.md).

On the frontend, `/`, `/login`, and `/signup` are public; `/verify-email` is wrapped in a
`RequireUnverifiedRoute` (logged-out → `/login`, already-verified → `/app`); everything under
`/app/*` is wrapped in a `ProtectedRoute` that redirects to `/login` (carrying the original path)
when `GET /api/v1/me` fails, or to `/verify-email` when logged in but unverified; a
`PublicOnlyRoute` sends already-logged-in users from the public pages to `/app` (or
`/verify-email` if unverified).

## Articles and the reading workspace

`POST /api/v1/articles` creates an article (title/source_url optional, `original_text`
required, max 50,000 characters, NFC-normalized once at creation in
`app/services/article_service.py`); `GET /api/v1/articles` lists the current user's articles
(summary only, no `original_text`, to keep the payload small); `GET /api/v1/articles/{id}`
returns one in full. All three depend on `get_current_verified_user`; a request for another
user's article returns 404, never a 403 that would leak its existence.

The library (`/app/reader`) lists through the same endpoint:
- **Filters:** `q` (case-insensitive search in the title, song title and primary artist) and
  `kind` (`song`/`text`/`all`).
- **Sorts:** `sort` is `recent`, `added` (alias `created`, the API default), `title` or `artist`.
- **Extra fields:** each item carries `saved_words_count` (distinct words saved from it, from a
  correlated subquery in the same SELECT). The response adds unfiltered per-kind `counts`.
- **Bulk delete:** `POST /api/v1/articles/bulk-delete {ids}` deletes the caller's own articles
  in one transaction and returns `{deleted}`. Unknown or other users' ids are ignored, never
  reported, so a response can't reveal whether an id exists. Saved vocabulary items survive,
  as with a single delete.

**Editing the text after saving:** `PATCH /api/v1/articles/{id}/text {text,
expected_updated_at}` replaces an article's text (a song's lyrics). A dry run,
`POST /api/v1/articles/{id}/text/preview`, takes the same body and returns `{kept, moved, lost:
[{word, line}], context_changed}` without writing anything. The pieces:
- **Same input rules as create.** Lyrics-page cleanup (songs only), NFC normalization through
  `article_service.normalize_article_text` (still the only normalization call site), and the
  50,000-character limit.
- **Concurrency.** `updated_at` is the token: the client sends back exactly the string it got,
  and a mismatch is a 409 `article_text_conflict`. The row is locked (`FOR UPDATE`) for the
  check. `POST /open` doesn't bump `updated_at`, so reading in another tab never looks like an
  edit.
- **Re-anchoring.** `app/services/text_reanchor.py` (pure) maps each saved occurrence through
  a line diff, then a character diff inside changed lines, falling back to the same surface form
  on the paired line. Survivors are re-validated with `resolve_selection` against the new text's
  analysis. A changed line/sentence updates `context_line` and clears `context_translation`
  (the existing retry endpoint fills it; editing never calls DeepL). Occurrences that can't be
  found are deleted; their vocabulary items always stay.
- **Analysis.** The stored analysis rows are replaced with the new text's analysis in the same
  transaction. Decks, flashcards, song metadata and `last_opened_at` are untouched.
- **Metadata.** Songs saved without Genius (`song.genius_linked == false`) may also change
  `title`/`artist` in the same request; Genius metadata is read-only (422
  `metadata_read_only`).

`GET /api/v1/articles/{id}/analysis` returns that article's German NLP analysis — tokens
(offsets, lemma, part of speech, detected morphology), sentence boundaries, and detected
separable verbs — computing and storing it on first request and reusing the stored row after
that. Offsets are Unicode code points into `original_text`; the frontend converts to UTF-16
once per article before slicing. Full reasoning (model choice, the offset contract, separable-
verb detection and its limits, why analyses are versioned and stored, why morphology is
labeled "detected") is in
[docs/decisions/0003-nlp-pipeline.md](decisions/0003-nlp-pipeline.md).

On the frontend, `/app/reader/:articleId` (`src/features/reader/Reader.tsx`) fetches the
article and its analysis as two sequential TanStack Query calls, renders the text by slicing
`original_text` at each token's offsets (through `src/lib/textOffsets.ts`'s `CodePointIndex`,
never a raw `.slice()`), and drives word selection and keyboard navigation through
`useTokenSelection.ts` (a roving-tabindex cursor shared with multi-word selection, so there's
one notion of "the next/previous word," not two). `backend/scripts/seed_articles.py` (run via
`uv run python -m scripts.seed_articles <email>`) seeds a few short, original German texts for
local development.

## Contextual translation, dictionary data, and vocabulary

Two free data sources replace a paid LLM for word-level meaning: DeepL (contextual machine
translation) and Wiktionary, via kaikki.org's machine-readable extraction (grounded grammatical
facts — gender, plural, glosses). `GET /api/v1/articles/{id}/dictionary` is free and instant
(safe to fire on every word click); `POST /api/v1/articles/{id}/translate` is quota-limited and
cached. Both resolve a client-sent `{start, end}` against the article's own stored analysis via
`app/services/selection.py`'s `resolve_selection` — offsets must align to real token boundaries,
and the containing sentence (used as DeepL's `context`) is derived server-side, never accepted
from the client. Translations are cached by `sha256(source_text, context, target_lang, provider)`
— deliberately excluding the user, since the same word in the same sentence translates
identically regardless of who's asking — and a per-user hourly rate limit (backed by
`translation_request_log`) only counts non-cached provider calls. `TranslationProvider` is a
swappable interface (`app/services/translation/provider.py`); a `NullTranslationProvider` keeps
the app running with no key configured, returning a clear "not configured" error instead of
crashing.

The dictionary (`dictionary_entries`/`dictionary_forms`) is imported from a kaikki.org dump via
`uv run python -m app.scripts.import_dictionary` — streamed, never fully loaded into memory, and
replaced in one transaction so lookups never see a half-imported table. Lookup tries the
detected lemma first, then an inflected-form index on a miss; returns nothing rather than a
guess when no entry exists. Dictionary data is CC BY-SA licensed — every place it renders in the
UI shows a Wiktionary attribution line.

The word-detail panel composes all three sources (spaCy "Detected", dictionary, machine
translation) with every field labeled by which one it came from; the dictionary's gender wins
whenever both it and spaCy's detected morphology disagree, since it's a verified fact rather than
a statistical guess.

`POST /api/v1/vocabulary` saves a word/expression as a backend-computed snapshot — the client
sends only `{article_id, start, end}`; the server re-derives everything (lemma, dictionary facts,
cached translation) itself, the same way article offsets and NFC normalization are never
client-trusted elsewhere in this codebase. Saving the same lemma twice reuses one canonical
`vocabulary_items` row and adds a new `article_vocabulary` occurrence only for a genuinely new
article span. Deleting an article cascades to that article's analysis and occurrence rows only —
`vocabulary_items` have no FK to articles, so saved vocabulary survives the article it came from
being deleted.

Saved words are Anki-style cards:
- `vocabulary_items.meanings` holds the ordered meanings: DeepL's contextual translation first,
  then the dictionary's translations in the user's language.
- Each occurrence stores its `context_line` (the lyric line for songs, the sentence for texts)
  and that line's translation.
- `GET /api/v1/reviews/due` serves a front of article + lemma + plural notation ("der Schein,
  -e", from `app/services/grammar.py`). The back carries all the meanings plus the example line
  with the word highlighted, its translation, and the song attribution.
- Saving calls DeepL (cached and rate-limited). A DeepL failure never blocks a save; the missing
  translation can be retried later.

Vocabulary per song:
- `GET /api/v1/vocabulary` also filters by `article_id` and `artist` (case-insensitive match on
  `songs.primary_artist`), combinable with `search`, `pos` and `deck_id`. Both are `EXISTS`
  subqueries over the item's occurrences, so an item saved several times is still one row.
- `GET /api/v1/vocabulary/sources` returns the articles the user saved words from and those
  songs' artists, each with a distinct-word count, in one `GROUPING SETS` query.
- My vocabulary keeps these filters in the URL (`?song=<article id>&artist=<name>`). The
  library's "N words saved" chip and the Reader's "Words from this song/text" panel link there.

Full reasoning (why DeepL + Wiktionary over an LLM, the cache-key design, quota protection, the
dictionary dataset choice and its known limitations, source labeling, license/attribution, the
card data) is in
[docs/decisions/0004-translations-and-dictionary.md](decisions/0004-translations-and-dictionary.md).

## Follow-ups

- Follow-up: drop deprecated vocabulary fields once the UI uses meanings/context_line. These are
  `vocabulary_items.meaning`/`translation`, `article_vocabulary.context_sentence`, and the
  review payload's `front.display_form` and `back.translation`/`glosses`/`context_sentence`.
  They are still dual-written and returned, and are marked `deprecated` in the API schemas.

## Why this stack

FastAPI + Pydantic gives typed request/response validation for free, which matters for an API that also validates AI-generated output. PostgreSQL with explicit migrations keeps scheduling and ownership data auditable. React + TypeScript + Vite is a fast, well-understood baseline for an interactive reading UI. Keeping the LLM behind a provider interface avoids coupling the app to one vendor's API.
