import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Pencil, RefreshCw, X } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'

import { Button } from '../../components/Button'
import {
  deleteVocabularyItem,
  getVocabularyItem,
  patchVocabularyItem,
  patchVocabularyOccurrence,
  retryOccurrenceTranslation,
} from '../../lib/api'
import type { Meaning, VocabularyItemDetail, VocabularyOccurrence } from '../../types/vocabulary'
import { useAddItemsToDeck, useDecks, useRemoveItemFromDeck } from '../decks/deckHooks'
import { displayMeanings, effectiveExampleId } from './displayMeanings'
import { MeaningsEditor } from './MeaningsEditor'

interface VocabularyDetailDrawerProps {
  itemId: string
  onClose: () => void
}

// spaCy UPOS values that can carry a plural (backend review_service.NOUN_POS).
const NOUN_PARTS_OF_SPEECH = new Set(['NOUN', 'PROPN'])

const dangerButtonClassName =
  'inline-flex min-h-[42px] items-center justify-center gap-2 rounded-sm border border-line bg-white px-4 text-[13px] font-bold text-danger transition hover:-translate-y-px hover:bg-danger/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action disabled:pointer-events-none disabled:opacity-50'

// Occurrence offsets are absolute into the article's text, not relative to the stored
// context line — so exact-offset highlighting isn't available here. A case-insensitive
// substring match against the saved display form is a reasonable approximation for drawing
// attention to the word within its line.
function highlightSentence(sentence: string, term: string) {
  const index = sentence.toLowerCase().indexOf(term.toLowerCase())
  if (index === -1) return sentence
  return (
    <>
      {sentence.slice(0, index)}
      <mark className="rounded-[2px] bg-accent-soft px-0.5">
        {sentence.slice(index, index + term.length)}
      </mark>
      {sentence.slice(index + term.length)}
    </>
  )
}

interface OccurrenceRowProps {
  occurrence: VocabularyOccurrence
  term: string
  isExample: boolean
  onChooseExample: () => void
  onChanged: () => void
}

function OccurrenceRow({
  occurrence,
  term,
  isExample,
  onChooseExample,
  onChanged,
}: OccurrenceRowProps) {
  const navigate = useNavigate()
  const [isEditing, setIsEditing] = useState(false)
  const [draft, setDraft] = useState('')

  const saveMutation = useMutation({
    mutationFn: () =>
      patchVocabularyOccurrence(occurrence.id, { context_translation: draft.trim() || null }),
    onSuccess: () => {
      setIsEditing(false)
      onChanged()
    },
  })
  const retryMutation = useMutation({
    mutationFn: () => retryOccurrenceTranslation(occurrence.id),
    onSuccess: onChanged,
  })

  const line = occurrence.context_line ?? occurrence.context_sentence

  return (
    <div className="border-b border-line py-4 last:border-b-0">
      <p className="text-[11px] leading-relaxed text-ink">{highlightSentence(line, term)}</p>

      {isEditing ? (
        <div className="mt-2 flex flex-col gap-1.5">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-label="Example translation"
            rows={2}
            className="rounded-sm border border-line px-2.5 py-2 text-[11px]"
          />
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => saveMutation.mutate()}
              disabled={saveMutation.isPending}
            >
              {saveMutation.isPending ? 'Saving…' : 'Save translation'}
            </Button>
            <Button variant="ghost" onClick={() => setIsEditing(false)}>
              Cancel
            </Button>
          </div>
          {saveMutation.isError && (
            <p className="text-[11px] text-danger" role="alert">
              Couldn't save the translation.
            </p>
          )}
        </div>
      ) : (
        <div className="mt-1 flex items-start gap-1.5">
          <p className="m-0 flex-1 text-[11px] italic text-muted">
            {occurrence.context_translation ?? 'No translation yet.'}
          </p>
          <button
            type="button"
            aria-label="Edit example translation"
            onClick={() => {
              setDraft(occurrence.context_translation ?? '')
              setIsEditing(true)
            }}
            className="text-muted"
          >
            <Pencil size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {occurrence.needs_translation && !isEditing && (
        <div className="mt-1.5">
          <button
            type="button"
            onClick={() => retryMutation.mutate()}
            disabled={retryMutation.isPending}
            className="inline-flex items-center gap-1.5 text-[11px] font-bold text-action"
          >
            <RefreshCw size={13} aria-hidden="true" />
            {retryMutation.isPending ? 'Translating…' : 'Retry translation'}
          </button>
          {retryMutation.isError && (
            <p className="mt-1 text-[11px] text-danger" role="alert">
              The translation service is still unavailable. Try again later.
            </p>
          )}
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-1.5 text-[11px] text-muted">
          <input
            type="radio"
            name="card-example"
            checked={isExample}
            onChange={onChooseExample}
          />
          Use on flashcard
        </label>
        <button
          type="button"
          onClick={() => navigate(`/app/reader/${occurrence.article_id}`)}
          className="inline-flex items-center gap-1.5 text-[11px] font-bold text-action"
        >
          Open in article <ExternalLink size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

function MeaningsSummary({ item }: { item: VocabularyItemDetail }) {
  const [primary, ...others] = displayMeanings(item)
  return (
    <>
      <p className="text-[13px] font-semibold text-ink">{primary?.text ?? '—'}</p>
      {others.length > 0 && (
        <p className="mt-1 text-[12px] text-muted">
          {others.map((meaning) => meaning.text).join(', ')}
        </p>
      )}
    </>
  )
}

export function VocabularyDetailDrawer({ itemId, onClose }: VocabularyDetailDrawerProps) {
  const queryClient = useQueryClient()
  const itemQuery = useQuery({
    queryKey: ['vocabulary-item', itemId],
    queryFn: () => getVocabularyItem(itemId),
  })

  const [isEditing, setIsEditing] = useState(false)
  const [meanings, setMeanings] = useState<Meaning[]>([])
  const [notes, setNotes] = useState('')

  function startEditing() {
    if (!itemQuery.data) return
    setMeanings(displayMeanings(itemQuery.data))
    setNotes(itemQuery.data.notes ?? '')
    setIsEditing(true)
  }

  function refreshItem() {
    queryClient.invalidateQueries({ queryKey: ['vocabulary-item', itemId] })
    queryClient.invalidateQueries({ queryKey: ['vocabulary'] })
    // Meanings and the chosen example feed the flashcards.
    queryClient.invalidateQueries({ queryKey: ['reviews'] })
  }

  const patchMutation = useMutation({
    mutationFn: () => patchVocabularyItem(itemId, { meanings, notes: notes || null }),
    onSuccess: () => {
      refreshItem()
      setIsEditing(false)
    },
  })

  const exampleMutation = useMutation({
    mutationFn: (occurrenceId: string) =>
      patchVocabularyItem(itemId, { example_occurrence_id: occurrenceId }),
    onSuccess: refreshItem,
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteVocabularyItem(itemId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vocabulary'] })
      onClose()
    },
  })

  const decksQuery = useDecks()
  const addItemsToDeckMutation = useAddItemsToDeck()
  const removeItemFromDeckMutation = useRemoveItemFromDeck()

  function handleDelete() {
    if (window.confirm('Delete this word from your vocabulary? This cannot be undone.')) {
      deleteMutation.mutate()
    }
  }

  const item = itemQuery.data
  const exampleId = item ? effectiveExampleId(item) : null

  return (
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        aria-label="Close vocabulary detail"
        onClick={onClose}
        className="absolute inset-0 w-full border-0 bg-black/30"
      />
      <aside className="absolute inset-y-0 right-0 w-full max-w-[440px] overflow-y-auto bg-white p-6 shadow-[-20px_0_60px_rgb(25_40_31_/_0.14)]">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-extrabold uppercase tracking-wide text-action">
            Vocabulary detail
          </span>
          <Button variant="icon" aria-label="Close vocabulary detail" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </Button>
        </div>

        {itemQuery.isPending && <p className="py-10 text-center text-sm text-muted">Loading…</p>}
        {itemQuery.isError && (
          <p className="py-10 text-center text-sm text-danger" role="alert">
            Couldn't load this word.
          </p>
        )}

        {item && (
          <>
            <div className="border-b border-line py-7">
              <small className="text-[9px] font-bold uppercase tracking-wide text-muted">
                {item.part_of_speech}
                {item.grammar_metadata.gender ? ` · ${item.grammar_metadata.gender}` : ''}
              </small>
              <h2 className="mb-1 mt-1.5 text-[32px] tracking-tight">{item.display_form}</h2>
              {/* Nouns only, even if an old snapshot of a verb still carries a "plural". */}
              {NOUN_PARTS_OF_SPEECH.has(item.part_of_speech) && item.grammar_metadata.plural && (
                <p className="text-[11px] text-muted">Plural: {item.grammar_metadata.plural}</p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {item.deck_ids.map((deckId) => {
                  const deck = decksQuery.data?.items.find((candidate) => candidate.id === deckId)
                  if (!deck) return null
                  return (
                    <span
                      key={deckId}
                      className="inline-flex items-center gap-1 rounded-full bg-surface-mint px-2.5 py-1 text-[10px] text-brand"
                    >
                      {deck.name}
                      <button
                        type="button"
                        aria-label={`Remove from ${deck.name}`}
                        onClick={() =>
                          removeItemFromDeckMutation.mutate({ deckId, vocabularyItemId: item.id })
                        }
                        className="text-brand"
                      >
                        <X size={10} aria-hidden="true" />
                      </button>
                    </span>
                  )
                })}
                <select
                  aria-label="Add to deck"
                  value=""
                  onChange={(event) => {
                    const value = event.target.value
                    if (value) {
                      addItemsToDeckMutation.mutate({
                        deckId: value,
                        vocabularyItemIds: [item.id],
                      })
                    }
                  }}
                  className="rounded-full border border-line bg-white px-2 py-1 text-[10px] text-muted"
                >
                  <option value="">+ Add to deck</option>
                  {(decksQuery.data?.items ?? [])
                    .filter((deck) => !item.deck_ids.includes(deck.id))
                    .map((deck) => (
                      <option key={deck.id} value={deck.id}>
                        {deck.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div className="border-b border-line py-5">
              <span className="mb-1.5 block text-[9px] font-bold uppercase tracking-wide text-muted">
                Meanings
              </span>
              {isEditing ? (
                <div className="flex flex-col gap-2">
                  <MeaningsEditor meanings={meanings} onChange={setMeanings} />
                  <textarea
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    placeholder="Notes"
                    aria-label="Notes"
                    rows={3}
                    className="rounded-sm border border-line px-2.5 py-2 text-[12px]"
                  />
                  <div className="flex gap-2">
                    <Button
                      className="flex-1"
                      onClick={() => patchMutation.mutate()}
                      disabled={patchMutation.isPending}
                    >
                      {patchMutation.isPending ? 'Saving…' : 'Save changes'}
                    </Button>
                    <Button variant="secondary" className="flex-1" onClick={() => setIsEditing(false)}>
                      Cancel
                    </Button>
                  </div>
                  {patchMutation.isError && (
                    <p className="text-[11px] text-danger" role="alert">
                      Couldn't save your changes.
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <MeaningsSummary item={item} />
                  {item.notes && <p className="mt-2 text-[11px] text-muted">{item.notes}</p>}
                  <Button variant="secondary" className="mt-3" onClick={startEditing}>
                    Edit
                  </Button>
                </>
              )}
            </div>

            <div className="border-b border-line py-5">
              <span className="mb-1.5 block text-[9px] font-bold uppercase tracking-wide text-muted">
                Occurrences ({item.occurrences.length})
              </span>
              {item.occurrences.map((occurrence) => (
                <OccurrenceRow
                  key={occurrence.id}
                  occurrence={occurrence}
                  term={item.display_form}
                  isExample={occurrence.id === exampleId}
                  onChooseExample={() => exampleMutation.mutate(occurrence.id)}
                  onChanged={refreshItem}
                />
              ))}
              {exampleMutation.isError && (
                <p className="text-[11px] text-danger" role="alert">
                  Couldn't change the flashcard example.
                </p>
              )}
            </div>

            <div className="py-5">
              <button
                type="button"
                className={dangerButtonClassName}
                onClick={handleDelete}
                disabled={deleteMutation.isPending}
              >
                {deleteMutation.isPending ? 'Deleting…' : 'Delete from vocabulary'}
              </button>
              {deleteMutation.isError && (
                <p className="mt-2 text-center text-[11px] text-danger" role="alert">
                  Couldn't delete this word.
                </p>
              )}
            </div>
          </>
        )}
      </aside>
    </div>
  )
}
