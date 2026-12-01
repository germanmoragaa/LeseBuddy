import type { ArticleAnalysis } from '../types/analysis'
import type { AnalyticsActivity, AnalyticsOverview, AnalyticsRangeDays } from '../types/analytics'
import type {
  Article,
  ArticleCreatePayload,
  ArticleListResponse,
  ArticleTextImpact,
  ArticleTextUpdatePayload,
  ArticleUpdatePayload,
} from '../types/article'
import type {
  ApiErrorDetail,
  CurrentUser,
  LoginPayload,
  RegisterPayload,
  VerifyEmailPayload,
} from '../types/auth'
import type {
  Deck,
  DeckCreatePayload,
  DeckFromArticleResponse,
  DeckListResponse,
  DeckUpdatePayload,
} from '../types/deck'
import type { DictionaryLookupResult } from '../types/dictionary'
import type {
  DueFlashcardsResponse,
  ReviewSubmitPayload,
  ReviewSubmitResult,
  ReviewSummary,
} from '../types/flashcards'
import type { GeniusSong, SongCreatePayload, SongSearchResponse } from '../types/song'
import type { TranslatePayload, TranslateResult } from '../types/translation'
import type {
  OccurrencePatchPayload,
  OccurrenceRemovalResponse,
  VocabularyItem,
  VocabularyItemDetail,
  VocabularyListResponse,
  VocabularyOccurrence,
  VocabularyOccurrenceSummary,
  VocabularyPatchPayload,
  VocabularySaveResponse,
  VocabularySourcesResponse,
} from '../types/vocabulary'

const API_BASE_PATH = '/api/v1'

// A hung backend (e.g. a request stuck behind a database lock) must still resolve to a
// visible error — without this, the browser's own fetch() waits indefinitely and the UI's
// "Loading…"/"Saving…" state never clears. 15s covers every normal request; /analysis gets
// its own longer budget below since spaCy can take ~3s on long texts, plus first-load margin
// (cold model load, slower dev-machine CPU).
const DEFAULT_TIMEOUT_MS = 15_000

export class ApiError extends Error {
  readonly status: number
  readonly detail: unknown

  constructor(message: string, status: number, detail?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

async function request<T>(
  path: string,
  init?: RequestInit,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API_BASE_PATH}${path}`, {
      credentials: 'include',
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      ...init,
    })
  } catch (error) {
    // AbortSignal.timeout() rejects fetch with a DOMException named "TimeoutError" (a plain
    // manual AbortController().abort() would be "AbortError" — nothing in this app does that
    // today, but handled the same way in case that changes). Checked by `.name`, not
    // `instanceof DOMException` — jsdom (tests) and Node/the browser (runtime) each have
    // their own DOMException constructor, so an instanceof check fails across that boundary
    // even though both are a real DOMException. Normalized to ApiError so every caller's
    // existing `isError`/`instanceof ApiError` handling covers a timeout the same way it
    // covers a real HTTP error, with no separate "network failure" UI state needed.
    const name = (error as { name?: unknown } | null)?.name
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new ApiError(`Request to ${path} timed out`, 0, undefined)
    }
    throw error
  }

  if (!response.ok) {
    let detail: unknown
    try {
      detail = (await response.json()).detail
    } catch {
      detail = undefined
    }
    throw new ApiError(
      `Request to ${path} failed with status ${response.status}`,
      response.status,
      detail,
    )
  }

  if (response.status === 204) {
    return undefined as T
  }

  return response.json() as Promise<T>
}

export function apiFetch<T>(path: string, timeoutMs?: number): Promise<T> {
  return request<T>(path, undefined, timeoutMs)
}

export function apiPost<T>(path: string, body: unknown, timeoutMs?: number): Promise<T> {
  return request<T>(path, { method: 'POST', body: JSON.stringify(body) }, timeoutMs)
}

export function apiPatch<T>(path: string, body: unknown, timeoutMs?: number): Promise<T> {
  return request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }, timeoutMs)
}

export function apiDelete<T>(path: string): Promise<T> {
  return request<T>(path, { method: 'DELETE' })
}

// Turns FastAPI's {"detail": [{"loc": [...], "msg": "..."}]} shape (used by both Pydantic's
// 422s and this app's field-specific 409s) into a {fieldName: message} map components can
// read directly.
export function extractFieldErrors(detail: unknown): Record<string, string> {
  if (!Array.isArray(detail)) return {}

  const errors: Record<string, string> = {}
  for (const item of detail) {
    if (item && typeof item === 'object' && 'loc' in item && 'msg' in item) {
      const loc = item.loc
      const field = Array.isArray(loc) ? loc[loc.length - 1] : undefined
      if (typeof field === 'string') {
        errors[field] = String(item.msg)
      }
    }
  }
  return errors
}

export interface HealthResponse {
  status: string
}

export function getHealth(): Promise<HealthResponse> {
  return apiFetch<HealthResponse>('/health')
}

export function getMe(): Promise<CurrentUser> {
  return apiFetch<CurrentUser>('/me')
}

export function patchMe(translationLanguage: string): Promise<CurrentUser> {
  return apiPatch<CurrentUser>('/me', { translation_language: translationLanguage })
}

export function registerUser(payload: RegisterPayload): Promise<CurrentUser> {
  return apiPost<CurrentUser>('/auth/register', payload)
}

export function loginUser(payload: LoginPayload): Promise<CurrentUser> {
  return apiPost<CurrentUser>('/auth/login', payload)
}

export function logoutUser(): Promise<void> {
  return apiPost<void>('/auth/logout', {})
}

export function verifyEmail(payload: VerifyEmailPayload): Promise<CurrentUser> {
  return apiPost<CurrentUser>('/auth/verify-email', payload)
}

export function resendVerification(): Promise<void> {
  return apiPost<void>('/auth/resend-verification', {})
}

// Both verify-email and resend-verification (and any future "email_not_verified" 403) return
// detail as {code, message} (resend's 429 also carries retry_after), never the field-error list.
export function isApiErrorDetail(detail: unknown): detail is ApiErrorDetail {
  return (
    typeof detail === 'object' &&
    detail !== null &&
    'code' in detail &&
    typeof (detail as { code: unknown }).code === 'string'
  )
}

export function createArticle(payload: ArticleCreatePayload): Promise<Article> {
  return apiPost<Article>('/articles', payload)
}

export function searchSongs(query: string, limit = 10): Promise<SongSearchResponse> {
  const params = new URLSearchParams({ q: query, limit: String(limit) })
  return apiFetch<SongSearchResponse>(`/songs/search?${params.toString()}`)
}

export function getGeniusSong(geniusId: number): Promise<GeniusSong> {
  return apiFetch<GeniusSong>(`/songs/genius/${geniusId}`)
}

// Resolves to the created kind="song" article. A 409 carries
// {code: "song_already_saved", article_id} so the UI can offer to open the existing one.
export function saveSong(payload: SongCreatePayload): Promise<Article> {
  return apiPost<Article>('/songs', payload)
}

export type ArticleSort = 'recent' | 'added' | 'created' | 'title' | 'artist'
export type ArticleKindFilter = 'all' | 'song' | 'text'

export interface ListArticlesParams {
  page?: number
  pageSize?: number
  // 'created' is the API's older name for 'added'.
  sort?: ArticleSort
  // Case-insensitive search in the title, song title and primary artist.
  q?: string
  kind?: ArticleKindFilter
}

// Runtime guard against a backend still serving the pre-pagination, bare-array response —
// without this, `data?.items ?? []` would silently read an unexpected shape as "no articles"
// instead of surfacing an error, hiding real data behind a misleading empty state.
function assertArticleListResponse(data: unknown): ArticleListResponse {
  if (
    typeof data !== 'object' ||
    data === null ||
    !Array.isArray((data as { items?: unknown }).items)
  ) {
    throw new ApiError('Unexpected response shape for GET /articles', 0, data)
  }
  return data as ArticleListResponse
}

export async function listArticles(params: ListArticlesParams = {}): Promise<ArticleListResponse> {
  const query = new URLSearchParams()
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('page_size', String(params.pageSize))
  if (params.sort) query.set('sort', params.sort)
  if (params.q?.trim()) query.set('q', params.q.trim())
  if (params.kind && params.kind !== 'all') query.set('kind', params.kind)
  const queryString = query.toString()
  const data = await apiFetch<unknown>(`/articles${queryString ? `?${queryString}` : ''}`)
  return assertArticleListResponse(data)
}

export function getArticle(articleId: string): Promise<Article> {
  return apiFetch<Article>(`/articles/${articleId}`)
}

// Marks the article as opened "now" — fired once per Reader visit, never on a bare GET, so
// opening a text for study is distinguishable from e.g. the dashboard prefetching it.
export function openArticle(articleId: string): Promise<Article> {
  return apiPost<Article>(`/articles/${articleId}/open`, {})
}

// Longer than DEFAULT_TIMEOUT_MS: spaCy analysis can take ~3s on long texts, plus margin for
// a cold first-load model init or a slower dev machine.
const ANALYSIS_TIMEOUT_MS = 30_000

export function getArticleAnalysis(articleId: string): Promise<ArticleAnalysis> {
  return apiFetch<ArticleAnalysis>(`/articles/${articleId}/analysis`, ANALYSIS_TIMEOUT_MS)
}

export function updateArticle(
  articleId: string,
  payload: ArticleUpdatePayload,
): Promise<Article> {
  return apiPatch<Article>(`/articles/${articleId}`, payload)
}

// Both re-run the NLP analysis on the new text (spaCy), so they get the analysis budget.
// A 409 {code: "article_text_conflict"} means the article changed since it was loaded.
export function previewArticleText(
  articleId: string,
  payload: ArticleTextUpdatePayload,
): Promise<ArticleTextImpact> {
  return apiPost<ArticleTextImpact>(`/articles/${articleId}/text/preview`, payload, ANALYSIS_TIMEOUT_MS)
}

export function updateArticleText(
  articleId: string,
  payload: ArticleTextUpdatePayload,
): Promise<Article> {
  return apiPatch<Article>(`/articles/${articleId}/text`, payload, ANALYSIS_TIMEOUT_MS)
}

export function deleteArticle(articleId: string): Promise<void> {
  return apiDelete<void>(`/articles/${articleId}`)
}

// Deletes the caller's own articles among `ids`; unknown or foreign ids are ignored.
export function bulkDeleteArticles(ids: string[]): Promise<{ deleted: number }> {
  return apiPost<{ deleted: number }>('/articles/bulk-delete', { ids })
}

export function getDictionaryEntry(
  articleId: string,
  start: number,
  end: number,
): Promise<DictionaryLookupResult> {
  return apiFetch<DictionaryLookupResult>(
    `/articles/${articleId}/dictionary?start=${start}&end=${end}`,
  )
}

export function translateSelection(
  articleId: string,
  payload: TranslatePayload,
): Promise<TranslateResult> {
  return apiPost<TranslateResult>(`/articles/${articleId}/translate`, payload)
}

export function getVocabularyOccurrences(
  articleId: string,
): Promise<VocabularyOccurrenceSummary[]> {
  return apiFetch<VocabularyOccurrenceSummary[]>(`/articles/${articleId}/vocabulary-occurrences`)
}

export function saveVocabularyItem(
  articleId: string,
  start: number,
  end: number,
  deckIds?: string[],
): Promise<VocabularySaveResponse> {
  return apiPost<VocabularySaveResponse>('/vocabulary', {
    article_id: articleId,
    start,
    end,
    ...(deckIds && deckIds.length > 0 ? { deck_ids: deckIds } : {}),
  })
}

export interface ListVocabularyParams {
  search?: string
  pos?: string
  deckId?: string
  // Words saved from this article (song or text).
  articleId?: string
  // Words saved from any song by this primary artist (case-insensitive).
  artist?: string
  page?: number
  pageSize?: number
}

export function listVocabulary(params: ListVocabularyParams = {}): Promise<VocabularyListResponse> {
  const query = new URLSearchParams()
  if (params.search) query.set('search', params.search)
  if (params.pos) query.set('pos', params.pos)
  if (params.deckId) query.set('deck_id', params.deckId)
  if (params.articleId) query.set('article_id', params.articleId)
  if (params.artist) query.set('artist', params.artist)
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('page_size', String(params.pageSize))
  const queryString = query.toString()
  return apiFetch<VocabularyListResponse>(`/vocabulary${queryString ? `?${queryString}` : ''}`)
}

export function getVocabularySources(): Promise<VocabularySourcesResponse> {
  return apiFetch<VocabularySourcesResponse>('/vocabulary/sources')
}

export function getVocabularyItem(itemId: string): Promise<VocabularyItemDetail> {
  return apiFetch<VocabularyItemDetail>(`/vocabulary/${itemId}`)
}

export function patchVocabularyItem(
  itemId: string,
  payload: VocabularyPatchPayload,
): Promise<VocabularyItem> {
  return apiPatch<VocabularyItem>(`/vocabulary/${itemId}`, payload)
}

export function patchVocabularyOccurrence(
  occurrenceId: string,
  payload: OccurrencePatchPayload,
): Promise<VocabularyOccurrence> {
  return apiPatch<VocabularyOccurrence>(`/vocabulary/occurrences/${occurrenceId}`, payload)
}

export function retryOccurrenceTranslation(occurrenceId: string): Promise<VocabularyOccurrence> {
  return apiPost<VocabularyOccurrence>(
    `/vocabulary/occurrences/${occurrenceId}/retry-translation`,
    {},
  )
}

export function deleteVocabularyItem(itemId: string): Promise<void> {
  return apiDelete<void>(`/vocabulary/${itemId}`)
}

// Removes the word from one article's saved words; the backend deletes the whole item when
// that was its last occurrence.
export function removeVocabularyFromArticle(
  itemId: string,
  articleId: string,
): Promise<OccurrenceRemovalResponse> {
  const query = new URLSearchParams({ article_id: articleId })
  return apiDelete<OccurrenceRemovalResponse>(
    `/vocabulary/${itemId}/occurrences?${query.toString()}`,
  )
}

export function getDueCards(limit = 20, deckId?: string): Promise<DueFlashcardsResponse> {
  const query = new URLSearchParams({ limit: String(limit) })
  if (deckId) query.set('deck_id', deckId)
  return apiFetch<DueFlashcardsResponse>(`/reviews/due?${query.toString()}`)
}

export function getReviewSummary(deckId?: string): Promise<ReviewSummary> {
  const query = new URLSearchParams()
  if (deckId) query.set('deck_id', deckId)
  const queryString = query.toString()
  return apiFetch<ReviewSummary>(`/reviews/summary${queryString ? `?${queryString}` : ''}`)
}

export function submitReview(payload: ReviewSubmitPayload): Promise<ReviewSubmitResult> {
  return apiPost<ReviewSubmitResult>('/reviews', payload)
}

export function listDecks(): Promise<DeckListResponse> {
  return apiFetch<DeckListResponse>('/decks')
}

export function createDeck(payload: DeckCreatePayload): Promise<Deck> {
  return apiPost<Deck>('/decks', payload)
}

// Idempotent: returns the existing song deck if there is one.
export function createSongDeck(
  articleId: string,
  includeSavedWords = true,
): Promise<DeckFromArticleResponse> {
  return apiPost<DeckFromArticleResponse>(`/decks/from-article/${articleId}`, {
    include_saved_words: includeSavedWords,
  })
}

export function updateDeck(deckId: string, payload: DeckUpdatePayload): Promise<Deck> {
  return apiPatch<Deck>(`/decks/${deckId}`, payload)
}

export function deleteDeck(deckId: string): Promise<void> {
  return apiDelete<void>(`/decks/${deckId}`)
}

export function addItemsToDeck(deckId: string, vocabularyItemIds: string[]): Promise<void> {
  return apiPost<void>(`/decks/${deckId}/items`, { vocabulary_item_ids: vocabularyItemIds })
}

export function removeItemFromDeck(deckId: string, vocabularyItemId: string): Promise<void> {
  return apiDelete<void>(`/decks/${deckId}/items/${vocabularyItemId}`)
}

// The browser's own IANA zone - sent on every analytics call so "today"/"this week" and the
// day-activity series are bucketed by the user's own calendar, not the server's.
export function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return 'UTC'
  }
}

export function getAnalyticsOverview(): Promise<AnalyticsOverview> {
  const query = new URLSearchParams({ tz: getBrowserTimeZone() })
  return apiFetch<AnalyticsOverview>(`/analytics/overview?${query.toString()}`)
}

export function getAnalyticsActivity(days: AnalyticsRangeDays = 7): Promise<AnalyticsActivity> {
  const query = new URLSearchParams({ tz: getBrowserTimeZone(), days: String(days) })
  return apiFetch<AnalyticsActivity>(`/analytics/activity?${query.toString()}`)
}
