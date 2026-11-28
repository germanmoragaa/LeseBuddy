import { CheckSquare, LayoutGrid, List, Search, X } from 'lucide-react'

import type { ArticleKindFilter, ArticleSort } from '../../../lib/api'
import type { LibraryView } from './libraryPrefs'

const KIND_OPTIONS: { value: ArticleKindFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'song', label: 'Songs' },
  { value: 'text', label: 'Texts' },
]

const SORT_OPTIONS: { value: ArticleSort; label: string }[] = [
  { value: 'recent', label: 'Recently opened' },
  { value: 'added', label: 'Recently added' },
  { value: 'title', label: 'Title' },
  { value: 'artist', label: 'Artist' },
]

const focusRing =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action'

function segmentClass(active: boolean) {
  return `min-h-[34px] rounded-[8px] px-3.5 text-[12px] font-bold transition ${focusRing} ${
    active ? 'bg-white text-brand shadow-sm' : 'text-muted hover:text-ink'
  }`
}

interface LibraryToolbarProps {
  kind: ArticleKindFilter
  onKindChange: (kind: ArticleKindFilter) => void
  search: string
  onSearchChange: (search: string) => void
  sort: ArticleSort
  onSortChange: (sort: ArticleSort) => void
  view: LibraryView
  onViewChange: (view: LibraryView) => void
  selectionMode: boolean
  onSelectionModeChange: (on: boolean) => void
}

export function LibraryToolbar(props: LibraryToolbarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <div role="group" aria-label="Show" className="flex gap-1 rounded-sm bg-[#efeee9] p-1">
        {KIND_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={props.kind === option.value}
            onClick={() => props.onKindChange(option.value)}
            className={segmentClass(props.kind === option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>

      <label className="relative min-w-[180px] flex-1">
        <span className="sr-only">Search your library</span>
        <Search
          size={15}
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
        />
        <input
          type="search"
          value={props.search}
          onChange={(event) => props.onSearchChange(event.target.value)}
          placeholder="Search titles and artists"
          className={`min-h-[42px] w-full rounded-sm border border-line bg-white pl-9 pr-9 text-[13px] text-ink placeholder:text-muted [&::-webkit-search-cancel-button]:hidden ${focusRing}`}
        />
        {props.search && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => props.onSearchChange('')}
            className={`absolute right-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full text-muted hover:bg-black/5 ${focusRing}`}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </label>

      <label className="flex items-center gap-2 text-[12px] font-semibold text-muted">
        Sort
        <select
          value={props.sort}
          onChange={(event) => props.onSortChange(event.target.value as ArticleSort)}
          className={`min-h-[42px] rounded-sm border border-line bg-white px-2.5 text-[12px] font-semibold text-ink ${focusRing}`}
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      <div role="group" aria-label="View" className="flex gap-1 rounded-sm bg-[#efeee9] p-1">
        <button
          type="button"
          aria-label="Grid view"
          aria-pressed={props.view === 'grid'}
          onClick={() => props.onViewChange('grid')}
          className={segmentClass(props.view === 'grid')}
        >
          <LayoutGrid size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="List view"
          aria-pressed={props.view === 'list'}
          onClick={() => props.onViewChange('list')}
          className={segmentClass(props.view === 'list')}
        >
          <List size={15} aria-hidden="true" />
        </button>
      </div>

      <button
        type="button"
        aria-pressed={props.selectionMode}
        onClick={() => props.onSelectionModeChange(!props.selectionMode)}
        className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-sm border px-3.5 text-[12px] font-bold transition ${focusRing} ${
          props.selectionMode
            ? 'border-brand bg-brand text-white'
            : 'border-line bg-white text-ink hover:bg-[#fdfdfa]'
        }`}
      >
        <CheckSquare size={15} aria-hidden="true" />
        {props.selectionMode ? 'Done' : 'Select'}
      </button>
    </div>
  )
}
