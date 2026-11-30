import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ArticleAnalysis, Token } from '../../types/analysis'
import type { VocabularyOccurrenceSummary } from '../../types/vocabulary'
import { Reader } from './Reader'

// Invented lyric-style lines — never real copyrighted lyrics (CLAUDE.md, ADR 0006).
const ARTICLE_ID = 'song-article-1'
const LYRICS = 'Erste Zeile hier\nZweite Zeile dort'
const HIER = { start: 12, end: 16 }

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

function jsonResponse(body: unknown, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), { status })
}

interface MockOptions {
  // "hier" is already saved from this song, with these counts.
  hierSaved?: { totalOccurrences: number; reviewCount: number; remainingArticles?: number }
  hierDeckIds?: string[]
  removeStatus?: number
}

// Stateful like the backend: removing drops the occurrence (and, on the last one, the item);
// saving adds it back with the decks it was sent.
function mockFetch(options: MockOptions = {}) {
  const itemId = 'vocab-hier'
  let occurrences: VocabularyOccurrenceSummary[] = options.hierSaved
    ? [
        {
          vocabulary_item_id: itemId,
          start_offset: HIER.start,
          end_offset: HIER.end,
          total_occurrences: options.hierSaved.totalOccurrences,
          review_count: options.hierSaved.reviewCount,
        },
      ]
    : []
  let deckIds = [...(options.hierDeckIds ?? [])]
  const decks = [
    {
      id: 'deck-a',
      name: 'Weather',
      description: null,
      source_article_id: null,
      source_song: null,
      total_count: 0,
      due_count: 0,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ]

  function item() {
    return {
      id: itemId,
      lemma: 'hier',
      display_form: 'hier',
      meaning: null,
      translation: null,
      part_of_speech: 'ADV',
      grammar_metadata: {},
      notes: null,
      deck_ids: deckIds,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      occurrences: [],
    }
  }

  return vi.fn((rawUrl: string, init?: RequestInit) => {
    const url = new URL(rawUrl, 'http://localhost')
    const path = url.pathname
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : {}

    if (path.endsWith('/analysis')) return Promise.resolve(jsonResponse(ANALYSIS))
    if (path.endsWith('/vocabulary-occurrences')) return Promise.resolve(jsonResponse(occurrences))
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
    if (path === '/api/v1/decks') return Promise.resolve(jsonResponse({ items: decks }))
    if (path === `/api/v1/vocabulary/${itemId}/occurrences` && method === 'DELETE') {
      if (options.removeStatus) return Promise.resolve(jsonResponse(null, options.removeStatus))
      const total = occurrences[0]?.total_occurrences ?? 1
      occurrences = []
      const itemDeleted = total <= 1
      if (itemDeleted) deckIds = []
      return Promise.resolve(
        jsonResponse({
          item_deleted: itemDeleted,
          remaining_occurrences: itemDeleted ? 0 : total - 1,
          remaining_articles: itemDeleted ? 0 : (options.hierSaved?.remainingArticles ?? total - 1),
        }),
      )
    }
    if (path === '/api/v1/vocabulary' && method === 'POST') {
      deckIds = [...(body.deck_ids ?? [])]
      occurrences = [
        {
          vocabulary_item_id: itemId,
          start_offset: body.start,
          end_offset: body.end,
          total_occurrences: 1,
          review_count: 0,
        },
      ]
      return Promise.resolve(
        jsonResponse({ item: item(), already_saved: false, translation_pending: false }, 201),
      )
    }
    if (path === `/api/v1/vocabulary/${itemId}` && method === 'GET') {
      return Promise.resolve(jsonResponse(item()))
    }
    if (path.endsWith('/open') || path.endsWith(ARTICLE_ID)) {
      return Promise.resolve(
        jsonResponse({
          id: ARTICLE_ID,
          kind: 'song',
          title: 'Regen',
          source_url: null,
          language: 'de',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          original_text: LYRICS,
          song: null,
          song_deck_id: null,
        }),
      )
    }
    return Promise.reject(new Error(`Unexpected fetch: ${method} ${rawUrl}`))
  })
}

function renderReader() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const result = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/app/reader/${ARTICLE_ID}`]}>
        <Routes>
          <Route path="/app/reader/:articleId" element={<Reader />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...result, queryClient }
}

async function openHier() {
  fireEvent.click(await screen.findByRole('button', { name: 'hier' }))
  return screen.findByRole('dialog', { name: 'Word detail' })
}

// The toggle is enabled once the Reader's occurrence counts describe the saved item.
async function enabledSavedToggle(panel: HTMLElement) {
  const toggle = await within(panel).findByRole('button', { name: 'Saved' })
  await waitFor(() => expect(toggle).toBeEnabled())
  return toggle
}

function callsTo(fetchMock: ReturnType<typeof mockFetch>, method: string, pathEnd: string) {
  return fetchMock.mock.calls.filter(
    ([rawUrl, init]) =>
      (init?.method ?? 'GET') === method &&
      new URL(String(rawUrl), 'http://localhost').pathname.endsWith(pathEnd),
  )
}

// The word stays selected (selection tint) while the panel is open, so the saved highlight is
// read from the state it's drawn from, not the class.
function isHighlighted(word: string) {
  return screen.getByRole('button', { name: word }).getAttribute('data-saved') === 'true'
}

describe('Reader: the "Saved" toggle', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('is "Save to vocabulary" (not pressed) until saved, then a pressed "Saved" toggle', async () => {
    vi.stubGlobal('fetch', mockFetch())
    renderReader()
    const panel = await openHier()

    const save = within(panel).getByRole('button', { name: /Save to vocabulary/ })
    expect(save).toHaveAttribute('aria-pressed', 'false')
    expect(within(panel).queryByRole('link', { name: 'View in vocabulary' })).toBeNull()

    fireEvent.click(save)

    const toggle = await enabledSavedToggle(panel)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(toggle).toHaveAccessibleDescription(/remove it from this song's saved words/)
    // The hover/focus label is a visual hint, kept out of the accessible name.
    expect(within(toggle).getByText('Remove from saved')).toHaveAttribute('aria-hidden', 'true')
    expect(within(panel).getByRole('link', { name: 'View in vocabulary' })).toBeInTheDocument()
  })

  it('removes right away when the word is also saved from other texts', async () => {
    const fetchMock = mockFetch({
      hierSaved: { totalOccurrences: 3, reviewCount: 5, remainingArticles: 2 },
    })
    vi.stubGlobal('fetch', fetchMock)
    renderReader()
    const panel = await openHier()
    await waitFor(() => expect(isHighlighted('hier')).toBe(true))

    fireEvent.click(await enabledSavedToggle(panel))

    expect(
      await screen.findByText('Removed from this song (still saved from 2 other texts)'),
    ).toBeInTheDocument()
    // Reviewed, but saved elsewhere too: nothing is lost, so no confirmation.
    expect(screen.queryByRole('dialog', { name: /Remove/ })).toBeNull()
    expect(within(panel).getByRole('button', { name: /Save to vocabulary/ })).toBeInTheDocument()
    expect(within(panel).queryByRole('link', { name: 'View in vocabulary' })).toBeNull()
    await waitFor(() => expect(isHighlighted('hier')).toBe(false))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('removes a never-reviewed last occurrence right away, and Undo saves it again', async () => {
    const fetchMock = mockFetch({
      hierSaved: { totalOccurrences: 1, reviewCount: 0 },
      hierDeckIds: ['deck-a'],
    })
    vi.stubGlobal('fetch', fetchMock)
    renderReader()
    const panel = await openHier()
    const toggle = await enabledSavedToggle(panel)
    // Wait for the item's deck membership, which Undo restores.
    await waitFor(() => expect(within(panel).getByRole('checkbox', { name: 'Weather' })).toBeChecked())

    fireEvent.click(toggle)

    expect(await screen.findByText('Removed from vocabulary')).toBeInTheDocument()
    expect(callsTo(fetchMock, 'DELETE', '/occurrences')).toHaveLength(1)
    // The deck checkboxes go back to the defaults of a word that was never saved.
    expect(within(panel).getByRole('checkbox', { name: 'Weather' })).not.toBeChecked()
    await waitFor(() => expect(isHighlighted('hier')).toBe(false))

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))

    expect(await within(panel).findByRole('button', { name: 'Saved' })).toBeInTheDocument()
    const [, init] = callsTo(fetchMock, 'POST', '/api/v1/vocabulary')[0]
    expect(JSON.parse(String(init!.body))).toEqual({
      article_id: ARTICLE_ID,
      start: HIER.start,
      end: HIER.end,
      deck_ids: ['deck-a'],
    })
    await waitFor(() => expect(isHighlighted('hier')).toBe(true))
  })

  it('asks first when the last occurrence has review history, and Cancel keeps it', async () => {
    const fetchMock = mockFetch({ hierSaved: { totalOccurrences: 1, reviewCount: 3 } })
    vi.stubGlobal('fetch', fetchMock)
    renderReader()
    const panel = await openHier()

    fireEvent.click(await enabledSavedToggle(panel))

    const dialog = await screen.findByRole('dialog', { name: 'Remove "hier"?' })
    expect(dialog).toHaveTextContent(
      "You've reviewed it 3 times; its flashcard progress will be lost.",
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog', { name: 'Remove "hier"?' })).toBeNull()
    expect(callsTo(fetchMock, 'DELETE', '/occurrences')).toHaveLength(0)
    expect(within(panel).getByRole('button', { name: 'Saved' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    fireEvent.click(within(panel).getByRole('button', { name: 'Saved' }))
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Remove "hier"?' })).getByRole('button', {
        name: 'Remove',
      }),
    )

    expect(await screen.findByText('Removed from vocabulary')).toBeInTheDocument()
    expect(callsTo(fetchMock, 'DELETE', '/occurrences')).toHaveLength(1)
    expect(screen.queryByRole('dialog', { name: 'Remove "hier"?' })).toBeNull()
  })

  it('keeps the saved state and says so when removing fails', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({ hierSaved: { totalOccurrences: 1, reviewCount: 0 }, removeStatus: 500 }),
    )
    renderReader()
    const panel = await openHier()

    fireEvent.click(await enabledSavedToggle(panel))

    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      "Couldn't remove this word. It's still saved — please try again.",
    )
    const toggle = within(panel).getByRole('button', { name: 'Saved' })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(toggle).toBeEnabled()
    expect(within(panel).getByRole('link', { name: 'View in vocabulary' })).toBeInTheDocument()
    expect(isHighlighted('hier')).toBe(true)
    expect(screen.queryByText('Removed from vocabulary')).toBeNull()
  })

  it('refreshes the vocabulary, reviews, decks, library and dashboard after removing', async () => {
    vi.stubGlobal('fetch', mockFetch({ hierSaved: { totalOccurrences: 1, reviewCount: 0 } }))
    const { queryClient } = renderReader()
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    const panel = await openHier()

    fireEvent.click(await enabledSavedToggle(panel))
    await screen.findByText('Removed from vocabulary')

    for (const queryKey of [['vocabulary'], ['reviews'], ['decks'], ['articles'], ['analytics']]) {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey })
    }
  })
})
