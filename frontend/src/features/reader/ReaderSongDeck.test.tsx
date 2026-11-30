import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ArticleAnalysis, Token } from '../../types/analysis'
import type { Deck } from '../../types/deck'
import type { VocabularyOccurrenceSummary } from '../../types/vocabulary'
import { Reader } from './Reader'

// Invented song and lyric-style lines — never real copyrighted lyrics (CLAUDE.md, ADR 0006).
const ARTICLE_ID = 'song-article-1'
const LYRICS = 'Erste Zeile hier\nZweite Zeile dort'
const SONG = {
  title: 'Regen',
  primary_artist: 'Die Erfundenen',
  album: null,
  release_date: null,
  release_date_display: null,
  cover_url: 'https://images.genius.com/regen.jpg',
  cover_thumbnail_url: 'https://images.genius.com/regen-300x300.jpg',
  genius_url: null,
}
const SONG_DECK_NAME = 'Regen – Die Erfundenen'

function makeToken(partial: Partial<Token> & Pick<Token, 'text' | 'start' | 'end'>): Token {
  return {
    whitespace_after: '',
    is_punct: false,
    is_space: false,
    lemma: partial.text,
    pos: 'X',
    morph: {},
    ...partial,
  }
}

const ANALYSIS: ArticleAnalysis = {
  analysis_version: 1,
  difficulty_estimate: null,
  tokens: [
    makeToken({ text: 'Erste', start: 0, end: 5, whitespace_after: ' ', pos: 'ADJ' }),
    makeToken({ text: 'Zeile', start: 6, end: 11, whitespace_after: ' ', pos: 'NOUN' }),
    makeToken({ text: 'hier', start: 12, end: 16, pos: 'ADV' }),
    makeToken({ text: '\n', start: 16, end: 17, is_space: true, pos: 'SPACE' }),
    makeToken({ text: 'Zweite', start: 17, end: 23, whitespace_after: ' ', pos: 'ADJ' }),
    makeToken({ text: 'Zeile', start: 24, end: 29, whitespace_after: ' ', pos: 'NOUN' }),
    makeToken({ text: 'dort', start: 30, end: 34, pos: 'ADV' }),
  ],
  sentences: [{ start: 0, end: 34 }],
  separable_verbs: [],
}

// "hier" is already saved from this song.
const HIER_OCCURRENCE: VocabularyOccurrenceSummary = {
  vocabulary_item_id: 'vocab-hier',
  start_offset: 12,
  end_offset: 16,
  total_occurrences: 1,
  review_count: 0,
}

function makeDeck(partial: Partial<Deck> & Pick<Deck, 'id' | 'name'>): Deck {
  return {
    description: null,
    source_article_id: null,
    source_song: null,
    total_count: 0,
    due_count: 0,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...partial,
  }
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status })
}

interface MockOptions {
  kind?: 'song' | 'text'
  decks?: Deck[]
  songDeckId?: string | null
  occurrences?: VocabularyOccurrenceSummary[]
}

// Stateful like the backend: song deck creation adds the words saved from the song, and
// each vocabulary item keeps its own deck membership.
function mockFetch(options: MockOptions = {}) {
  const kind = options.kind ?? 'song'
  const decks = (options.decks ?? []).map((deck) => ({ ...deck }))
  const occurrences = [...(options.occurrences ?? [])]
  let songDeckId = options.songDeckId ?? null
  const deckIdsByItem = new Map<string, string[]>()

  function addToDeck(itemId: string, deckId: string) {
    deckIdsByItem.set(itemId, [...new Set([...(deckIdsByItem.get(itemId) ?? []), deckId])])
  }

  function vocabularyItem(id: string) {
    return {
      id,
      lemma: id,
      display_form: id,
      meaning: null,
      translation: null,
      part_of_speech: 'ADV',
      grammar_metadata: {},
      notes: null,
      deck_ids: deckIdsByItem.get(id) ?? [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      occurrences: [],
    }
  }

  function article() {
    return {
      id: ARTICLE_ID,
      kind,
      title: SONG.title,
      source_url: null,
      language: 'de',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      original_text: LYRICS,
      song: kind === 'song' ? SONG : null,
      song_deck_id: songDeckId,
    }
  }

  return vi.fn((rawUrl: string, init?: RequestInit) => {
    const url = new URL(rawUrl, 'http://localhost')
    const path = url.pathname
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : {}

    if (path.endsWith('/analysis')) return Promise.resolve(jsonResponse(ANALYSIS))
    if (path.endsWith('/vocabulary-occurrences')) {
      return Promise.resolve(jsonResponse(occurrences))
    }
    if (path.endsWith('/dictionary')) {
      return Promise.resolve(
        jsonResponse({ lemma: 'hier', pos_detected: 'ADV', is_separable_verb: false, entry: null }),
      )
    }
    if (path.endsWith('/translate')) {
      return Promise.resolve(
        jsonResponse({
          selection_translation: 'here',
          sentence_translation: null,
          quota_warning: null,
          source: 'machine_translation',
        }),
      )
    }
    if (path === `/api/v1/decks/from-article/${ARTICLE_ID}` && method === 'POST') {
      const existing = decks.find((deck) => deck.source_article_id === ARTICLE_ID)
      if (existing) {
        return Promise.resolve(jsonResponse({ deck: existing, added_count: 0, created: false }))
      }
      const itemIds = [...new Set(occurrences.map((occurrence) => occurrence.vocabulary_item_id))]
      const deck = makeDeck({
        id: 'song-deck',
        name: SONG_DECK_NAME,
        source_article_id: ARTICLE_ID,
        source_song: SONG,
        total_count: itemIds.length,
      })
      decks.push(deck)
      songDeckId = deck.id
      itemIds.forEach((itemId) => addToDeck(itemId, deck.id))
      return Promise.resolve(
        jsonResponse({ deck, added_count: itemIds.length, created: true }, 201),
      )
    }
    if (path === '/api/v1/decks') {
      if (method === 'GET') return Promise.resolve(jsonResponse({ items: decks }))
      const deck = makeDeck({ id: `deck-${decks.length + 1}`, name: body.name })
      decks.push(deck)
      return Promise.resolve(jsonResponse(deck, 201))
    }
    const deckItemsMatch = path.match(/^\/api\/v1\/decks\/([^/]+)\/items$/)
    if (deckItemsMatch && method === 'POST') {
      for (const itemId of body.vocabulary_item_ids) addToDeck(itemId, deckItemsMatch[1])
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    if (path === '/api/v1/vocabulary' && method === 'POST') {
      const itemId = 'vocab-new'
      for (const deckId of body.deck_ids ?? []) addToDeck(itemId, deckId)
      occurrences.push({
        vocabulary_item_id: itemId,
        start_offset: body.start,
        end_offset: body.end,
        total_occurrences: 1,
        review_count: 0,
      })
      return Promise.resolve(
        jsonResponse(
          { item: vocabularyItem(itemId), already_saved: false, translation_pending: false },
          201,
        ),
      )
    }
    const vocabularyItemMatch = path.match(/^\/api\/v1\/vocabulary\/([^/]+)$/)
    if (vocabularyItemMatch && method === 'GET') {
      return Promise.resolve(jsonResponse(vocabularyItem(vocabularyItemMatch[1])))
    }
    if (path.endsWith('/open') || path.endsWith(ARTICLE_ID)) {
      return Promise.resolve(jsonResponse(article()))
    }
    return Promise.reject(new Error(`Unexpected fetch: ${method} ${rawUrl}`))
  })
}

function renderReader() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/app/reader/${ARTICLE_ID}`]}>
        <Routes>
          <Route path="/app/reader/:articleId" element={<Reader />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function openWord(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
  return screen.findByRole('dialog', { name: 'Word detail' })
}

function suggestionButton() {
  return screen.queryByRole('button', { name: /Create deck "Regen – Die Erfundenen"/ })
}

function savedRequestBodies(fetchMock: ReturnType<typeof mockFetch>) {
  return fetchMock.mock.calls
    .filter(
      ([rawUrl, init]) =>
        new URL(String(rawUrl), 'http://localhost').pathname === '/api/v1/vocabulary' &&
        init?.method === 'POST',
    )
    .map(([, init]) => JSON.parse(String(init!.body)))
}

describe('Reader: one-click song deck', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('suggests a deck named after the song, counting the words already saved from it', async () => {
    vi.stubGlobal('fetch', mockFetch({ occurrences: [HIER_OCCURRENCE] }))
    renderReader()
    await openWord('dort')

    const suggestion = await waitFor(() => {
      const button = suggestionButton()
      expect(button).not.toBeNull()
      return button!
    })
    expect(suggestion).toHaveTextContent('Includes 1 word you already saved from this song')
  })

  it('leaves out the saved-words line when nothing was saved from the song yet', async () => {
    vi.stubGlobal('fetch', mockFetch())
    renderReader()
    await openWord('dort')

    await waitFor(() => expect(suggestionButton()).not.toBeNull())
    expect(screen.queryByText(/you already saved from this song/)).not.toBeInTheDocument()
  })

  it('shows no suggestion for a plain text', async () => {
    vi.stubGlobal('fetch', mockFetch({ kind: 'text', decks: [makeDeck({ id: 'd', name: 'Food' })] }))
    renderReader()
    await openWord('dort')

    await screen.findByRole('checkbox', { name: 'Food' })
    expect(suggestionButton()).toBeNull()
  })

  it('shows no suggestion once the song has a deck, which comes first and is checked', async () => {
    const songDeck = makeDeck({
      id: 'song-deck',
      name: SONG_DECK_NAME,
      source_article_id: ARTICLE_ID,
      source_song: SONG,
    })
    vi.stubGlobal(
      'fetch',
      mockFetch({ decks: [makeDeck({ id: 'food', name: 'Food' }), songDeck], songDeckId: songDeck.id }),
    )
    renderReader()
    const panel = await openWord('dort')

    const checkboxes = await within(panel).findAllByRole('checkbox')
    expect(checkboxes[0]).toHaveAccessibleName(`${SONG_DECK_NAME} This song`)
    expect(checkboxes[0]).toBeChecked()
    expect(within(panel).getByRole('checkbox', { name: 'Food' })).not.toBeChecked()
    expect(suggestionButton()).toBeNull()
  })

  it('creates the deck in one click and adds the already-saved word to it', async () => {
    const fetchMock = mockFetch({ occurrences: [HIER_OCCURRENCE] })
    vi.stubGlobal('fetch', fetchMock)
    renderReader()
    const panel = await openWord('hier')
    await within(panel).findByRole('button', { name: /Saved/ })

    await waitFor(() => expect(suggestionButton()).not.toBeNull())
    fireEvent.click(suggestionButton()!)

    expect(await screen.findByText('Deck created · 1 word added')).toBeInTheDocument()
    const songDeckBox = await within(panel).findByRole('checkbox', {
      name: `${SONG_DECK_NAME} This song`,
    })
    await waitFor(() => expect(songDeckBox).toBeChecked())
    expect(suggestionButton()).toBeNull()
    const createCalls = fetchMock.mock.calls.filter(([rawUrl]) =>
      String(rawUrl).endsWith(`/decks/from-article/${ARTICLE_ID}`),
    )
    expect(createCalls).toHaveLength(1)
  })

  it('preselects the new song deck for the next save', async () => {
    const fetchMock = mockFetch()
    vi.stubGlobal('fetch', fetchMock)
    renderReader()
    const panel = await openWord('dort')

    await waitFor(() => expect(suggestionButton()).not.toBeNull())
    fireEvent.click(suggestionButton()!)
    expect(await screen.findByText('Deck created · 0 words added')).toBeInTheDocument()
    expect(
      await within(panel).findByRole('checkbox', { name: `${SONG_DECK_NAME} This song` }),
    ).toBeChecked()

    fireEvent.click(within(panel).getByRole('button', { name: /Save to vocabulary/ }))

    await waitFor(() => expect(savedRequestBodies(fetchMock)).toHaveLength(1))
    expect(savedRequestBodies(fetchMock)[0].deck_ids).toEqual(['song-deck'])
  })

  it('checks the song deck by default for every new word, and lets the user uncheck it', async () => {
    const songDeck = makeDeck({
      id: 'song-deck',
      name: SONG_DECK_NAME,
      source_article_id: ARTICLE_ID,
      source_song: SONG,
    })
    const fetchMock = mockFetch({ decks: [songDeck], songDeckId: songDeck.id })
    vi.stubGlobal('fetch', fetchMock)
    renderReader()
    const panel = await openWord('dort')

    const songDeckBox = await within(panel).findByRole('checkbox', {
      name: `${SONG_DECK_NAME} This song`,
    })
    expect(songDeckBox).toBeChecked()
    fireEvent.click(songDeckBox)
    expect(songDeckBox).not.toBeChecked()
    fireEvent.click(within(panel).getByRole('button', { name: /Save to vocabulary/ }))

    await waitFor(() => expect(savedRequestBodies(fetchMock)).toHaveLength(1))
    expect(savedRequestBodies(fetchMock)[0].deck_ids).toBeUndefined()
    // Unchecking it for one word isn't remembered for the next one.
    expect(localStorage.getItem('lesebuddy:last-used-deck-ids')).toBe('[]')
  })

  it('keeps manual deck creation working next to the song deck', async () => {
    const songDeck = makeDeck({
      id: 'song-deck',
      name: SONG_DECK_NAME,
      source_article_id: ARTICLE_ID,
      source_song: SONG,
    })
    const fetchMock = mockFetch({ decks: [songDeck], songDeckId: songDeck.id })
    vi.stubGlobal('fetch', fetchMock)
    renderReader()
    const panel = await openWord('dort')
    await within(panel).findByRole('checkbox', { name: `${SONG_DECK_NAME} This song` })

    fireEvent.change(within(panel).getByLabelText('New deck name'), {
      target: { value: 'Weather' },
    })
    fireEvent.click(within(panel).getByRole('button', { name: 'Add' }))
    expect(await within(panel).findByRole('checkbox', { name: 'Weather' })).toBeChecked()
    fireEvent.click(within(panel).getByRole('button', { name: /Save to vocabulary/ }))

    await waitFor(() => expect(savedRequestBodies(fetchMock)).toHaveLength(1))
    expect(savedRequestBodies(fetchMock)[0].deck_ids).toEqual(['deck-2', 'song-deck'])
  })
})
