import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, ClipboardPaste, Music, Trash2 } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useNavigate } from 'react-router'

import { Button } from '../../components/Button'
import { Dialog } from '../../components/Dialog'
import { Toast } from '../../components/Toast'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import {
  type ArticleKindFilter,
  type ArticleSort,
  bulkDeleteArticles,
  deleteArticle,
  listArticles,
  updateArticle,
} from '../../lib/api'
import type { ArticleListItem } from '../../types/article'
import { LibraryCard, LibraryList, LibraryRow, LibrarySkeleton } from './library/LibraryItems'
import { LibraryToolbar } from './library/LibraryToolbar'
import { countsSummary, itemTitle, keepsWordsSentence } from './library/libraryFormat'
import { type LibraryView, readLibraryView, writeLibraryView } from './library/libraryPrefs'

const PAGE_SIZE = 20
const SEARCH_DEBOUNCE_MS = 300

// The Button variants have no destructive style; a local class string instead of a
// className override (see CLAUDE.md's design-system notes).
const dangerButton =
  'inline-flex min-h-[42px] items-center justify-center gap-2 rounded-sm border border-transparent bg-danger px-4 text-[13px] font-bold text-white transition hover:-translate-y-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger disabled:pointer-events-none disabled:opacity-50'

export function ReaderLibrary() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [kind, setKind] = useState<ArticleKindFilter>('all')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<ArticleSort>('recent')
  const [view, setView] = useState<LibraryView>(readLibraryView)
  const [page, setPage] = useState(1)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [pendingDelete, setPendingDelete] = useState<ArticleListItem[] | null>(null)
  const [renaming, setRenaming] = useState<ArticleListItem | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const dismissToast = useCallback(() => setToast(null), [])

  const q = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS)

  const listQuery = useQuery({
    queryKey: ['articles', 'library', { page, sort, kind, q }],
    queryFn: () => listArticles({ page, pageSize: PAGE_SIZE, sort, kind, q }),
    // Keep showing the previous results while a new filter/search loads.
    placeholderData: keepPreviousData,
  })

  const items = listQuery.data?.items ?? []
  const total = listQuery.data?.total ?? 0
  const counts = listQuery.data?.counts
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  // Any change to what's listed starts again from page 1 with nothing selected.
  function resetListing() {
    setPage(1)
    setSelected(new Set())
  }

  const deleteMutation = useMutation({
    mutationFn: async (articles: ArticleListItem[]) => {
      if (articles.length === 1) {
        await deleteArticle(articles[0].id)
        return 1
      }
      return (await bulkDeleteArticles(articles.map((article) => article.id))).deleted
    },
    onSuccess: (deleted, articles) => {
      for (const article of articles) {
        queryClient.removeQueries({ queryKey: ['article', article.id] })
      }
      // Lists (library, dashboard) and the vocabulary drawer's occurrences change.
      queryClient.invalidateQueries({ queryKey: ['articles'] })
      queryClient.invalidateQueries({ queryKey: ['vocabulary'] })
      queryClient.invalidateQueries({ queryKey: ['vocabulary-item'] })
      setSelected(new Set())
      setSelectionMode(false)
      setPendingDelete(null)
      if (articles.length === items.length && page > 1) setPage(page - 1)
      setToast(
        articles.length === 1
          ? `Deleted “${itemTitle(articles[0])}”.`
          : `Deleted ${deleted} ${deleted === 1 ? 'item' : 'items'}.`,
      )
    },
  })

  const renameMutation = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => updateArticle(id, { title }),
    onSuccess: (article) => {
      queryClient.invalidateQueries({ queryKey: ['articles'] })
      queryClient.invalidateQueries({ queryKey: ['article', article.id] })
      setRenaming(null)
      setToast('Renamed.')
    },
  })

  function changeView(next: LibraryView) {
    setView(next)
    writeLibraryView(next)
  }

  function toggleSelected(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectedItems = items.filter((article) => selected.has(article.id))
  const allOnPageSelected = items.length > 0 && selectedItems.length === items.length

  const itemCallbacks = (article: ArticleListItem) => ({
    article,
    selectionMode,
    selected: selected.has(article.id),
    onToggleSelected: () => toggleSelected(article.id),
    onOpen: () => navigate(`/app/reader/${article.id}`),
    onRename: () => {
      renameMutation.reset()
      setRenaming(article)
    },
    onDelete: () => {
      deleteMutation.reset()
      setPendingDelete([article])
    },
  })

  const addSong = () => navigate('/app/reader/new')
  const pasteText = () => navigate('/app/reader/new#paste')

  return (
    <div>
      <div className="mb-6 flex flex-col items-start justify-between gap-5 sm:flex-row sm:items-end">
        <div>
          <span className="block text-[11px] font-bold uppercase tracking-wide text-muted">
            Reader
          </span>
          <h1 className="my-1.5 text-[33px] tracking-tight">Your library</h1>
          <p className="m-0 min-h-[20px] text-[13px] text-muted">
            {counts ? countsSummary(counts) : ' '}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={pasteText}>
            <ClipboardPaste size={17} aria-hidden="true" /> Paste a text
          </Button>
          <Button onClick={addSong}>
            <Music size={17} aria-hidden="true" /> Add song
          </Button>
        </div>
      </div>

      <LibraryToolbar
        kind={kind}
        onKindChange={(next) => {
          setKind(next)
          resetListing()
        }}
        search={search}
        onSearchChange={(next) => {
          setSearch(next)
          resetListing()
        }}
        sort={sort}
        onSortChange={(next) => {
          setSort(next)
          resetListing()
        }}
        view={view}
        onViewChange={changeView}
        selectionMode={selectionMode}
        onSelectionModeChange={(on) => {
          setSelectionMode(on)
          setSelected(new Set())
        }}
      />

      {selectionMode && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-md bg-surface-mint px-4 py-2.5">
          <span className="text-[12px] font-bold text-brand" aria-live="polite">
            {selected.size} selected
          </span>
          <Button
            variant="ghost"
            className="min-h-[34px] px-3 text-[12px]"
            disabled={items.length === 0}
            onClick={() =>
              setSelected(
                allOnPageSelected ? new Set() : new Set(items.map((article) => article.id)),
              )
            }
          >
            {allOnPageSelected ? 'Clear selection' : 'Select all on this page'}
          </Button>
          <button
            type="button"
            className={`${dangerButton} ml-auto`}
            disabled={selectedItems.length === 0}
            onClick={() => {
              deleteMutation.reset()
              setPendingDelete(selectedItems)
            }}
          >
            <Trash2 size={15} aria-hidden="true" /> Delete selected ({selectedItems.length})
          </button>
        </div>
      )}

      <div className="mt-5">
        {listQuery.isPending && <LibrarySkeleton view={view} />}

        {listQuery.isError && (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-line bg-white px-5 py-12 text-center">
            <p className="text-sm text-danger" role="alert">
              Couldn't load your library.
            </p>
            <Button variant="secondary" onClick={() => listQuery.refetch()}>
              Try again
            </Button>
          </div>
        )}

        {listQuery.data && items.length === 0 && (
          <EmptyState
            q={q}
            kind={kind}
            onClearSearch={() => {
              setSearch('')
              resetListing()
            }}
            onAddSong={addSong}
            onPasteText={pasteText}
          />
        )}

        {items.length > 0 && (
          <LibraryList view={view}>
            {items.map((article) =>
              view === 'grid' ? (
                <LibraryCard key={article.id} {...itemCallbacks(article)} />
              ) : (
                <LibraryRow key={article.id} {...itemCallbacks(article)} />
              ),
            )}
          </LibraryList>
        )}
      </div>

      {totalPages > 1 && (
        <div className="mt-5 flex items-center justify-center gap-3">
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

      {pendingDelete && (
        <DeleteDialog
          articles={pendingDelete}
          isPending={deleteMutation.isPending}
          isError={deleteMutation.isError}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => deleteMutation.mutate(pendingDelete)}
        />
      )}

      {renaming && (
        <RenameDialog
          article={renaming}
          isPending={renameMutation.isPending}
          isError={renameMutation.isError}
          onCancel={() => setRenaming(null)}
          onSave={(title) => renameMutation.mutate({ id: renaming.id, title })}
        />
      )}

      {toast && <Toast message={toast} onDismiss={dismissToast} />}
    </div>
  )
}

function EmptyState({
  q,
  kind,
  onClearSearch,
  onAddSong,
  onPasteText,
}: {
  q: string
  kind: ArticleKindFilter
  onClearSearch: () => void
  onAddSong: () => void
  onPasteText: () => void
}) {
  let title = 'Your library is empty'
  let body = 'Add a German song with its lyrics, or paste any German text to start reading.'
  let actions = (
    <>
      <Button variant="secondary" onClick={onPasteText}>
        Paste a text
      </Button>
      <Button onClick={onAddSong}>Add song</Button>
    </>
  )
  if (q) {
    title = `No results for “${q}”`
    body = 'Try a different title or artist.'
    actions = (
      <Button variant="secondary" onClick={onClearSearch}>
        Clear search
      </Button>
    )
  } else if (kind === 'song') {
    title = 'No songs yet'
    body = 'Search for a German song and paste its lyrics to read along.'
    actions = <Button onClick={onAddSong}>Add song</Button>
  } else if (kind === 'text') {
    title = 'No texts yet'
    body = 'Paste an article, a story or any German text you want to read.'
    actions = <Button onClick={onPasteText}>Paste a text</Button>
  }

  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-line bg-white px-5 py-14 text-center">
      <h2 className="m-0 text-[18px] tracking-tight">{title}</h2>
      <p className="m-0 max-w-[380px] text-[13px] text-muted">{body}</p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">{actions}</div>
    </div>
  )
}

function DeleteDialog({
  articles,
  isPending,
  isError,
  onCancel,
  onConfirm,
}: {
  articles: ArticleListItem[]
  isPending: boolean
  isError: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const single = articles.length === 1
  const savedWords = articles.reduce((sum, article) => sum + (article.saved_words_count ?? 0), 0)
  const title = single ? `Delete “${itemTitle(articles[0])}”?` : `Delete ${articles.length} items?`

  return (
    <Dialog
      title={title}
      onClose={onCancel}
      actions={
        <>
          <Button variant="secondary" onClick={onCancel} data-autofocus>
            Cancel
          </Button>
          <button type="button" className={dangerButton} onClick={onConfirm} disabled={isPending}>
            {isPending ? 'Deleting…' : 'Delete'}
          </button>
        </>
      }
    >
      <p className="m-0">{keepsWordsSentence(savedWords, !single)}</p>
      {isError && (
        <p className="m-0 mt-2 text-danger" role="alert">
          Couldn't delete. Please try again.
        </p>
      )}
    </Dialog>
  )
}

function RenameDialog({
  article,
  isPending,
  isError,
  onCancel,
  onSave,
}: {
  article: ArticleListItem
  isPending: boolean
  isError: boolean
  onCancel: () => void
  onSave: (title: string) => void
}) {
  const [title, setTitle] = useState(itemTitle(article))
  const trimmed = title.trim()

  return (
    <Dialog
      title="Rename"
      onClose={onCancel}
      actions={
        <>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" form="rename-article" disabled={trimmed.length === 0 || isPending}>
            {isPending ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <form
        id="rename-article"
        onSubmit={(event) => {
          event.preventDefault()
          if (trimmed) onSave(trimmed)
        }}
      >
        <label className="block text-[12px] font-semibold text-ink" htmlFor="rename-article-title">
          Title
        </label>
        <input
          id="rename-article-title"
          data-autofocus
          value={title}
          maxLength={255}
          onChange={(event) => setTitle(event.target.value)}
          className="mt-1.5 w-full rounded-sm border border-line px-3 py-2 text-[13px] text-ink outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
        />
      </form>
      {isError && (
        <p className="m-0 mt-2 text-danger" role="alert">
          Couldn't rename. Please try again.
        </p>
      )}
    </Dialog>
  )
}
