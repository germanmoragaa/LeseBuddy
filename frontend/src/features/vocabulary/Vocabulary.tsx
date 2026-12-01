import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Library, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import { Button } from '../../components/Button'
import { Card } from '../../components/Card'
import { SongCover } from '../../components/SongCover'
import { getVocabularySources, listVocabulary } from '../../lib/api'
import { useAddItemsToDeck, useCreateDeck, useDecks } from '../decks/deckHooks'
import { ArtistFilter, FilterChip, SongFilterMenu } from './SourceFilters'
import { sourceTitle } from './vocabularyLinks'
import { VocabularyDetailDrawer } from './VocabularyDetailDrawer'

const POS_FILTER_OPTIONS = [
  { value: '', label: 'All word types' },
  { value: 'NOUN', label: 'Nouns' },
  { value: 'VERB', label: 'Verbs' },
  { value: 'ADJ', label: 'Adjectives' },
  { value: 'ADV', label: 'Adverbs' },
  { value: 'PHRASE', label: 'Expressions' },
]

const PAGE_SIZE = 20

// The empty state's call to action is a real link (it navigates), styled like the primary
// Button - same local-className pattern as Welcome.tsx.
const libraryLinkClassName =
  'inline-flex min-h-[42px] items-center justify-center gap-2 rounded-sm border border-transparent bg-brand px-4 text-[13px] font-bold text-white shadow-[0_5px_16px_rgb(36_76_59_/_0.15)] transition hover:-translate-y-px hover:bg-brand-dark focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action'

interface AddToDeckPanelProps {
  selectedIds: string[]
  onDone: () => void
}

// A one-shot bulk action, not a membership editor: each deck button immediately adds the
// whole selection to that deck (idempotent server-side) rather than reflecting any shared
// "already in this deck" state across a mixed selection.
function AddToDeckPanel({ selectedIds, onDone }: AddToDeckPanelProps) {
  const decksQuery = useDecks()
  const addItemsMutation = useAddItemsToDeck()
  const createDeckMutation = useCreateDeck()
  const [newDeckName, setNewDeckName] = useState('')

  function addToDeck(deckId: string) {
    addItemsMutation.mutate({ deckId, vocabularyItemIds: selectedIds })
  }

  function createAndAdd() {
    const trimmed = newDeckName.trim()
    if (!trimmed) return
    createDeckMutation.mutate(
      { name: trimmed },
      {
        onSuccess: (deck) => {
          addItemsMutation.mutate({ deckId: deck.id, vocabularyItemIds: selectedIds })
        },
      },
    )
    setNewDeckName('')
  }

  return (
    <div className="mb-4 rounded-md border border-line bg-white p-4">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-bold uppercase tracking-wide text-muted">
          Add {selectedIds.length} word{selectedIds.length === 1 ? '' : 's'} to a deck
        </span>
        <Button variant="ghost" onClick={onDone}>
          Done
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {(decksQuery.data?.items ?? []).map((deck) => (
          <Button key={deck.id} variant="secondary" onClick={() => addToDeck(deck.id)}>
            {deck.name}
          </Button>
        ))}
      </div>
      <div className="mt-2 flex gap-1.5">
        <input
          value={newDeckName}
          onChange={(event) => setNewDeckName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              createAndAdd()
            }
          }}
          placeholder="New deck name"
          aria-label="New deck name"
          className="min-w-0 flex-1 rounded-sm border border-line px-2.5 py-1.5 text-[12px] text-ink"
        />
        <Button
          variant="secondary"
          onClick={createAndAdd}
          disabled={createDeckMutation.isPending || !newDeckName.trim()}
        >
          Create &amp; add
        </Button>
      </div>
      {addItemsMutation.isSuccess && (
        <p className="mt-2 text-[11px] text-brand">Added.</p>
      )}
    </div>
  )
}

export function Vocabulary() {
  const [searchParams, setSearchParams] = useSearchParams()
  const selectedId = searchParams.get('item')
  // Song/artist filters live in the URL (?song=<article id>&artist=<name>) so a filtered
  // view survives a reload and can be linked to (Reader, library cards).
  const songFilter = searchParams.get('song') || null
  const artistFilter = searchParams.get('artist') || null

  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [pos, setPos] = useState('')
  const [deckId, setDeckId] = useState('')
  const [page, setPage] = useState(1)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [showAddToDeck, setShowAddToDeck] = useState(false)

  const decksQuery = useDecks()
  const selectedDeckSong =
    decksQuery.data?.items.find((deck) => deck.id === deckId)?.source_song ?? null

  // Debounce typed search input rather than hitting the DB on every keystroke.
  useEffect(() => {
    const timeout = setTimeout(() => {
      setSearch(searchInput)
      setPage(1)
      setSelectedIds(new Set())
      setShowAddToDeck(false)
    }, 300)
    return () => clearTimeout(timeout)
  }, [searchInput])

  const listQuery = useQuery({
    queryKey: ['vocabulary', search, pos, deckId, songFilter, artistFilter, page],
    queryFn: () =>
      listVocabulary({
        search: search || undefined,
        pos: pos || undefined,
        deckId: deckId || undefined,
        articleId: songFilter ?? undefined,
        artist: artistFilter ?? undefined,
        page,
        pageSize: PAGE_SIZE,
      }),
  })

  // Under ['vocabulary', ...] so every invalidation of the list refreshes the counts too.
  const sourcesQuery = useQuery({
    queryKey: ['vocabulary', 'sources'],
    queryFn: getVocabularySources,
  })
  const sources = sourcesQuery.data?.sources ?? []
  const artists = sourcesQuery.data?.artists ?? []
  const selectedSource = sources.find((source) => source.article_id === songFilter) ?? null

  const items = listQuery.data?.items ?? []
  const total = listQuery.data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const isUnfiltered = !search && !pos && !deckId && !songFilter && !artistFilter

  function setUrlFilter(key: 'song' | 'artist', value: string | null) {
    const next = new URLSearchParams(searchParams)
    if (value) next.set(key, value)
    else next.delete(key)
    setSearchParams(next)
    setPage(1)
    clearSelection()
  }

  function openDrawer(id: string) {
    const next = new URLSearchParams(searchParams)
    next.set('item', id)
    setSearchParams(next)
  }

  function closeDrawer() {
    const next = new URLSearchParams(searchParams)
    next.delete('item')
    setSearchParams(next)
  }

  function toggleSelected(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function clearSelection() {
    setSelectedIds(new Set())
    setShowAddToDeck(false)
  }

  return (
    <div>
      <header className="mb-7">
        <span className="block text-[11px] font-bold uppercase tracking-wide text-muted">
          Your collection
        </span>
        <h1 className="my-1.5 text-[33px] tracking-tight">My vocabulary</h1>
        <p className="m-0 text-[13px] text-muted">
          Your personal collection of German words and expressions.
        </p>
      </header>

      <div className="mb-4 flex min-h-[68px] flex-wrap items-center gap-2 rounded-md bg-brand px-5 py-3 text-[11px] text-[#c5d8ce]">
        <strong className="text-[26px] text-white">{total}</strong>
        <span>words and expressions</span>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        <label className="flex h-[42px] flex-1 basis-full items-center gap-2 rounded-sm border border-line bg-white px-2.5 text-muted sm:basis-auto">
          <Search size={17} aria-hidden="true" />
          <input
            placeholder="Search your vocabulary…"
            aria-label="Search your vocabulary"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            className="w-full border-0 bg-transparent text-xs text-ink outline-none"
          />
        </label>
        <select
          aria-label="Filter by word type"
          value={pos}
          onChange={(event) => {
            setPos(event.target.value)
            setPage(1)
            clearSelection()
          }}
          className="h-[42px] rounded-sm border border-line bg-white px-2.5 text-xs text-ink"
        >
          {POS_FILTER_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {/* A native <option> can't hold an image, so the selected song deck's cover sits
            next to the select instead; song decks get a "♪" in the list itself. */}
        {selectedDeckSong && (
          <span aria-hidden="true" className="self-center" data-testid="deck-filter-cover">
            <SongCover song={selectedDeckSong} size="card" />
          </span>
        )}
        <select
          aria-label="Filter by deck"
          value={deckId}
          onChange={(event) => {
            setDeckId(event.target.value)
            setPage(1)
            clearSelection()
          }}
          className="h-[42px] rounded-sm border border-line bg-white px-2.5 text-xs text-ink"
        >
          <option value="">All decks</option>
          {(decksQuery.data?.items ?? []).map((deck) => (
            <option key={deck.id} value={deck.id}>
              {deck.source_song ? `♪ ${deck.name}` : deck.name}
            </option>
          ))}
        </select>
        <SongFilterMenu
          sources={sources}
          value={songFilter}
          onChange={(articleId) => setUrlFilter('song', articleId)}
        />
        <ArtistFilter
          artists={artists}
          value={artistFilter}
          onChange={(artist) => setUrlFilter('artist', artist)}
        />
      </div>

      {(songFilter || artistFilter) && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {songFilter && (
            <FilterChip
              label={selectedSource ? sourceTitle(selectedSource) : 'a removed song or text'}
              coverSong={selectedSource ? selectedSource.song : undefined}
              onClear={() => setUrlFilter('song', null)}
            />
          )}
          {artistFilter && (
            <FilterChip label={artistFilter} onClear={() => setUrlFilter('artist', null)} />
          )}
        </div>
      )}

      {selectedIds.size > 0 && !showAddToDeck && (
        <div className="mb-4 flex items-center gap-3 rounded-md border border-line bg-white px-4 py-2.5">
          <span className="text-[11px] text-muted">{selectedIds.size} selected</span>
          <Button variant="secondary" onClick={() => setShowAddToDeck(true)}>
            Add to deck
          </Button>
          <Button variant="ghost" onClick={clearSelection}>
            Clear selection
          </Button>
        </div>
      )}
      {selectedIds.size > 0 && showAddToDeck && (
        <AddToDeckPanel selectedIds={Array.from(selectedIds)} onDone={clearSelection} />
      )}

      <Card className="overflow-hidden">
        <div className="hidden min-h-[42px] grid-cols-[1.15fr_1.7fr_.9fr] items-center gap-4 border-b border-line bg-[#f7f6f2] px-5 text-[9px] font-bold uppercase tracking-wide text-muted md:grid">
          <span>Word or expression</span>
          <span>Meaning</span>
          <span>Saved</span>
        </div>

        {listQuery.isPending && <p className="px-5 py-10 text-center text-sm text-muted">Loading…</p>}
        {listQuery.isError && (
          <p className="px-5 py-10 text-center text-sm text-danger" role="alert">
            Couldn't load your vocabulary.
          </p>
        )}

        {listQuery.data && items.length === 0 && isUnfiltered && (
          <div className="flex flex-col items-center gap-3 px-5 py-14 text-center">
            <p className="text-sm text-muted">
              You haven't saved any words yet. Read a text and tap a word to save it here.
            </p>
            <Link to="/app/reader" className={libraryLinkClassName}>
              <Library size={18} aria-hidden="true" /> Open your library
            </Link>
          </div>
        )}
        {listQuery.data && items.length === 0 && !isUnfiltered && (
          <p className="px-5 py-10 text-center text-sm text-muted">No words match your search.</p>
        )}

        {items.map((item) => (
          <div
            key={item.id}
            className="flex min-h-[72px] w-full items-center gap-3 border-b border-line px-5 py-3 last:border-b-0 hover:bg-[#fdfdfb]"
          >
            <input
              type="checkbox"
              aria-label={`Select ${item.display_form}`}
              checked={selectedIds.has(item.id)}
              onChange={() => toggleSelected(item.id)}
            />
            <button
              type="button"
              onClick={() => openDrawer(item.id)}
              className="grid min-w-0 flex-1 grid-cols-1 items-center gap-4 text-left md:grid-cols-[1.15fr_1.7fr_.9fr]"
            >
              <span>
                <strong className="block text-[13px]">{item.display_form}</strong>
                <small className="mt-1 block text-[9px] text-muted">{item.part_of_speech}</small>
              </span>
              <span>
                <strong className="block text-[11px]">
                  {item.meanings?.[0]?.text ?? item.meaning ?? item.translation ?? '—'}
                </strong>
              </span>
              <span className="hidden md:block">
                <small className="block text-[9px] text-muted">
                  {new Date(item.created_at).toLocaleDateString('en-GB', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}
                </small>
              </span>
            </button>
          </div>
        ))}
      </Card>

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-3">
          <Button
            variant="icon"
            aria-label="Previous page"
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            disabled={page <= 1}
          >
            <ChevronLeft size={18} aria-hidden="true" />
          </Button>
          <span className="text-[11px] text-muted">
            Page {page} of {totalPages}
          </span>
          <Button
            variant="icon"
            aria-label="Next page"
            onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
            disabled={page >= totalPages}
          >
            <ChevronRight size={18} aria-hidden="true" />
          </Button>
        </div>
      )}

      {selectedId && <VocabularyDetailDrawer itemId={selectedId} onClose={closeDrawer} />}
    </div>
  )
}
