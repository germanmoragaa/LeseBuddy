import { Play } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { Badge } from '../../../components/Badge'
import { SongCover } from '../../../components/SongCover'
import type { ArticleListItem } from '../../../types/article'
import { vocabularyForArticlePath } from '../../vocabulary/vocabularyLinks'
import { ItemActionsMenu } from './ItemActionsMenu'
import { activityLabel, itemLabel, itemSubtitle, itemTitle, savedWordsLabel } from './libraryFormat'

export interface LibraryItemProps {
  article: ArticleListItem
  selectionMode: boolean
  selected: boolean
  onToggleSelected: () => void
  onOpen: () => void
  onRename: () => void
  onDelete: () => void
}

// 2 columns on phones, 3-5 on wider screens.
const GRID_CLASS = 'grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5'

const focusRing =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action'

// Revealed on hover where hovering exists; always visible on touch screens. Focus (or an
// open menu) reveals it too, so keyboard users always see what they're on.
const revealOnHover =
  '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity'

/**
 * The item's main surface. Outside selection mode it's a link to the reader (with an
 * accessible name); in selection mode it's the label of the item's checkbox. Either way the
 * actions menu and the checkbox are siblings, never nested inside it.
 */
function ItemSurface({
  article,
  selectionMode,
  checkboxId,
  className,
  children,
}: {
  article: ArticleListItem
  selectionMode: boolean
  checkboxId: string
  className: string
  children: ReactNode
}) {
  if (selectionMode) {
    return (
      <label htmlFor={checkboxId} className={`${className} cursor-pointer`}>
        {children}
      </label>
    )
  }
  return (
    <Link to={`/app/reader/${article.id}`} aria-label={itemLabel(article)} className={className}>
      {children}
    </Link>
  )
}

function SelectCheckbox({
  id,
  article,
  selected,
  onToggle,
  className,
}: {
  id: string
  article: ArticleListItem
  selected: boolean
  onToggle: () => void
  className: string
}) {
  return (
    <input
      id={id}
      type="checkbox"
      checked={selected}
      onChange={onToggle}
      aria-label={`Select ${itemTitle(article)}`}
      className={`h-5 w-5 cursor-pointer accent-brand ${focusRing} ${className}`}
    />
  )
}

/**
 * "N words saved". Outside selection mode it links to My vocabulary filtered by this item,
 * so it's rendered as a sibling of the item's own link (never nested inside it); in
 * selection mode it's a plain badge inside the checkbox label.
 */
function SavedWords({
  article,
  asLink,
  className = '',
}: {
  article: ArticleListItem
  asLink: boolean
  className?: string
}) {
  const count = article.saved_words_count
  if (!count) return null
  if (!asLink) return <Badge tone="yellow">{savedWordsLabel(count)}</Badge>
  return (
    <Link
      to={vocabularyForArticlePath(article.id)}
      aria-label={`${savedWordsLabel(count)} from ${itemTitle(article)}: show in My vocabulary`}
      className={`relative z-10 inline-flex rounded-[6px] ${focusRing} hover:brightness-95 ${className}`}
    >
      <Badge tone="yellow">{savedWordsLabel(count)}</Badge>
    </Link>
  )
}

export function LibraryCard(props: LibraryItemProps) {
  const { article, selectionMode, selected } = props
  const checkboxId = `library-select-${article.id}`
  // Outside selection mode the chip is a link of its own: it sits under the item's link
  // (a sibling, overlaid on the card's bottom row) instead of inside it.
  const chipAsLink = !selectionMode && !!article.saved_words_count

  return (
    <li className="group relative">
      <ItemSurface
        article={article}
        selectionMode={selectionMode}
        checkboxId={checkboxId}
        className={`block rounded-md p-2 transition hover:bg-white hover:shadow-card ${focusRing} ${
          selected ? 'bg-surface-mint' : ''
        }`}
      >
        <div className="relative">
          <SongCover song={article.song} size="grid" />
          {!selectionMode && (
            <span
              aria-hidden="true"
              className={`absolute bottom-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-full bg-brand px-3 py-1.5 text-[11px] font-bold text-white shadow-card ${revealOnHover}`}
            >
              <Play size={12} className="fill-accent text-accent" /> Continue
            </span>
          )}
        </div>
        <div className="px-0.5 pb-1 pt-2.5">
          <strong className="block truncate text-[13px] text-ink">{itemTitle(article)}</strong>
          <span className="mt-0.5 block truncate text-[11px] text-muted">
            {itemSubtitle(article)}
          </span>
          {/* One line (the activity label truncates), so the chip link drawn over the
              placeholder below always lands exactly on it. */}
          <span className="mt-2 flex items-center gap-x-2">
            {chipAsLink ? (
              <span aria-hidden="true" className="invisible shrink-0">
                <Badge tone="yellow">{savedWordsLabel(article.saved_words_count!)}</Badge>
              </span>
            ) : (
              <SavedWords article={article} asLink={false} />
            )}
            <span className="min-w-0 truncate text-[10px] text-muted">
              {activityLabel(article)}
            </span>
          </span>
        </div>
      </ItemSurface>
      {chipAsLink && (
        <SavedWords article={article} asLink className="absolute bottom-3 left-2.5" />
      )}

      {selectionMode ? (
        <SelectCheckbox
          id={checkboxId}
          article={article}
          selected={selected}
          onToggle={props.onToggleSelected}
          className="absolute left-4 top-4"
        />
      ) : (
        <div
          className={`absolute right-4 top-4 has-[[aria-expanded=true]]:opacity-100 ${revealOnHover}`}
        >
          <ItemActionsMenu
            title={itemTitle(article)}
            geniusUrl={article.song?.genius_url ?? null}
            onOpen={props.onOpen}
            onRename={props.onRename}
            onDelete={props.onDelete}
          />
        </div>
      )}
    </li>
  )
}

export function LibraryRow(props: LibraryItemProps) {
  const { article, selectionMode, selected } = props
  const checkboxId = `library-select-${article.id}`

  return (
    <li className="relative flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0 sm:px-5">
      {selectionMode && (
        <SelectCheckbox
          id={checkboxId}
          article={article}
          selected={selected}
          onToggle={props.onToggleSelected}
          className="shrink-0"
        />
      )}
      <ItemSurface
        article={article}
        selectionMode={selectionMode}
        checkboxId={checkboxId}
        className={`grid min-w-0 flex-1 grid-cols-[40px_minmax(0,1fr)] items-center gap-3 rounded-sm md:grid-cols-[40px_minmax(0,1.6fr)_minmax(0,1fr)_120px] ${focusRing}`}
      >
        <SongCover song={article.song} size="list" />
        <span className="min-w-0">
          <strong className="block truncate text-[13px] text-ink">{itemTitle(article)}</strong>
          <span className="block truncate text-[11px] text-muted">{itemSubtitle(article)}</span>
          {article.excerpt && (
            <span className="mt-0.5 block truncate text-[11px] text-muted md:hidden">
              {article.excerpt}
            </span>
          )}
        </span>
        <span className="hidden min-w-0 md:block">
          {article.excerpt && (
            <span className="block truncate text-[11px] text-muted">{article.excerpt}</span>
          )}
        </span>
        <span className="hidden flex-col items-end gap-1 md:flex">
          {selectionMode && <SavedWords article={article} asLink={false} />}
          <span className="text-[10px] text-muted">{activityLabel(article)}</span>
        </span>
      </ItemSurface>
      {!selectionMode && (
        <SavedWords article={article} asLink className="hidden shrink-0 md:inline-flex" />
      )}
      {!selectionMode && (
        <ItemActionsMenu
          title={itemTitle(article)}
          geniusUrl={article.song?.genius_url ?? null}
          onOpen={props.onOpen}
          onRename={props.onRename}
          onDelete={props.onDelete}
          className="shrink-0"
        />
      )}
    </li>
  )
}

export function LibrarySkeleton({ view }: { view: 'grid' | 'list' }) {
  const placeholders = Array.from({ length: view === 'grid' ? 10 : 6 }, (_, index) => index)
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">Loading your library…</span>
      {view === 'grid' ? (
        <ul aria-hidden="true" className={GRID_CLASS}>
          {placeholders.map((index) => (
            <li key={index} className="p-2">
              <div className="aspect-square w-full animate-pulse rounded-md bg-line" />
              <div className="mt-3 h-3 w-3/4 animate-pulse rounded bg-line" />
              <div className="mt-2 h-2.5 w-1/2 animate-pulse rounded bg-line" />
            </li>
          ))}
        </ul>
      ) : (
        <ul aria-hidden="true">
          {placeholders.map((index) => (
            <li key={index} className="flex items-center gap-3 border-b border-line px-5 py-3">
              <div className="h-10 w-10 animate-pulse rounded-sm bg-line" />
              <div className="flex-1">
                <div className="h-3 w-1/3 animate-pulse rounded bg-line" />
                <div className="mt-2 h-2.5 w-1/2 animate-pulse rounded bg-line" />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function LibraryList({ view, children }: { view: 'grid' | 'list'; children: ReactNode }) {
  return view === 'grid' ? (
    <ul className={GRID_CLASS}>{children}</ul>
  ) : (
    <ul className="overflow-hidden rounded-lg border border-line bg-white shadow-card">
      {children}
    </ul>
  )
}
