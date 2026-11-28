// Mirrors the backend's deck schemas exactly (snake_case, matching the JSON the API returns).
// Enough of a song deck's song to draw its cover (fits SongCover's CoverSong).
export interface DeckSourceSong {
  title: string
  primary_artist: string
  cover_url: string | null
  cover_thumbnail_url: string | null
}

export interface Deck {
  id: string
  name: string
  description: string | null
  // Set for song decks, created from a song; null once that song is deleted.
  source_article_id?: string | null
  source_song?: DeckSourceSong | null
  total_count: number
  due_count: number
  created_at: string
  updated_at: string
}

// POST /decks/from-article/{id}: 201 with a new song deck, or 200 with the existing one.
export interface DeckFromArticleResponse {
  deck: Deck
  added_count: number
  created: boolean
}

export interface DeckListResponse {
  items: Deck[]
}

export interface DeckCreatePayload {
  name: string
  description?: string | null
}

export interface DeckUpdatePayload {
  name?: string
  description?: string | null
}
