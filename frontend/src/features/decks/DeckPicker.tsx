import { useState } from 'react'
import type { ReactNode } from 'react'

import { Button } from '../../components/Button'
import { SongCover } from '../../components/SongCover'
import type { Deck } from '../../types/deck'

interface DeckPickerProps {
  decks: Deck[]
  selectedDeckIds: string[]
  onToggle: (deckId: string) => void
  onCreateDeck: (name: string) => void
  isCreating?: boolean
  disabled?: boolean
  // The open song's own deck: listed first and labeled "This song".
  songDeckId?: string | null
  // Rendered above the list, e.g. WordDetailPanel's one-click song deck suggestion.
  suggestion?: ReactNode
}

// Shared between WordDetailPanel's save flow and Vocabulary's bulk "Add to deck" action - a
// checkbox list of existing decks plus an inline "New deck" field, so creating a deck never
// requires leaving whichever flow the user is already in.
export function DeckPicker({
  decks,
  selectedDeckIds,
  onToggle,
  onCreateDeck,
  isCreating = false,
  disabled = false,
  songDeckId = null,
  suggestion,
}: DeckPickerProps) {
  const [newDeckName, setNewDeckName] = useState('')

  function handleCreate() {
    const trimmed = newDeckName.trim()
    if (!trimmed) return
    onCreateDeck(trimmed)
    setNewDeckName('')
  }

  const songDeck = songDeckId ? decks.find((deck) => deck.id === songDeckId) : undefined
  const orderedDecks = songDeck
    ? [songDeck, ...decks.filter((deck) => deck.id !== songDeck.id)]
    : decks

  return (
    <div>
      {suggestion}
      {orderedDecks.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {orderedDecks.map((deck) => (
            <li key={deck.id}>
              <label className="flex items-center gap-2 text-[12px] text-ink">
                <input
                  type="checkbox"
                  checked={selectedDeckIds.includes(deck.id)}
                  onChange={() => onToggle(deck.id)}
                  disabled={disabled}
                />
                {deck.source_song && (
                  // Decorative here: the deck name next to it already says which song.
                  <span aria-hidden="true" className="shrink-0">
                    <SongCover song={deck.source_song} size="card" />
                  </span>
                )}
                <span className="min-w-0 truncate">{deck.name}</span>
                {/* The space keeps the checkbox's accessible name "<deck> This song". */}
                {deck.id === songDeck?.id && ' '}
                {deck.id === songDeck?.id && (
                  <span className="shrink-0 rounded-full bg-surface-mint px-2 py-0.5 text-[10px] font-bold text-brand">
                    This song
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex gap-1.5">
        <input
          value={newDeckName}
          onChange={(event) => setNewDeckName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              handleCreate()
            }
          }}
          placeholder="New deck name"
          aria-label="New deck name"
          className="min-w-0 flex-1 rounded-sm border border-line px-2.5 py-1.5 text-[12px] text-ink"
        />
        <Button
          variant="secondary"
          onClick={handleCreate}
          disabled={isCreating || !newDeckName.trim()}
        >
          Add
        </Button>
      </div>
    </div>
  )
}
