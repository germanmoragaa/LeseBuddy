import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { VocabularyItem, VocabularySourcesResponse } from '../../types/vocabulary'
import { Vocabulary } from './Vocabulary'

// Invented songs and artists only (CLAUDE.md).
function item(id: string, word: string): VocabularyItem {
  return {
    id,
    lemma: word,
    display_form: word,
    meaning: null,
    translation: null,
    meanings: [{ text: `${word} (en)`, source: 'machine' }],
    example_occurrence_id: null,
    part_of_speech: 'NOUN',
    grammar_metadata: {},
    notes: null,
    deck_ids: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }
}

const NACHT = item('item-nacht', 'Nacht')
const STADT = item('item-stadt', 'Stadt')
const HUND = item('item-hund', 'Hund')

const SOURCES: VocabularySourcesResponse = {
  sources: [
    {
      article_id: 'song-1',
      kind: 'song',
      title: 'Nachtlicht',
      song: {
        title: 'Nachtlicht',
        primary_artist: 'Die Erfundenen',
        cover_url: 'https://images.genius.com/nachtlicht.jpg',
        cover_thumbnail_url: 'https://images.genius.com/nachtlicht-300.jpg',
      },
      saved_words_count: 2,
    },
    { article_id: 'text-1', kind: 'text', title: 'Mein Text', song: null, saved_words_count: 1 },
  ],
  artists: [{ name: 'Die Erfundenen', saved_words_count: 2 }],
}

function mockFetch() {
  return vi.fn((rawUrl: string) => {
    const url = new URL(rawUrl, 'http://localhost')
    if (url.pathname === '/api/v1/vocabulary/sources') {
      return Promise.resolve(new Response(JSON.stringify(SOURCES)))
    }
    if (url.pathname === '/api/v1/vocabulary') {
      const articleId = url.searchParams.get('article_id')
      const artist = url.searchParams.get('artist')
      let items = [NACHT, STADT, HUND]
      if (articleId === 'song-1' || artist?.toLowerCase() === 'die erfundenen') {
        items = [NACHT, STADT]
      } else if (articleId === 'text-1') {
        items = [HUND]
      }
      return Promise.resolve(
        new Response(JSON.stringify({ items, total: items.length, page: 1, page_size: 20 })),
      )
    }
    if (url.pathname === '/api/v1/decks') {
      return Promise.resolve(new Response(JSON.stringify({ items: [] })))
    }
    return Promise.resolve(new Response('{}', { status: 404 }))
  })
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.search}</output>
}

function setup(initialEntry = '/app/vocabulary') {
  const fetchMock = mockFetch()
  vi.stubGlobal('fetch', fetchMock)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route
            path="/app/vocabulary"
            element={
              <>
                <Vocabulary />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const listRequests = () =>
    fetchMock.mock.calls
      .map(([rawUrl]) => new URL(rawUrl as string, 'http://localhost'))
      .filter((url) => url.pathname === '/api/v1/vocabulary')
  return { fetchMock, listRequests }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('My vocabulary song and artist filters', () => {
  it('reads the song filter from the URL and shows a clearable chip', async () => {
    const { listRequests } = setup('/app/vocabulary?song=song-1')

    expect(await screen.findByText('Nacht')).toBeInTheDocument()
    expect(screen.queryByText('Hund')).not.toBeInTheDocument()
    expect(listRequests().at(-1)!.searchParams.get('article_id')).toBe('song-1')
    const chip = await screen.findByText(/Filtered by/)
    expect(chip).toHaveTextContent('Filtered by Nachtlicht')

    fireEvent.click(screen.getByRole('button', { name: 'Clear filter: Nachtlicht' }))

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(''))
    expect(await screen.findByText('Hund')).toBeInTheDocument()
    expect(listRequests().at(-1)!.searchParams.has('article_id')).toBe(false)
    expect(screen.queryByText(/Filtered by/)).not.toBeInTheDocument()
  })

  it('picks a song from a menu with covers and counts, and puts it in the URL', async () => {
    const { listRequests } = setup()
    await screen.findByText('Hund')

    fireEvent.click(screen.getByRole('button', { name: 'Filter by song' }))
    const menu = await screen.findByRole('menu', { name: 'Songs and texts' })
    const option = within(menu).getByRole('menuitemradio', { name: /Nachtlicht/ })
    expect(option).toHaveTextContent('Die Erfundenen · 2 words')
    expect(within(option).getByRole('img', { hidden: true })).toHaveAttribute(
      'src',
      'https://images.genius.com/nachtlicht-300.jpg',
    )
    expect(within(menu).getByRole('menuitemradio', { name: /Mein Text/ })).toHaveTextContent(
      'Text · 1 word',
    )

    fireEvent.click(option)

    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('?song=song-1'),
    )
    await waitFor(() => expect(screen.queryByText('Hund')).not.toBeInTheDocument())
    expect(listRequests().at(-1)!.searchParams.get('article_id')).toBe('song-1')
    expect(
      screen.getByRole('button', { name: 'Filter by song: Nachtlicht' }),
    ).toBeInTheDocument()
  })

  it('filters by artist through the URL, combined with the song filter', async () => {
    const { listRequests } = setup('/app/vocabulary?song=text-1')
    await screen.findByText('Hund')

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by artist' }), {
      target: { value: 'Die Erfundenen' },
    })

    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(
        '?song=text-1&artist=Die+Erfundenen',
      ),
    )
    const last = listRequests().at(-1)!
    expect(last.searchParams.get('artist')).toBe('Die Erfundenen')
    expect(last.searchParams.get('article_id')).toBe('text-1')
    expect(screen.getByRole('button', { name: 'Clear filter: Die Erfundenen' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Die Erfundenen (2)' })).toBeInTheDocument()
  })

  it('keeps a linked filter for a song that no longer has saved words', async () => {
    setup('/app/vocabulary?song=gone')

    expect(await screen.findByText(/Filtered by/)).toHaveTextContent(
      'Filtered by a removed song or text',
    )
  })
})
