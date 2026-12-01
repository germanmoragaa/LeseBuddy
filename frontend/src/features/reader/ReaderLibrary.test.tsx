import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ArticleListItem } from '../../types/article'
import { LIBRARY_VIEW_STORAGE_KEY } from './library/libraryPrefs'
import { ReaderLibrary } from './ReaderLibrary'

// Invented songs and texts only (ADR 0006).
const SONG: ArticleListItem = {
  id: 'song-1',
  kind: 'song',
  title: 'Nachtlicht',
  source_url: null,
  language: 'de',
  created_at: '2026-01-03T00:00:00Z',
  updated_at: '2026-01-03T00:00:00Z',
  word_count: 120,
  excerpt: "Ich lauf' durch die Nacht / Und die Stadt ist noch wach",
  last_opened_at: '2026-01-05T00:00:00Z',
  saved_words_count: 3,
  song: {
    title: 'Nachtlicht',
    primary_artist: 'Die Erfundenen',
    album: 'Lieder aus Papier',
    release_date: '2021-05-14',
    release_date_display: 'May 14, 2021',
    cover_url: 'https://images.example.test/nachtlicht-1000x1000.jpg',
    cover_thumbnail_url: 'https://images.example.test/nachtlicht-300x300.jpg',
    genius_url: 'https://genius.example.test/die-erfundenen-nachtlicht',
  },
}

const TEXT_FIRST: ArticleListItem = {
  id: 'article-first',
  kind: 'text',
  title: 'First text',
  source_url: null,
  language: 'de',
  created_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  word_count: 120,
  excerpt: 'Ein kurzer Auszug aus dem ersten Text...',
  last_opened_at: null,
  saved_words_count: 1,
  song: null,
}

const TEXT_SECOND: ArticleListItem = {
  ...TEXT_FIRST,
  id: 'article-second',
  title: 'Second text',
  created_at: '2026-01-01T00:00:00Z',
  saved_words_count: 0,
}

const ALL = [SONG, TEXT_FIRST, TEXT_SECOND]

function jsonResponse(body: unknown, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), { status })
}

interface MockOptions {
  items?: ArticleListItem[]
  failList?: boolean
}

// A small in-memory backend: filters by kind and q like the real API, records every list
// request's query string, and applies PATCH/DELETE/bulk-delete to its own copy.
function mockFetch(options: MockOptions = {}) {
  const items = (options.items ?? ALL).map((item) => ({ ...item }))
  const listRequests: URLSearchParams[] = []

  const fetchMock = vi.fn((rawUrl: string, init?: RequestInit) => {
    const url = new URL(rawUrl, 'http://localhost')
    const path = url.pathname
    const method = init?.method ?? 'GET'

    if (path === '/api/v1/articles' && method === 'GET') {
      listRequests.push(url.searchParams)
      if (options.failList) return Promise.resolve(jsonResponse({ detail: 'error' }, 500))
      const kind = url.searchParams.get('kind')
      const q = url.searchParams.get('q')?.toLowerCase()
      const matching = items.filter(
        (item) =>
          (!kind || item.kind === kind) &&
          (!q ||
            [item.title, item.song?.title, item.song?.primary_artist].some((value) =>
              value?.toLowerCase().includes(q),
            )),
      )
      const page = Number(url.searchParams.get('page') ?? '1')
      const pageSize = Number(url.searchParams.get('page_size') ?? '20')
      const start = (page - 1) * pageSize
      return Promise.resolve(
        jsonResponse({
          items: matching.slice(start, start + pageSize),
          total: matching.length,
          page,
          page_size: pageSize,
          counts: {
            song: items.filter((item) => item.kind === 'song').length,
            text: items.filter((item) => item.kind === 'text').length,
          },
        }),
      )
    }

    if (path === '/api/v1/articles/bulk-delete' && method === 'POST') {
      const ids: string[] = JSON.parse(String(init?.body)).ids
      const before = items.length
      for (const id of ids) {
        const index = items.findIndex((item) => item.id === id)
        if (index !== -1) items.splice(index, 1)
      }
      return Promise.resolve(jsonResponse({ deleted: before - items.length }))
    }

    const detailMatch = path.match(/^\/api\/v1\/articles\/(.+)$/)
    if (detailMatch && method === 'PATCH') {
      const item = items.find((candidate) => candidate.id === detailMatch[1])
      if (!item) return Promise.resolve(jsonResponse({ detail: 'Not found' }, 404))
      Object.assign(item, JSON.parse(String(init?.body)))
      return Promise.resolve(jsonResponse(item))
    }
    if (detailMatch && method === 'DELETE') {
      const index = items.findIndex((candidate) => candidate.id === detailMatch[1])
      if (index !== -1) items.splice(index, 1)
      return Promise.resolve(jsonResponse(null, 204))
    }

    return Promise.reject(new Error(`Unexpected fetch: ${method} ${rawUrl}`))
  })
  return { fetchMock, listRequests }
}

function setup(options: MockOptions = {}) {
  const mock = mockFetch(options)
  vi.stubGlobal('fetch', mock.fetchMock)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/app/reader']}>
        <Routes>
          <Route path="/app/reader" element={<ReaderLibrary />} />
          <Route path="/app/reader/new" element={<div>Add text</div>} />
          <Route path="/app/reader/:articleId" element={<div>Article view</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return mock
}

function lastListParams(listRequests: URLSearchParams[]) {
  return listRequests[listRequests.length - 1]
}

function calls(fetchMock: ReturnType<typeof vi.fn>, method: string, pathPart: string) {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).includes(pathPart) &&
      ((init as RequestInit | undefined)?.method ?? 'GET') === method,
  )
}

async function openMenuItem(title: string, item: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name: `Actions for ${title}` }))
  fireEvent.click(await screen.findByRole('menuitem', { name: item }))
}

describe('ReaderLibrary', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  describe('listing', () => {
    it('shows a grid of linked cards, the library counts, and asks for the recent sort', async () => {
      const { listRequests } = setup()

      const songLink = await screen.findByRole('link', { name: 'Nachtlicht by Die Erfundenen' })
      expect(songLink).toHaveAttribute('href', '/app/reader/song-1')
      expect(screen.getByRole('link', { name: 'First text' })).toBeInTheDocument()
      expect(screen.getByText('1 song · 2 texts')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Grid view' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      expect(within(songLink).getByText('Die Erfundenen · 2021')).toBeInTheDocument()
      // The chip is its own link to My vocabulary filtered by this song (a sibling of the
      // card's link, never inside it).
      const chipLink = screen.getByRole('link', {
        name: '3 words saved from Nachtlicht: show in My vocabulary',
      })
      expect(chipLink).toHaveAttribute('href', '/app/vocabulary?song=song-1')
      expect(chipLink).toHaveTextContent('3 words saved')
      expect(songLink.contains(chipLink)).toBe(false)
      // Reading progress was removed from the library.
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
      expect(within(songLink).getByRole('img')).toHaveAttribute(
        'src',
        SONG.song!.cover_thumbnail_url,
      )
      expect(lastListParams(listRequests).get('sort')).toBe('recent')
    })

    it('never nests interactive elements inside an item link', async () => {
      setup()
      await screen.findByRole('link', { name: 'First text' })

      for (const link of screen.getAllByRole('link')) {
        expect(link.querySelectorAll('a, button, input, select, textarea')).toHaveLength(0)
      }
    })

    it('opens an article when its card is clicked', async () => {
      setup()

      fireEvent.click(await screen.findByRole('link', { name: 'First text' }))

      expect(await screen.findByText('Article view')).toBeInTheDocument()
    })

    it('shows an error state with a retry action', async () => {
      setup({ failList: true })

      expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't load/i)
      expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument()
    })

    it('paginates when there are more items than fit on one page', async () => {
      const many = Array.from({ length: 25 }, (_, index) => ({
        ...TEXT_FIRST,
        id: `article-${index}`,
        title: `Text ${index}`,
      }))
      const { listRequests } = setup({ items: many })

      expect(await screen.findByText('Page 1 of 2')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Next page' }))

      expect(await screen.findByRole('link', { name: 'Text 24' })).toBeInTheDocument()
      expect(lastListParams(listRequests).get('page')).toBe('2')
    })
  })

  describe('deleting', () => {
    // Regression guard: deleting from the library must stay reachable for every item.
    it('offers Delete in every item menu', async () => {
      setup()
      await screen.findByRole('link', { name: 'First text' })

      for (const title of ['Nachtlicht', 'First text', 'Second text']) {
        fireEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }))
        expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument()
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
      }
    })

    it('deletes from the menu after confirming, refetches the list and confirms with a toast', async () => {
      const { fetchMock, listRequests } = setup()
      await screen.findByRole('link', { name: 'First text' })

      await openMenuItem('Nachtlicht', 'Delete')
      const dialog = await screen.findByRole('dialog', { name: 'Delete “Nachtlicht”?' })
      expect(dialog).toHaveTextContent('The 3 words you saved from it stay in your vocabulary.')
      const requestsBefore = listRequests.length
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

      expect(await screen.findByRole('status')).toHaveTextContent('Deleted “Nachtlicht”.')
      await waitFor(() => {
        expect(screen.queryByRole('link', { name: /Nachtlicht/ })).not.toBeInTheDocument()
      })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(calls(fetchMock, 'DELETE', '/articles/song-1')).toHaveLength(1)
      // The cached list was invalidated and fetched again.
      expect(listRequests.length).toBeGreaterThan(requestsBefore)
      expect(await screen.findByText('0 songs · 2 texts')).toBeInTheDocument()
    })

    it('keeps the item when the confirmation is cancelled', async () => {
      const { fetchMock } = setup()
      await screen.findByRole('link', { name: 'First text' })

      await openMenuItem('First text', 'Delete')
      fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'First text' })).toBeInTheDocument()
      expect(calls(fetchMock, 'DELETE', '/articles/')).toHaveLength(0)
    })

    it('says nothing is lost when no words were saved', async () => {
      setup()
      await screen.findByRole('link', { name: 'Second text' })

      await openMenuItem('Second text', 'Delete')

      expect(await screen.findByRole('dialog')).toHaveTextContent("This can't be undone.")
    })

    it('deletes several items at once in selection mode', async () => {
      const { fetchMock } = setup()
      await screen.findByRole('link', { name: 'First text' })

      fireEvent.click(screen.getByRole('button', { name: 'Select' }))
      // In selection mode the items are checkbox labels, not links.
      expect(screen.queryByRole('link', { name: 'First text' })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Nachtlicht' }))
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select First text' }))
      fireEvent.click(screen.getByRole('button', { name: 'Delete selected (2)' }))

      const dialog = await screen.findByRole('dialog', { name: 'Delete 2 items?' })
      expect(dialog).toHaveTextContent('The 4 words you saved from them stay in your vocabulary.')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

      expect(await screen.findByRole('status')).toHaveTextContent('Deleted 2 items.')
      const [bulkCall] = calls(fetchMock, 'POST', '/articles/bulk-delete')
      expect(JSON.parse(String((bulkCall[1] as RequestInit).body))).toEqual({
        ids: ['song-1', 'article-first'],
      })
      expect(await screen.findByRole('link', { name: 'Second text' })).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: 'First text' })).not.toBeInTheDocument()
    })

    it('disables bulk delete until something is selected', async () => {
      setup()
      await screen.findByRole('link', { name: 'First text' })

      fireEvent.click(screen.getByRole('button', { name: 'Select' }))

      expect(screen.getByRole('button', { name: 'Delete selected (0)' })).toBeDisabled()
      fireEvent.click(screen.getByRole('button', { name: 'Select all on this page' }))
      expect(screen.getByRole('button', { name: 'Delete selected (3)' })).toBeEnabled()
    })
  })

  describe('item menu', () => {
    it('is keyboard operable and returns focus to its button', async () => {
      setup()
      const button = await screen.findByRole('button', { name: 'Actions for First text' })

      fireEvent.keyDown(button, { key: 'ArrowDown' })
      const items = await screen.findAllByRole('menuitem')
      await waitFor(() => expect(items[0]).toHaveFocus())
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' })
      expect(items[1]).toHaveFocus()
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })

      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      expect(button).toHaveFocus()
    })

    it('links to Genius for songs only', async () => {
      setup()
      await screen.findByRole('link', { name: 'First text' })

      fireEvent.click(screen.getByRole('button', { name: 'Actions for Nachtlicht' }))
      expect(screen.getByRole('menuitem', { name: 'Open on Genius' })).toHaveAttribute(
        'href',
        SONG.song!.genius_url,
      )
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })

      fireEvent.click(screen.getByRole('button', { name: 'Actions for First text' }))
      expect(screen.queryByRole('menuitem', { name: 'Open on Genius' })).not.toBeInTheDocument()
    })

    it('renames an item', async () => {
      setup()
      await screen.findByRole('link', { name: 'First text' })

      await openMenuItem('First text', 'Rename')
      const input = await screen.findByLabelText('Title')
      fireEvent.change(input, { target: { value: 'Umbenannt' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))

      expect(await screen.findByRole('link', { name: 'Umbenannt' })).toBeInTheDocument()
    })

    it('opens the item from the menu', async () => {
      setup()
      await screen.findByRole('link', { name: 'First text' })

      await openMenuItem('First text', 'Open')

      expect(await screen.findByText('Article view')).toBeInTheDocument()
    })
  })

  describe('toolbar', () => {
    it('sends the kind filter, the debounced search and the sort to the API', async () => {
      const { listRequests } = setup()
      await screen.findByRole('link', { name: 'First text' })

      fireEvent.click(screen.getByRole('button', { name: 'Songs' }))
      await waitFor(() => expect(lastListParams(listRequests).get('kind')).toBe('song'))
      await waitFor(() =>
        expect(screen.queryByRole('link', { name: 'First text' })).not.toBeInTheDocument(),
      )

      fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'title' } })
      await waitFor(() => expect(lastListParams(listRequests).get('sort')).toBe('title'))

      fireEvent.change(screen.getByRole('searchbox', { name: 'Search your library' }), {
        target: { value: '  erfunden ' },
      })
      await waitFor(() => expect(lastListParams(listRequests).get('q')).toBe('erfunden'))
      expect(lastListParams(listRequests).get('kind')).toBe('song')
      expect(lastListParams(listRequests).get('sort')).toBe('title')
    })

    it('toggles between grid and list and remembers the choice', async () => {
      setup()
      await screen.findByRole('link', { name: 'First text' })

      fireEvent.click(screen.getByRole('button', { name: 'List view' }))

      expect(screen.getByRole('button', { name: 'List view' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      // List rows show the excerpt and use the small thumbnail.
      expect(
        screen.getAllByText('Ein kurzer Auszug aus dem ersten Text...').length,
      ).toBeGreaterThan(0)
      expect(localStorage.getItem(LIBRARY_VIEW_STORAGE_KEY)).toBe('list')
    })

    it('starts in the remembered view', async () => {
      localStorage.setItem(LIBRARY_VIEW_STORAGE_KEY, 'list')
      setup()

      await screen.findByRole('link', { name: 'First text' })
      expect(screen.getByRole('button', { name: 'List view' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
    })

    it('still works when storage is unavailable', async () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('blocked')
      })
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('blocked')
      })
      setup()
      await screen.findByRole('link', { name: 'First text' })

      fireEvent.click(screen.getByRole('button', { name: 'List view' }))

      expect(screen.getByRole('button', { name: 'List view' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
    })
  })

  describe('empty states', () => {
    it('shows an empty library with both ways to add something', async () => {
      setup({ items: [] })

      expect(await screen.findByText('Your library is empty')).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: /Add song/ }).length).toBe(2)
      expect(screen.getAllByRole('button', { name: /Paste a text/ }).length).toBe(2)
    })

    it('shows a per-filter empty state', async () => {
      setup({ items: [TEXT_FIRST] })
      await screen.findByRole('link', { name: 'First text' })

      fireEvent.click(screen.getByRole('button', { name: 'Songs' }))

      expect(await screen.findByText('No songs yet')).toBeInTheDocument()
    })

    it('shows no-results for a search, with a way to clear it', async () => {
      setup()
      await screen.findByRole('link', { name: 'First text' })

      fireEvent.change(screen.getByRole('searchbox', { name: 'Search your library' }), {
        target: { value: 'zzz' },
      })

      expect(await screen.findByText('No results for “zzz”')).toBeInTheDocument()
      fireEvent.click(screen.getAllByRole('button', { name: 'Clear search' }).at(-1)!)
      expect(await screen.findByRole('link', { name: 'First text' })).toBeInTheDocument()
      expect(screen.getByRole('searchbox', { name: 'Search your library' })).toHaveValue('')
    })
  })
})
