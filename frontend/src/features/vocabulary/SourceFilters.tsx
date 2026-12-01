import { Check, ChevronDown, X } from 'lucide-react'
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react'

import { SongCover } from '../../components/SongCover'
import type {
  VocabularyArtist,
  VocabularySource,
  VocabularySourceSong,
} from '../../types/vocabulary'

import { sourceTitle } from './vocabularyLinks'

function wordsLabel(count: number): string {
  return `${count} ${count === 1 ? 'word' : 'words'}`
}

const triggerClass =
  'flex h-[42px] max-w-full items-center gap-2 rounded-sm border border-line bg-white px-2.5 text-xs text-ink outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action'

const optionClass =
  'flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[12px] outline-none hover:bg-surface-mint focus-visible:bg-surface-mint'

interface SongFilterMenuProps {
  sources: VocabularySource[]
  // The selected article id, or null for "all".
  value: string | null
  onChange: (articleId: string | null) => void
}

/**
 * The "Song" filter: a menu button (a native <option> can't show a cover) whose items are
 * the songs and texts the user saved words from, with their cover and word count. Arrow
 * keys move, Escape closes and returns focus, a click outside closes it.
 */
export function SongFilterMenu({ sources, value, onChange }: SongFilterMenuProps) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const selected = sources.find((source) => source.article_id === value) ?? null

  const items = () =>
    Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])

  useEffect(() => {
    if (!open) return
    const all = items()
    const checked = all.find((item) => item.getAttribute('aria-checked') === 'true')
    ;(checked ?? all[0])?.focus()
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function choose(articleId: string | null) {
    setOpen(false)
    buttonRef.current?.focus()
    onChange(articleId)
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const all = items()
    const index = all.indexOf(document.activeElement as HTMLElement)
    const focusAt = (next: number) => all[(next + all.length) % all.length]?.focus()
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusAt(index + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusAt(index - 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      buttonRef.current?.focus()
    } else if (event.key === 'Tab') {
      setOpen(false)
    }
  }

  return (
    <div className="relative max-w-full">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={selected ? `Filter by song: ${sourceTitle(selected)}` : 'Filter by song'}
        onClick={() => setOpen((current) => !current)}
        className={triggerClass}
      >
        {selected && <SongCover song={selected.song} size="card" />}
        <span className="truncate">{selected ? sourceTitle(selected) : 'All songs & texts'}</span>
        <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-muted" />
      </button>
      {open && (
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label="Songs and texts"
          onKeyDown={onMenuKeyDown}
          className="absolute left-0 top-full z-30 mt-1 max-h-[340px] w-[300px] max-w-[calc(100vw-32px)] overflow-y-auto rounded-md border border-line bg-white p-1 shadow-card"
        >
          <button
            type="button"
            role="menuitemradio"
            aria-checked={value === null}
            onClick={() => choose(null)}
            className={optionClass}
          >
            <span className="flex-1 font-semibold">All songs &amp; texts</span>
            {value === null && <Check size={14} aria-hidden="true" className="text-brand" />}
          </button>
          {sources.length === 0 && (
            <p className="px-2.5 py-2 text-[11px] text-muted">No saved words yet.</p>
          )}
          {sources.map((source) => {
            const checked = source.article_id === value
            return (
              <button
                key={source.article_id}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                onClick={() => choose(source.article_id)}
                className={optionClass}
              >
                <SongCover song={source.song} size="card" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-ink">
                    {sourceTitle(source)}
                  </span>
                  <span className="block truncate text-[10px] text-muted">
                    {source.song ? source.song.primary_artist : 'Text'} ·{' '}
                    {wordsLabel(source.saved_words_count)}
                  </span>
                </span>
                {checked && <Check size={14} aria-hidden="true" className="text-brand" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

interface ArtistFilterProps {
  artists: VocabularyArtist[]
  value: string | null
  onChange: (artist: string | null) => void
}

export function ArtistFilter({ artists, value, onChange }: ArtistFilterProps) {
  // A linked artist the sources list doesn't know (e.g. its songs were deleted) still shows
  // as selected rather than silently reading as "All artists".
  const known = artists.some((artist) => artist.name.toLowerCase() === value?.toLowerCase())
  const selectValue =
    artists.find((artist) => artist.name.toLowerCase() === value?.toLowerCase())?.name ??
    value ??
    ''
  return (
    <select
      aria-label="Filter by artist"
      value={selectValue}
      onChange={(event) => onChange(event.target.value || null)}
      className="h-[42px] max-w-full rounded-sm border border-line bg-white px-2.5 text-xs text-ink"
    >
      <option value="">All artists</option>
      {value && !known && <option value={value}>{value}</option>}
      {artists.map((artist) => (
        <option key={artist.name} value={artist.name}>
          {artist.name} ({artist.saved_words_count})
        </option>
      ))}
    </select>
  )
}

interface FilterChipProps {
  label: string
  // A song's cover; null draws a text's tile; undefined (artist chips) draws none.
  coverSong?: VocabularySourceSong | null
  onClear: () => void
}

// "Filtered by <song>": always visible while a song/artist filter is active, so a linked
// view never looks like the whole collection.
export function FilterChip({ label, coverSong, onClear }: FilterChipProps) {
  return (
    <span className="inline-flex max-w-full items-center gap-2 rounded-full border border-line bg-surface-mint py-1 pl-1.5 pr-1 text-[11px] text-brand">
      {coverSong !== undefined && <SongCover song={coverSong} size="card" />}
      <span className="truncate">
        Filtered by <strong>{label}</strong>
      </span>
      <button
        type="button"
        onClick={onClear}
        aria-label={`Clear filter: ${label}`}
        className="grid h-6 w-6 shrink-0 place-items-center rounded-full outline-none hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-action"
      >
        <X size={13} aria-hidden="true" />
      </button>
    </span>
  )
}
