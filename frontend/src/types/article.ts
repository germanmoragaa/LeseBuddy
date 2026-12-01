// Mirrors the backend's ArticleListItem/ArticleRead schemas (snake_case, matching the JSON
// the API returns).
export type ArticleKind = 'text' | 'song'

// Mirrors the backend's SongMetadataRead. Metadata comes from Genius' official API (or is
// typed in by hand for songs not on Genius); the lyrics themselves are the article's
// original_text, pasted by the user.
export interface SongMetadata {
  title: string
  primary_artist: string
  album: string | null
  // ISO date (YYYY-MM-DD) when known; Genius sometimes only has a display string instead.
  release_date: string | null
  release_date_display: string | null
  // Both hotlinked from Genius, never copied to our server (ADR 0006).
  cover_url: string | null
  cover_thumbnail_url: string | null
  genius_url: string | null
  // False for a manually entered song: the editor then lets the user change title/artist.
  // Optional so older mocks without it read as Genius-linked (read-only).
  genius_linked?: boolean
}

export interface ArticleListItem {
  id: string
  kind: ArticleKind
  title: string | null
  source_url: string | null
  language: string
  created_at: string
  updated_at: string
  word_count: number
  excerpt: string | null
  last_opened_at: string | null
  // Null unless kind === 'song'.
  song: SongMetadata | null
  // Distinct words saved from this article — set by the list endpoint only.
  saved_words_count?: number | null
}

export interface Article extends ArticleListItem {
  original_text: string
  // The current user's song deck for this song, if created. Always null for texts.
  song_deck_id?: string | null
}

export interface ArticleCreatePayload {
  title?: string
  source_url?: string
  original_text: string
  language?: string
}

export interface ArticleUpdatePayload {
  title: string
}

// PATCH /articles/{id}/text and POST /articles/{id}/text/preview.
export interface ArticleTextUpdatePayload {
  text: string
  // The article's updated_at exactly as the API returned it: never re-serialized through
  // Date (that would drop the microseconds and turn every save into a 409).
  expected_updated_at: string
  // Manually entered songs only.
  title?: string
  artist?: string
}

export interface LostWord {
  word: string
  line: string
}

export interface ArticleTextImpact {
  kept: number
  moved: number
  lost: LostWord[]
  // Lines whose translation is cleared and shows as needing translation.
  context_changed: number
}

export interface ArticleKindCounts {
  song: number
  text: number
}

export interface ArticleListResponse {
  items: ArticleListItem[]
  // Matching the q/kind filters.
  total: number
  page: number
  page_size: number
  // The whole library per kind, ignoring filters. Optional for older mocks.
  counts?: ArticleKindCounts
}
