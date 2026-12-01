import { useQuery } from '@tanstack/react-query'
import { ArrowRight, X } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { Link } from 'react-router'

import { Badge } from '../../components/Badge'
import { Button } from '../../components/Button'
import { listVocabulary } from '../../lib/api'
import type { ArticleKind } from '../../types/article'
import type { VocabularyOccurrenceSummary } from '../../types/vocabulary'
import { useDecks } from '../decks/deckHooks'
import { vocabularyForArticlePath } from '../vocabulary/vocabularyLinks'

import { savedWordsButtonLabel } from './readerLabels'

// The API's page-size cap; anything past it is one click away in My vocabulary.
const PANEL_PAGE_SIZE = 100

interface SavedWordsPanelProps {
  articleId: string
  kind: ArticleKind
  // The article's saved occurrences (the Reader's highlight query): orders the list by
  // where each word first appears in the text.
  occurrences: VocabularyOccurrenceSummary[]
  onJump: (vocabularyItemId: string) => void
  onClose: () => void
}

/**
 * The words saved from this article: word, first meaning and deck chips. Clicking one
 * scrolls the text to its line and highlights it. A non-modal side panel (no backdrop), so
 * the highlighted line stays visible next to it.
 */
export function SavedWordsPanel({
  articleId,
  kind,
  occurrences,
  onJump,
  onClose,
}: SavedWordsPanelProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  // Under ['vocabulary', ...]: anything that invalidates the vocabulary list refreshes this.
  const itemsQuery = useQuery({
    queryKey: ['vocabulary', 'article', articleId],
    queryFn: () => listVocabulary({ articleId, pageSize: PANEL_PAGE_SIZE }),
  })
  const decksQuery = useDecks()
  const deckNames = useMemo(
    () => new Map((decksQuery.data?.items ?? []).map((deck) => [deck.id, deck.name])),
    [decksQuery.data],
  )

  const firstOffset = useMemo(() => {
    const offsets = new Map<string, number>()
    for (const occurrence of occurrences) {
      const current = offsets.get(occurrence.vocabulary_item_id)
      if (current === undefined || occurrence.start_offset < current) {
        offsets.set(occurrence.vocabulary_item_id, occurrence.start_offset)
      }
    }
    return offsets
  }, [occurrences])

  const items = useMemo(
    () =>
      [...(itemsQuery.data?.items ?? [])].sort(
        (a, b) =>
          (firstOffset.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
          (firstOffset.get(b.id) ?? Number.MAX_SAFE_INTEGER),
      ),
    [itemsQuery.data, firstOffset],
  )
  const total = itemsQuery.data?.total ?? 0

  useEffect(() => {
    closeButtonRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const title = savedWordsButtonLabel(kind)

  return (
    <aside
      aria-label={title}
      className="fixed inset-x-0 bottom-0 z-40 flex max-h-[45dvh] flex-col rounded-t-2xl border-t border-line bg-white shadow-[0_-20px_60px_rgb(25_40_31_/_0.14)] sm:inset-y-0 sm:left-auto sm:right-0 sm:bottom-auto sm:h-dvh sm:max-h-none sm:w-full sm:max-w-[360px] sm:rounded-t-none sm:border-t-0 sm:border-l sm:shadow-[-20px_0_60px_rgb(25_40_31_/_0.14)]"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 pt-5 pb-3">
        <div className="min-w-0">
          <span className="text-[10px] font-extrabold uppercase tracking-wide text-action">
            Saved words
          </span>
          <h2 className="mt-1 truncate text-[18px] tracking-tight">{title}</h2>
        </div>
        <Button ref={closeButtonRef} variant="icon" aria-label={`Close ${title}`} onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2">
        {itemsQuery.isPending && <p className="px-2 py-6 text-sm text-muted">Loading…</p>}
        {itemsQuery.isError && (
          <p className="px-2 py-6 text-sm text-danger" role="alert">
            Couldn't load the saved words.
          </p>
        )}
        {itemsQuery.data && items.length === 0 && (
          <p className="px-2 py-6 text-sm text-muted">
            No saved words yet. Tap a word in the text to save it.
          </p>
        )}
        <ul className="m-0 list-none p-0">
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => onJump(item.id)}
                disabled={!firstOffset.has(item.id)}
                className="block w-full rounded-[8px] px-2.5 py-2.5 text-left outline-none hover:bg-surface-mint focus-visible:bg-surface-mint disabled:opacity-60"
              >
                <strong className="block text-[13px] text-ink">{item.display_form}</strong>
                <span className="block text-[11px] text-muted">
                  {item.meanings?.[0]?.text ?? item.meaning ?? item.translation ?? '—'}
                </span>
                {item.deck_ids.length > 0 && (
                  <span className="mt-1.5 flex flex-wrap gap-1">
                    {item.deck_ids.map((deckId) =>
                      deckNames.has(deckId) ? (
                        <Badge key={deckId} tone="lavender">
                          {deckNames.get(deckId)}
                        </Badge>
                      ) : null,
                    )}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {total > items.length && (
          <p className="px-2.5 pt-1 text-[11px] text-muted">
            Showing {items.length} of {total}.
          </p>
        )}
      </div>

      <div className="shrink-0 border-t border-line px-5 py-3">
        <Link
          to={vocabularyForArticlePath(articleId)}
          className="inline-flex items-center gap-1.5 rounded-sm text-[12px] font-bold text-action hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
        >
          Open in My vocabulary <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
    </aside>
  )
}
