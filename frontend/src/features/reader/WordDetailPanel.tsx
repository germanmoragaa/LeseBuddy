import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bookmark, Languages, Loader2, Plus, X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'

import { Button } from '../../components/Button'
import { Dialog } from '../../components/Dialog'
import { SongCover } from '../../components/SongCover'
import type { ToastAction } from '../../components/Toast'
import {
  ApiError,
  getDictionaryEntry,
  getVocabularyItem,
  isApiErrorDetail,
  removeVocabularyFromArticle,
  saveVocabularyItem,
  translateSelection,
} from '../../lib/api'
import type { CodePointIndex } from '../../lib/textOffsets'
import type { SeparableVerb, Token } from '../../types/analysis'
import type { ArticleKind, SongMetadata } from '../../types/article'
import { DeckPicker } from '../decks/DeckPicker'
import {
  useAddItemsToDeck,
  useCreateDeck,
  useCreateSongDeck,
  useDecks,
  useRemoveItemFromDeck,
} from '../decks/deckHooks'
import { readLastUsedDeckIds, writeLastUsedDeckIds } from '../decks/lastUsedDecks'
import { formatMorph, genderArticle, posLabel, resolveGender } from './grammarLabels'
import { selectionErrorMessage } from './selectionErrors'
import type { TokenSelectionRange } from './useTokenSelection'

interface WordDetailPanelProps {
  articleId: string
  // Songs translate (and save) by lyric line instead of sentence.
  articleKind?: ArticleKind
  originalText: string
  codePointIndex: CodePointIndex
  tokens: Token[]
  selection: TokenSelectionRange
  separableVerbs: SeparableVerb[]
  // The selected span's saved word in this article, with the counts the "Saved" toggle
  // decides from; null when this span isn't saved.
  savedWord: SavedWord | null
  // Songs only: offered as a one-click deck while songDeckId is null.
  song?: SongMetadata | null
  songDeckId?: string | null
  // Distinct words already saved from this article (the suggestion's "Includes N words").
  savedWordsCount?: number
  translationDisabled: boolean
  onTranslationUnavailable: () => void
  // The article's saved words changed (saved, removed, or restored by Undo): refresh them.
  onSaved: () => void
  // Shown by the Reader, so a toast (and its Undo) outlives this panel being closed.
  onToast: (toast: ReaderToast) => void
  onClose: () => void
}

export interface SavedWord {
  itemId: string
  // Across every article, this one included.
  totalOccurrences: number
  occurrencesInArticle: number
  reviewCount: number
}

export interface ReaderToast {
  message: string
  action?: ToastAction
  durationMs?: number
}

// Long enough to notice and reach the Undo button.
const UNDO_TOAST_MS = 8000

// "Saved" as an active toggle: a filled mint pill that turns into a removal hint on hover or
// keyboard focus. Local className (not a Button variant override), see CLAUDE.md.
const savedToggleClassName =
  'group inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-sm border border-surface-mint-strong bg-surface-mint px-4 text-[13px] font-bold text-brand transition hover:border-danger/40 hover:bg-surface-coral hover:text-danger focus-visible:border-danger/40 focus-visible:bg-surface-coral focus-visible:text-danger focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action disabled:pointer-events-none disabled:opacity-60'

const dangerButtonClassName =
  'inline-flex min-h-[42px] items-center justify-center gap-2 rounded-sm border border-transparent bg-danger px-4 text-[13px] font-bold text-white transition hover:-translate-y-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger disabled:pointer-events-none disabled:opacity-50'

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

// Error codes the translate endpoint can return where re-trying on every subsequent word
// click would just waste quota/log noise for the rest of this session — see
// docs/decisions/0004-translations-and-dictionary.md.
const TRANSLATION_DISABLING_CODES = new Set([
  'translation_not_configured',
  'translation_quota_exceeded',
])

// Collapsed by default — a word with many senses (e.g. "Universität") can have a dozen+
// glosses, which would otherwise push the save footer far down the scrollable body.
const COLLAPSED_GLOSS_COUNT = 2

export function WordDetailPanel({
  articleId,
  articleKind = 'text',
  originalText,
  codePointIndex,
  tokens,
  selection,
  separableVerbs,
  savedWord,
  song = null,
  songDeckId = null,
  savedWordsCount = 0,
  translationDisabled,
  onTranslationUnavailable,
  onSaved,
  onToast,
  onClose,
}: WordDetailPanelProps) {
  const queryClient = useQueryClient()
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const [sentenceTranslation, setSentenceTranslation] = useState<string | null>(null)
  const [savedItem, setSavedItem] = useState<{ id: string } | null>(
    savedWord ? { id: savedWord.itemId } : null,
  )
  const [confirmingRemoval, setConfirmingRemoval] = useState(false)
  const removeHintId = useId()
  const [translationPending, setTranslationPending] = useState(false)
  const isSong = articleKind === 'song'
  const contextNoun = isSong ? 'line' : 'sentence'
  const [showAllGlosses, setShowAllGlosses] = useState(false)
  const [pendingDeckIds, setPendingDeckIds] = useState<string[]>(() => readLastUsedDeckIds())
  // The song deck is preselected for every new word unless unchecked for this one.
  const [songDeckUnchecked, setSongDeckUnchecked] = useState(false)

  // Move focus into the panel on open. Returning focus to the word that triggered it is the
  // caller's responsibility (Reader.tsx's onClose) — this component doesn't know which
  // element opened it.
  useEffect(() => {
    closeButtonRef.current?.focus()
  }, [])

  const { startTokenIndex, endTokenIndex } = selection
  const isSingleWord = startTokenIndex === endTokenIndex
  const start = tokens[startTokenIndex].start
  const end = tokens[endTokenIndex].end
  const surfaceText = codePointIndex.slice(originalText, start, end)

  const activeToken = tokens[startTokenIndex]
  const separableVerb = isSingleWord
    ? separableVerbs.find(
        (verb) =>
          verb.verb_token_index === startTokenIndex ||
          verb.particle_token_index === startTokenIndex,
      )
    : undefined
  const morphLine = isSingleWord ? formatMorph(activeToken.morph, { excludeGender: true }) : null

  const dictionaryQuery = useQuery({
    queryKey: ['dictionary', articleId, start, end],
    queryFn: () => getDictionaryEntry(articleId, start, end),
  })

  const translationQuery = useQuery({
    queryKey: ['translation', articleId, start, end],
    queryFn: () => translateSelection(articleId, { start, end }),
    enabled: !translationDisabled,
    retry: false,
  })

  useEffect(() => {
    if (!translationQuery.isError) return
    const error = translationQuery.error
    if (
      error instanceof ApiError &&
      isApiErrorDetail(error.detail) &&
      TRANSLATION_DISABLING_CODES.has(error.detail.code)
    ) {
      onTranslationUnavailable()
    }
  }, [translationQuery.isError, translationQuery.error, onTranslationUnavailable])

  const sentenceTranslationMutation = useMutation({
    mutationFn: () => translateSelection(articleId, { start, end, include_sentence: true }),
    onSuccess: (result) => setSentenceTranslation(result.sentence_translation),
  })

  const decksQuery = useDecks()
  const savedItemQuery = useQuery({
    queryKey: ['vocabulary-item', savedItem?.id],
    queryFn: () => getVocabularyItem(savedItem!.id),
    enabled: savedItem !== null,
  })
  const createDeckMutation = useCreateDeck()
  const createSongDeckMutation = useCreateSongDeck(articleId)
  const addItemsToDeckMutation = useAddItemsToDeck()
  const removeItemFromDeckMutation = useRemoveItemFromDeck()

  const decks = decksQuery.data?.items ?? []
  // The deck list is the source of truth (it gets the new deck as soon as it's created); the
  // article's song_deck_id covers the moment before the list has loaded.
  const linkedSongDeckId = isSong
    ? (decks.find((deck) => deck.source_article_id === articleId)?.id ?? songDeckId)
    : null
  const showSongDeckSuggestion =
    isSong && song !== null && decksQuery.isSuccess && linkedSongDeckId === null

  // What a save sends: the last-used decks plus, unless unchecked, this song's deck. The song
  // deck overrides the last-used preselection for itself only.
  const pendingWithSongDeck =
    linkedSongDeckId && !songDeckUnchecked && !pendingDeckIds.includes(linkedSongDeckId)
      ? [...pendingDeckIds, linkedSongDeckId]
      : pendingDeckIds

  const saveMutation = useMutation({
    mutationFn: () => saveVocabularyItem(articleId, start, end, pendingWithSongDeck),
    onSuccess: (result) => {
      setSavedItem({ id: result.item.id })
      setTranslationPending(result.translation_pending)
      // A song deck is preselected by its own rule, so it never leaks into other songs'
      // (or texts') last-used preselection.
      writeLastUsedDeckIds(pendingWithSongDeck.filter((id) => id !== linkedSongDeckId))
      // Saving a word creates its flashcard (see backend/app/services/vocabulary_service.py),
      // so due-card counts/lists elsewhere in the app need to refresh too.
      invalidateVocabularyQueries()
      onSaved()
    },
  })

  // Everything a saved word shows up in: the vocabulary page, due cards, deck counts, the
  // library's "N words saved", and the dashboard numbers.
  function invalidateVocabularyQueries() {
    for (const queryKey of [
      ['vocabulary'],
      ['vocabulary-item'],
      ['reviews'],
      ['decks'],
      ['articles'],
      ['analytics'],
    ]) {
      queryClient.invalidateQueries({ queryKey })
    }
  }

  // The removal counts are only trusted once they describe the item this panel shows (right
  // after a save, the Reader's occurrence list may still be refetching).
  const savedWordStats = savedItem && savedWord?.itemId === savedItem.id ? savedWord : null
  const isLastOccurrence =
    savedWordStats !== null &&
    savedWordStats.totalOccurrences <= savedWordStats.occurrencesInArticle
  const needsRemovalConfirmation = isLastOccurrence && savedWordStats!.reviewCount > 0

  const removeMutation = useMutation({
    mutationFn: ({ itemId }: { itemId: string; deckIds: string[] }) =>
      removeVocabularyFromArticle(itemId, articleId),
    onSuccess: (result, { deckIds }) => {
      setSavedItem(null)
      setTranslationPending(false)
      setConfirmingRemoval(false)
      // Back to the defaults a never-saved word starts with.
      setPendingDeckIds(readLastUsedDeckIds())
      setSongDeckUnchecked(false)
      invalidateVocabularyQueries()
      onSaved()
      if (result.item_deleted) {
        onToast({
          message: 'Removed from vocabulary',
          durationMs: UNDO_TOAST_MS,
          action: { label: 'Undo', onClick: () => undoRemoval(deckIds) },
        })
      } else {
        const place = isSong ? 'song' : 'text'
        const elsewhere = plural(result.remaining_articles, 'other text', 'other texts')
        onToast({ message: `Removed from this ${place} (still saved from ${elsewhere})` })
      }
    },
    onError: () => setConfirmingRemoval(false),
  })

  // Re-saves the same selection into the same decks. A plain promise, not a mutation hook:
  // the toast lives in the Reader, so Undo can run after this panel has been closed.
  function undoRemoval(deckIds: string[]) {
    saveVocabularyItem(articleId, start, end, deckIds)
      .then((result) => {
        setSavedItem({ id: result.item.id })
        invalidateVocabularyQueries()
        onSaved()
      })
      .catch(() => {
        onToast({ message: "Couldn't undo. Tap the word to save it again." })
      })
  }

  function removeSavedWord() {
    if (!savedItem) return
    removeMutation.mutate({ itemId: savedItem.id, deckIds: savedItemQuery.data?.deck_ids ?? [] })
  }

  function handleSavedToggle() {
    if (needsRemovalConfirmation) {
      setConfirmingRemoval(true)
      return
    }
    removeSavedWord()
  }

  // Before saving, membership is just local, pending selection; once saved, the picker
  // reflects (and edits) the item's real deck membership immediately rather than waiting
  // for another save.
  const selectedDeckIds = savedItem ? (savedItemQuery.data?.deck_ids ?? []) : pendingWithSongDeck

  function toggleDeck(deckId: string) {
    if (savedItem) {
      if (selectedDeckIds.includes(deckId)) {
        removeItemFromDeckMutation.mutate({ deckId, vocabularyItemId: savedItem.id })
      } else {
        addItemsToDeckMutation.mutate({ deckId, vocabularyItemIds: [savedItem.id] })
      }
      return
    }
    if (deckId === linkedSongDeckId) {
      const wasSelected = pendingWithSongDeck.includes(deckId)
      setSongDeckUnchecked(wasSelected)
      if (wasSelected) setPendingDeckIds((current) => current.filter((id) => id !== deckId))
      return
    }
    setPendingDeckIds((current) =>
      current.includes(deckId) ? current.filter((id) => id !== deckId) : [...current, deckId],
    )
  }

  function createSongDeck() {
    createSongDeckMutation.mutate(undefined, {
      onSuccess: (result) => {
        setSongDeckUnchecked(false)
        // A new song deck already holds every word saved from this song, this one included.
        // An existing one (made in another tab) might not.
        if (savedItem && !result.created) {
          addItemsToDeckMutation.mutate({ deckId: result.deck.id, vocabularyItemIds: [savedItem.id] })
        }
        const words = plural(result.added_count, 'word', 'words')
        onToast({
          message: result.created ? `Deck created · ${words} added` : 'Song deck selected',
        })
      },
    })
  }

  function createDeckAndSelect(name: string) {
    createDeckMutation.mutate(
      { name },
      {
        onSuccess: (deck) => {
          if (savedItem) {
            addItemsToDeckMutation.mutate({ deckId: deck.id, vocabularyItemIds: [savedItem.id] })
          } else {
            setPendingDeckIds((current) => [...current, deck.id])
          }
        },
      },
    )
  }

  const detectedGender = isSingleWord ? activeToken.morph.Gender : undefined
  const dictionaryGender = dictionaryQuery.data?.entry?.gender
  const resolvedGender = isSingleWord ? resolveGender(detectedGender, dictionaryGender) : null
  // The dictionary's article wins outright whenever it has one — including plurale-tantum
  // nouns (e.g. "die Eltern"), which have an article but no singular gender at all, so they
  // never show up in `resolvedGender` above. Only falls back to spaCy's detected gender when
  // the dictionary has neither a gender nor a plural-only article.
  const dictionaryArticle = dictionaryQuery.data?.entry?.article ?? null
  const headingArticle = isSingleWord
    ? dictionaryArticle ?? genderArticle(detectedGender ?? null)
    : null

  // A 422 here means the selection itself can't be looked up (e.g. it crosses two lyric
  // lines) — always shown as friendly copy, never the raw API error.
  const selectionError =
    selectionErrorMessage(dictionaryQuery.error) ?? selectionErrorMessage(translationQuery.error)

  const translationErrorMessage =
    translationQuery.isError &&
    translationQuery.error instanceof ApiError &&
    isApiErrorDetail(translationQuery.error.detail)
      ? translationQuery.error.detail.message
      : "Couldn't load a translation right now."

  const contextualTranslation = translationQuery.data?.selection_translation ?? null
  // Dictionary translations in the user's language, minus the contextual one itself.
  const otherMeanings = (dictionaryQuery.data?.entry?.translations ?? [])
    .map((translation) => translation.text)
    .filter(
      (text, index, all) =>
        text.toLowerCase() !== contextualTranslation?.toLowerCase() &&
        all.findIndex((other) => other.toLowerCase() === text.toLowerCase()) === index,
    )

  const glosses = dictionaryQuery.data?.entry?.glosses ?? []
  const visibleGlosses =
    showAllGlosses || glosses.length <= COLLAPSED_GLOSS_COUNT
      ? glosses
      : glosses.slice(0, COLLAPSED_GLOSS_COUNT)

  return (
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        aria-label="Close word detail"
        onClick={onClose}
        className="absolute inset-0 w-full border-0 bg-black/30"
      />
      <aside
        role="dialog"
        aria-label="Word detail"
        className="fixed inset-x-0 bottom-0 z-50 flex max-h-[70dvh] flex-col overscroll-contain rounded-t-2xl border-t border-line bg-white shadow-[0_-20px_60px_rgb(25_40_31_/_0.14)] sm:inset-y-0 sm:left-auto sm:right-0 sm:bottom-auto sm:h-dvh sm:max-h-none sm:w-full sm:max-w-[400px] sm:rounded-t-none sm:border-t-0 sm:border-l sm:shadow-[-20px_0_60px_rgb(25_40_31_/_0.14)]"
      >
        {/* Header: pinned at the top, never scrolls away — always shows which word this
            panel is about, plus the close button. */}
        <div className="flex shrink-0 items-center justify-between border-b border-line px-6 pt-6 pb-4">
          <div className="min-w-0">
            <span className="text-[10px] font-extrabold uppercase tracking-wide text-action">
              Word detail
            </span>
            <h2 className="mt-1 truncate text-[22px] tracking-tight">
              {headingArticle ? `${headingArticle} ${surfaceText}` : surfaceText}
            </h2>
          </div>
          <Button
            ref={closeButtonRef}
            variant="icon"
            aria-label="Close word detail"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </Button>
        </div>

        {/* Body: the only scrollable region. min-h-0 lets this flex child actually shrink
            below its content size instead of forcing the whole panel to grow past the
            viewport; overscroll-contain stops scrolling here from also scrolling the
            article behind the backdrop. */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6">
          {selectionError && (
            <p
              role="status"
              className="mt-5 rounded-sm bg-surface-coral px-3 py-2 text-[12px] text-ink"
            >
              {selectionError}
            </p>
          )}
          <div className="border-b border-line py-5">
            {isSingleWord ? (
              <>
                <p className="text-muted">
                  Lemma: <span className="text-ink">{separableVerb?.lemma ?? activeToken.lemma}</span>
                  {activeToken.normalized && (
                    <span data-testid="contracted-form" className="ml-2 text-[11px]">
                      · Contracted form of{' '}
                      <span className="text-ink">{activeToken.normalized}</span>{' '}
                      <span className="text-[10px] uppercase tracking-wide text-muted">
                        (Detected)
                      </span>
                    </span>
                  )}
                </p>
                <p className="mt-1 text-muted">
                  {separableVerb ? 'Verb (separable)' : posLabel(activeToken.pos)}
                </p>
                {resolvedGender && (
                  <p className="mt-1 text-muted">
                    Gender: <span className="text-ink">{resolvedGender.label}</span>{' '}
                    <span className="text-[10px] uppercase tracking-wide text-muted">
                      ({resolvedGender.source === 'dictionary' ? 'Dictionary' : 'Detected'})
                    </span>
                  </p>
                )}
                {morphLine && <p className="mt-1 text-muted">{morphLine}</p>}
                {separableVerb && (
                  <p className="mt-3 rounded-sm bg-surface-mint px-3 py-2 text-[11px] text-brand">
                    Separable verb: both highlighted parts combine into{' '}
                    <strong>{separableVerb.lemma}</strong>.
                  </p>
                )}
              </>
            ) : (
              <p className="text-muted">
                Expression · offsets {start}–{end}
              </p>
            )}
          </div>

          <div className="border-b border-line py-5">
            <span className="text-[10px] font-extrabold uppercase tracking-wide text-action">
              Dictionary
            </span>
            {dictionaryQuery.isPending && (
              <p className="mt-2 flex items-center gap-2 text-sm text-muted">
                <Loader2 size={14} className="animate-spin" aria-hidden="true" /> Looking up…
              </p>
            )}
            {dictionaryQuery.isError && !selectionError && (
              <p className="mt-2 text-sm text-danger" role="alert">
                Couldn't load dictionary data.
              </p>
            )}
            {dictionaryQuery.data && dictionaryQuery.data.entry === null && (
              <p className="mt-2 text-sm text-muted">No dictionary entry found for this word.</p>
            )}
            {dictionaryQuery.data?.entry && (
              <div className="mt-2">
                {/* Nouns only: a verb's "plural" would be an inflected form ("wisset!"). */}
                {dictionaryQuery.data.entry.pos === 'noun' && dictionaryQuery.data.entry.plural && (
                  <p className="text-sm text-muted">
                    Plural: <span className="text-ink">{dictionaryQuery.data.entry.plural}</span>
                  </p>
                )}
                <ul className="mt-1 list-disc pl-4 text-sm text-ink">
                  {visibleGlosses.map((gloss, index) => (
                    <li key={index}>{gloss}</li>
                  ))}
                </ul>
                {glosses.length > COLLAPSED_GLOSS_COUNT && (
                  <button
                    type="button"
                    onClick={() => setShowAllGlosses((value) => !value)}
                    className="mt-1.5 text-[11px] font-bold text-action"
                  >
                    {showAllGlosses ? 'Show fewer' : `Show all (${glosses.length})`}
                  </button>
                )}
                <p className="mt-2 text-[10px] text-muted">
                  Dictionary data from Wiktionary, licensed CC BY-SA.
                </p>
              </div>
            )}
          </div>

          <div className="py-5">
            <span className="text-[10px] font-extrabold uppercase tracking-wide text-action">
              Translation
            </span>
            {translationDisabled && !translationQuery.isFetched && (
              <p className="mt-2 text-sm text-muted">Translations are unavailable right now.</p>
            )}
            {translationQuery.isPending && !translationDisabled && (
              <p className="mt-2 flex items-center gap-2 text-sm text-muted">
                <Loader2 size={14} className="animate-spin" aria-hidden="true" /> Translating…
              </p>
            )}
            {translationQuery.isError && !selectionError && (
              <p className="mt-2 text-sm text-danger" role="alert">
                {translationErrorMessage}
              </p>
            )}
            {translationQuery.data && (
              <>
                <p className="mt-2 text-sm text-muted">
                  {isSong ? 'In this song' : 'In this text'}:{' '}
                  <span className="font-semibold text-ink">
                    {translationQuery.data.selection_translation}
                  </span>
                </p>
                {translationQuery.data.quota_warning && (
                  <p className="mt-1 text-[11px] text-danger">
                    {translationQuery.data.quota_warning}
                  </p>
                )}
                {sentenceTranslation ? (
                  <p className="mt-3 rounded-sm bg-[#f7f6f2] px-3 py-2 text-[12px] text-muted">
                    {sentenceTranslation}
                  </p>
                ) : (
                  <Button
                    variant="secondary"
                    className="mt-3 w-full"
                    onClick={() => sentenceTranslationMutation.mutate()}
                    disabled={sentenceTranslationMutation.isPending}
                  >
                    <Languages size={16} aria-hidden="true" />
                    {sentenceTranslationMutation.isPending
                      ? `Translating ${contextNoun}…`
                      : `Translate ${contextNoun}`}
                  </Button>
                )}
                {sentenceTranslationMutation.isError && (
                  <p className="mt-1 text-[11px] text-danger" role="alert">
                    {selectionErrorMessage(sentenceTranslationMutation.error) ??
                      `Couldn't translate the ${contextNoun}.`}
                  </p>
                )}
              </>
            )}
            {otherMeanings.length > 0 && (
              <p className="mt-3 text-sm text-muted" data-testid="other-meanings">
                Other meanings: <span className="text-ink">{otherMeanings.join(', ')}</span>
              </p>
            )}
          </div>
        </div>

        {/* Footer: pinned at the bottom, always visible regardless of how much content is
            above it in the scrollable body. The extra bottom padding respects the home-
            indicator/safe-area on mobile devices with no on-screen chrome of their own. */}
        <div className="shrink-0 border-t border-line px-6 py-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <div className="mb-3">
            <span className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-wide text-action">
              Decks
            </span>
            <DeckPicker
              decks={decks}
              selectedDeckIds={selectedDeckIds}
              onToggle={toggleDeck}
              onCreateDeck={createDeckAndSelect}
              isCreating={createDeckMutation.isPending}
              disabled={savedItem !== null && savedItemQuery.isPending}
              songDeckId={linkedSongDeckId}
              suggestion={
                showSongDeckSuggestion && song ? (
                  <SongDeckSuggestion
                    song={song}
                    savedWordsCount={savedWordsCount}
                    isPending={createSongDeckMutation.isPending}
                    isError={createSongDeckMutation.isError}
                    onCreate={createSongDeck}
                  />
                ) : null
              }
            />
          </div>

          {savedItem ? (
            <>
              {/* A toggle, not a disabled "done" button: pressing it removes the word from
                  this article's saved words. The name stays "Saved" (the hover/focus label
                  is a visual hint only); the description says what pressing does. */}
              <button
                type="button"
                aria-pressed="true"
                aria-label="Saved"
                aria-describedby={removeHintId}
                onClick={handleSavedToggle}
                disabled={removeMutation.isPending || savedWordStats === null}
                className={savedToggleClassName}
              >
                <Bookmark size={16} aria-hidden="true" className="fill-current" />
                {removeMutation.isPending ? (
                  <span>Removing…</span>
                ) : (
                  <>
                    <span className="group-hover:hidden group-focus-visible:hidden">Saved</span>
                    <span
                      aria-hidden="true"
                      className="hidden group-hover:inline group-focus-visible:inline"
                    >
                      Remove from saved
                    </span>
                  </>
                )}
              </button>
              <span id={removeHintId} className="sr-only">
                Press to remove it from this {isSong ? 'song' : 'text'}'s saved words.
              </span>
              {removeMutation.isError && (
                <p className="mt-2 text-center text-[11px] text-danger" role="alert">
                  Couldn't remove this word. It's still saved — please try again.
                </p>
              )}
              {translationPending && (
                <p className="mt-2 text-center text-[11px] text-muted" role="status">
                  Saved without a translation — the translation service didn't respond. You can
                  retry from your vocabulary.
                </p>
              )}
              <Link
                to={`/app/vocabulary?item=${savedItem.id}`}
                className="mt-2 block text-center text-[11px] text-action underline"
              >
                View in vocabulary
              </Link>
            </>
          ) : (
            <>
              <Button
                className="w-full"
                aria-pressed="false"
                onClick={() => saveMutation.mutate()}
                disabled={saveMutation.isPending || selectionError !== null}
              >
                <Bookmark size={16} aria-hidden="true" />
                {saveMutation.isPending ? 'Saving…' : 'Save to vocabulary'}
              </Button>
              {saveMutation.isError && (
                <p className="mt-2 text-center text-[11px] text-danger" role="alert">
                  {selectionErrorMessage(saveMutation.error) ??
                    "Couldn't save this word. Please try again."}
                </p>
              )}
            </>
          )}
        </div>
      </aside>
      {confirmingRemoval && savedWordStats && (
        <Dialog
          title={`Remove "${savedItemQuery.data?.lemma ?? surfaceText}"?`}
          onClose={() => setConfirmingRemoval(false)}
          actions={
            <>
              <Button
                variant="secondary"
                data-autofocus
                onClick={() => setConfirmingRemoval(false)}
              >
                Cancel
              </Button>
              <button
                type="button"
                onClick={removeSavedWord}
                disabled={removeMutation.isPending}
                className={dangerButtonClassName}
              >
                {removeMutation.isPending ? 'Removing…' : 'Remove'}
              </button>
            </>
          }
        >
          You've reviewed it {plural(savedWordStats.reviewCount, 'time', 'times')}; its flashcard
          progress will be lost.
        </Dialog>
      )}
    </div>
  )
}

function SongDeckSuggestion({
  song,
  savedWordsCount,
  isPending,
  isError,
  onCreate,
}: {
  song: SongMetadata
  savedWordsCount: number
  isPending: boolean
  isError: boolean
  onCreate: () => void
}) {
  // The backend picks the final name (it may add " (2)" or trim to 60 characters).
  const name = `${song.title} – ${song.primary_artist}`
  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={onCreate}
        disabled={isPending}
        className="flex w-full items-center gap-2.5 rounded-sm border border-dashed border-surface-mint-strong bg-surface-mint/50 px-2.5 py-2 text-left transition hover:bg-surface-mint focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action disabled:opacity-60"
      >
        <span aria-hidden="true" className="shrink-0">
          <SongCover song={song} size="card" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-bold text-ink">
            {isPending ? 'Creating deck…' : `Create deck "${name}"`}
          </span>
          {savedWordsCount > 0 && (
            <span className="block text-[10px] text-muted">
              Includes {savedWordsCount} word{savedWordsCount === 1 ? '' : 's'} you already saved
              from this song
            </span>
          )}
        </span>
        <Plus size={16} aria-hidden="true" className="shrink-0 text-brand" />
      </button>
      {isError && (
        <p className="mt-1 text-[11px] text-danger" role="alert">
          Couldn't create the song deck. Please try again.
        </p>
      )}
    </div>
  )
}
