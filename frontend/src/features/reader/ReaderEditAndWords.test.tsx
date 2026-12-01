import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Token } from '../../types/analysis'
import type { ArticleTextImpact } from '../../types/article'
import { Reader } from './Reader'

// Invented lyric-style lines only (CLAUDE.md).
const ARTICLE_ID = 'song-1'
const LYRICS = 'Ich lauf durch die Nacht\nDie Stadt ist wach'
const EDITED = 'Ich lauf durch die Nacht\nDie Stadt ist noch wach'
// Microseconds and an offset: must be sent back exactly as received.
const UPDATED_AT = '2026-03-04T05:06:07.123456Z'

function token(text: string, start: number, whitespace = ' '): Token {
  return {
    text,
    start,
    end: start + text.length,
    whitespace_after: whitespace,
    is_punct: false,
    is_space: false,
    lemma: text,
    pos: 'NOUN',
    morph: {},
  }
}

const TOKENS: Token[] = [
  token('Ich', 0),
  token('lauf', 4),
  token('durch', 9),
  token('die', 15),
  token('Nacht', 19, '\n'),
  token('Die', 25),
  token('Stadt', 29),
  token('ist', 35),
  token('wach', 39, ''),
]

const STADT_ITEM = {
  id: 'item-stadt',
  lemma: 'Stadt',
  display_form: 'Stadt',
  meaning: null,
  translation: null,
  meanings: [{ text: 'city', source: 'machine' }],
  example_occurrence_id: null,
  part_of_speech: 'NOUN',
  grammar_metadata: {},
  notes: null,
  deck_ids: ['deck-1'],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

interface Options {
  kind?: 'song' | 'text'
  geniusLinked?: boolean
  impact?: ArticleTextImpact
  patchStatus?: number
}

function mockFetch(options: Options = {}) {
  const kind = options.kind ?? 'song'
  let text = LYRICS
  let updatedAt = UPDATED_AT
  const article = () => ({
    id: ARTICLE_ID,
    kind,
    title: kind === 'song' ? 'Nachtlicht' : 'Mein Text',
    source_url: null,
    language: 'de',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: updatedAt,
    word_count: 9,
    excerpt: null,
    last_opened_at: null,
    original_text: text,
    song_deck_id: null,
    song:
      kind === 'song'
        ? {
            title: 'Nachtlicht',
            primary_artist: 'Die Erfundenen',
            album: null,
            release_date: null,
            release_date_display: null,
            cover_url: null,
            cover_thumbnail_url: null,
            genius_url: null,
            genius_linked: options.geniusLinked ?? true,
          }
        : null,
  })
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }))

  return vi.fn((rawUrl: string, init?: RequestInit) => {
    const url = new URL(rawUrl, 'http://localhost')
    const path = url.pathname
    const method = init?.method ?? 'GET'
    if (path === `/api/v1/articles/${ARTICLE_ID}` && method === 'GET') return json(article())
    if (path === `/api/v1/articles/${ARTICLE_ID}/open`) return json(article())
    if (path === `/api/v1/articles/${ARTICLE_ID}/analysis`) {
      return json({
        analysis_version: 2,
        difficulty_estimate: null,
        tokens: TOKENS,
        sentences: [
          { start: 0, end: 24 },
          { start: 25, end: 43 },
        ],
        separable_verbs: [],
      })
    }
    if (path === `/api/v1/articles/${ARTICLE_ID}/vocabulary-occurrences`) {
      return json([
        {
          start_offset: 29,
          end_offset: 34,
          vocabulary_item_id: 'item-stadt',
          total_occurrences: 1,
          review_count: 0,
        },
      ])
    }
    if (path === '/api/v1/vocabulary' && method === 'GET') {
      return json({ items: [STADT_ITEM], total: 1, page: 1, page_size: 100 })
    }
    if (path === '/api/v1/decks') {
      return json({
        items: [
          {
            id: 'deck-1',
            name: 'Nachtlicht deck',
            description: null,
            total_count: 1,
            due_count: 0,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
      })
    }
    if (path === `/api/v1/articles/${ARTICLE_ID}/text/preview`) {
      return json(options.impact ?? { kept: 0, moved: 1, lost: [], context_changed: 1 })
    }
    if (path === `/api/v1/articles/${ARTICLE_ID}/text` && method === 'PATCH') {
      if (options.patchStatus === 409) {
        return json(
          {
            detail: {
              code: 'article_text_conflict',
              message: 'This text changed elsewhere. Reload to edit the latest version.',
            },
          },
          409,
        )
      }
      const body = JSON.parse(init!.body as string)
      text = body.text
      updatedAt = '2026-03-04T05:07:00.000001Z'
      return json(article())
    }
    return json({}, 404)
  })
}

let scrollIntoView: ReturnType<typeof vi.fn>

beforeEach(() => {
  scrollIntoView = vi.fn()
  Element.prototype.scrollIntoView = scrollIntoView as unknown as Element['scrollIntoView']
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  // jsdom has no scrollIntoView of its own.
  delete (Element.prototype as Partial<Element>).scrollIntoView
})

function setup(options: Options = {}) {
  const fetchMock = mockFetch(options)
  vi.stubGlobal('fetch', fetchMock)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/app/reader/${ARTICLE_ID}`]}>
        <Routes>
          <Route path="/app/reader/:articleId" element={<Reader />} />
          <Route path="/app/reader" element={<p>Library page</p>} />
          <Route path="/app/vocabulary" element={<p>Vocabulary page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const calls = (path: string, method = 'GET') =>
    fetchMock.mock.calls.filter(
      ([rawUrl, init]) =>
        new URL(rawUrl as string, 'http://localhost').pathname === path &&
        ((init as RequestInit | undefined)?.method ?? 'GET') === method,
    )
  return { fetchMock, calls }
}

async function openEditor(label = 'Edit lyrics') {
  fireEvent.click(await screen.findByRole('button', { name: label }))
  return screen.findByLabelText(label === 'Edit lyrics' ? 'Lyrics' : 'Text')
}

describe('Reader: words from this song', () => {
  it('lists the saved words with meaning and decks, and jumps to a word line', async () => {
    setup()
    await screen.findByRole('button', { name: 'Stadt' })

    const toggle = screen.getByRole('button', { name: /Words from this song/ })
    expect(toggle).toHaveTextContent('1')
    fireEvent.click(toggle)

    const panel = await screen.findByRole('complementary', { name: 'Words from this song' })
    const word = await within(panel).findByRole('button', { name: /Stadt/ })
    expect(word).toHaveTextContent('city')
    expect(await within(panel).findByText('Nachtlicht deck')).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: /Open in My vocabulary/ })).toHaveAttribute(
      'href',
      `/app/vocabulary?song=${ARTICLE_ID}`,
    )

    fireEvent.click(word)

    // The whole second lyric line is highlighted, the first one isn't.
    const stadt = screen.getByRole('button', { name: 'Stadt' })
    expect(stadt.parentElement).toHaveAttribute('data-highlighted', 'true')
    expect(screen.getByRole('button', { name: 'wach' }).parentElement).toHaveAttribute(
      'data-highlighted',
      'true',
    )
    expect(screen.getByRole('button', { name: 'Nacht' }).parentElement).not.toHaveAttribute(
      'data-highlighted',
    )
    expect(scrollIntoView).toHaveBeenCalled()
  })

  it('labels the controls for a text', async () => {
    setup({ kind: 'text' })

    expect(await screen.findByRole('button', { name: /Words from this text/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit text' })).toBeInTheDocument()
  })
})

describe('Reader: editing the lyrics', () => {
  it('saves directly when no saved word is lost, sending updated_at verbatim', async () => {
    const { calls } = setup()
    await screen.findByRole('button', { name: 'Stadt' })
    const occurrencesBefore = calls(`/api/v1/articles/${ARTICLE_ID}/vocabulary-occurrences`).length
    const analysisBefore = calls(`/api/v1/articles/${ARTICLE_ID}/analysis`).length

    const textarea = await openEditor()
    expect(screen.getByText('2 lines')).toBeInTheDocument()
    expect(screen.getByText(/removed automatically when you save/)).toBeInTheDocument()
    fireEvent.change(textarea, { target: { value: EDITED } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await screen.findByText('Changes saved.')
    const [preview] = calls(`/api/v1/articles/${ARTICLE_ID}/text/preview`, 'POST')
    const [patch] = calls(`/api/v1/articles/${ARTICLE_ID}/text`, 'PATCH')
    expect(JSON.parse((preview[1] as RequestInit).body as string)).toEqual({
      text: EDITED,
      expected_updated_at: UPDATED_AT,
    })
    expect(JSON.parse((patch[1] as RequestInit).body as string).expected_updated_at).toBe(
      UPDATED_AT,
    )
    // Back in the Reader, with highlights and analysis refetched for the new offsets.
    expect(screen.queryByLabelText('Lyrics')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(
        calls(`/api/v1/articles/${ARTICLE_ID}/vocabulary-occurrences`).length,
      ).toBeGreaterThan(occurrencesBefore),
    )
    expect(calls(`/api/v1/articles/${ARTICLE_ID}/analysis`).length).toBeGreaterThan(
      analysisBefore,
    )
  })

  it('lists the words that would be lost and saves only after confirming', async () => {
    const { calls } = setup({
      impact: {
        kept: 0,
        moved: 0,
        lost: [{ word: 'Stadt', line: 'Die Stadt ist wach' }],
        context_changed: 0,
      },
    })
    const textarea = await openEditor()
    fireEvent.change(textarea, { target: { value: 'Ich lauf durch die Nacht' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    const dialog = await screen.findByRole('dialog', { name: '1 saved word will be removed' })
    expect(within(dialog).getByText('Stadt')).toBeInTheDocument()
    expect(within(dialog).getByText('Die Stadt ist wach')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(calls(`/api/v1/articles/${ARTICLE_ID}/text`, 'PATCH')).toHaveLength(0)
    expect(screen.getByLabelText('Lyrics')).toHaveValue('Ich lauf durch die Nacht')

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save anyway' }),
    )

    await screen.findByText('Changes saved.')
    expect(calls(`/api/v1/articles/${ARTICLE_ID}/text`, 'PATCH')).toHaveLength(1)
  })

  it('shows the reload message on a 409', async () => {
    setup({ patchStatus: 409 })
    const textarea = await openEditor()
    fireEvent.change(textarea, { target: { value: EDITED } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(
      'This text changed elsewhere. Reload to edit the latest version.',
    )
    expect(within(alert).getByRole('button', { name: 'Reload' })).toBeInTheDocument()
  })

  it('guards unsaved changes on in-app navigation and on unload', async () => {
    setup()
    const textarea = await openEditor()
    fireEvent.change(textarea, { target: { value: EDITED } })

    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /Back to library/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Discard your changes?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(screen.getByLabelText('Lyrics')).toHaveValue(EDITED)

    fireEvent.click(screen.getByRole('button', { name: /Back to library/ }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard' }),
    )
    expect(await screen.findByText('Library page')).toBeInTheDocument()
  })

  it('leaves without asking when nothing changed', async () => {
    setup()
    await openEditor()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(await screen.findByRole('button', { name: 'Edit lyrics' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('lets a manually entered song change its title and artist, never a Genius one', async () => {
    const { calls } = setup({ geniusLinked: false })
    await openEditor()

    fireEvent.change(screen.getByLabelText('Artist'), { target: { value: 'Die Ausgedachten' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await screen.findByText('Changes saved.')
    const [patch] = calls(`/api/v1/articles/${ARTICLE_ID}/text`, 'PATCH')
    expect(JSON.parse((patch[1] as RequestInit).body as string)).toMatchObject({
      title: 'Nachtlicht',
      artist: 'Die Ausgedachten',
    })
  })

  it('has no metadata fields for a Genius song', async () => {
    setup({ geniusLinked: true })
    await openEditor()

    expect(screen.queryByLabelText('Artist')).not.toBeInTheDocument()
  })
})
