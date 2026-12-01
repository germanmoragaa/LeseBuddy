import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, BookMarked, FilePen, Home as HomeIcon, Pencil, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'

import { Button } from '../../components/Button'
import { Dialog } from '../../components/Dialog'
import { Toast } from '../../components/Toast'
import {
  getArticle,
  getArticleAnalysis,
  getVocabularyOccurrences,
  openArticle,
  updateArticle,
} from '../../lib/api'
import { CodePointIndex } from '../../lib/textOffsets'
import type { Token } from '../../types/analysis'
import type { VocabularyOccurrenceSummary } from '../../types/vocabulary'
import type { Article } from '../../types/article'
import { ArticleText } from './ArticleText'
import { lineIndexByToken } from './lyricLines'
import { editTextLabel, savedWordsButtonLabel } from './readerLabels'
import { SavedWordsPanel } from './SavedWordsPanel'
import { SongHeader } from './SongHeader'
import { TextEditor } from './TextEditor'
import { useDeleteArticle } from './useDeleteArticle'
import { useTokenSelection } from './useTokenSelection'
import { WordDetailPanel } from './WordDetailPanel'
import type { ReaderToast, SavedWord } from './WordDetailPanel'

// Stable references so useMemo dependents below don't re-run every render just because
// `data` is still undefined (a fresh `?? []` literal would be a new array each time).
const EMPTY_TOKENS: Token[] = []
const EMPTY_OCCURRENCES: VocabularyOccurrenceSummary[] = []

// How long a line jumped to from the saved-words panel stays highlighted.
const LINE_HIGHLIGHT_MS = 2500

export function Reader() {
  const { articleId } = useParams<{ articleId: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const wordRefs = useRef<Record<number, HTMLButtonElement | null>>({})

  const articleQuery = useQuery({
    queryKey: ['article', articleId],
    queryFn: () => getArticle(articleId!),
    enabled: !!articleId,
  })

  const analysisQuery = useQuery({
    queryKey: ['article-analysis', articleId],
    queryFn: () => getArticleAnalysis(articleId!),
    enabled: !!articleId && articleQuery.isSuccess,
  })

  const vocabularyOccurrencesQuery = useQuery({
    queryKey: ['article-vocabulary-occurrences', articleId],
    queryFn: () => getVocabularyOccurrences(articleId!),
    enabled: !!articleId && articleQuery.isSuccess,
  })

  const [isRenaming, setIsRenaming] = useState(false)
  const [titleInput, setTitleInput] = useState('')

  const [isEditing, setIsEditing] = useState(false)
  const [editorDirty, setEditorDirty] = useState(false)
  // A navigation waiting on "Discard your changes?".
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null)
  const [showSavedWords, setShowSavedWords] = useState(false)
  const [highlightedTokens, setHighlightedTokens] = useState<Set<number> | null>(null)

  // The router is a plain <BrowserRouter> (not a data router), so useBlocker isn't
  // available: the Reader's own Back/Home buttons and the editor's Cancel go through this
  // guard, and the editor adds a beforeunload prompt for reloads/closing the tab. The
  // browser's own back button isn't intercepted.
  function guarded(action: () => void) {
    if (isEditing && editorDirty) setPendingLeave(() => action)
    else action()
  }

  const renameMutation = useMutation({
    mutationFn: (title: string) => updateArticle(articleId!, { title }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['articles'] })
      queryClient.setQueryData(['article', articleId], updated)
      setIsRenaming(false)
    },
  })

  const deleteMutation = useDeleteArticle(articleId!)

  // Lifted above the word-detail panel (which remounts on every new selection) so that once
  // translations are unavailable (not configured / quota exhausted), the app stops
  // re-attempting them on every subsequent word click for the rest of this session.
  const [translationDisabled, setTranslationDisabled] = useState(false)

  const tokens = analysisQuery.data?.tokens ?? EMPTY_TOKENS
  const isSong = articleQuery.data?.kind === 'song'
  const songText = isSong ? articleQuery.data?.original_text : undefined
  // Songs: which lyric line each token is on, so a selection can never span two lines.
  const lineOfToken = useMemo(
    () => (songText !== undefined ? lineIndexByToken(songText, tokens) : null),
    [songText, tokens],
  )
  const {
    wordTokenIndices,
    activeTokenIndex,
    selection,
    announcement,
    selectionNotice,
    handleWordClick,
    handleWordMouseDown,
    handleWordMouseEnter,
    endDrag,
    handleKeyDown,
    clearSelection,
  } = useTokenSelection(tokens, { lineOfToken })

  useEffect(() => {
    window.addEventListener('mouseup', endDrag)
    return () => window.removeEventListener('mouseup', endDrag)
  }, [endDrag])

  const openMutation = useMutation({
    mutationFn: (id: string) => openArticle(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['articles'] })
    },
  })

  // Fires once per Reader visit, not on every render/re-fetch — openMutation is a new object
  // each render, so the ref guard (not just the articleId dependency) is what prevents
  // re-firing.
  const hasOpenedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!articleId || hasOpenedRef.current === articleId) return
    hasOpenedRef.current = articleId
    openMutation.mutate(articleId)
  }, [articleId, openMutation])

  // Move browser focus to match the roving-tabindex cursor, but only while focus is already
  // inside the reading area — otherwise this would steal focus on every render, including
  // the initial page load.
  useEffect(() => {
    const isFocusInsideReader = Object.values(wordRefs.current).includes(
      document.activeElement as HTMLButtonElement | null,
    )
    if (isFocusInsideReader) {
      wordRefs.current[activeTokenIndex]?.focus()
    }
  }, [activeTokenIndex])

  const codePointIndex = useMemo(
    () => (articleQuery.data ? new CodePointIndex(articleQuery.data.original_text) : null),
    [articleQuery.data],
  )

  const occurrences = vocabularyOccurrencesQuery.data ?? EMPTY_OCCURRENCES

  // A token is "saved" if it falls within some occurrence's span — occurrence offsets always
  // land on real token boundaries (the backend derives them the same way), so this never
  // partially-highlights a word.
  const savedTokenIndices = useMemo(() => {
    const indices = new Set<number>()
    for (const occurrence of occurrences) {
      tokens.forEach((token, index) => {
        if (token.start >= occurrence.start_offset && token.end <= occurrence.end_offset) {
          indices.add(index)
        }
      })
    }
    return indices
  }, [occurrences, tokens])

  // Distinct words, not occurrences: the same word saved at two spots counts once.
  const savedWordsCount = useMemo(
    () => new Set(occurrences.map((occurrence) => occurrence.vocabulary_item_id)).size,
    [occurrences],
  )

  // The selected span's saved word, with what the panel's "Saved" toggle needs to choose how
  // to remove it (still saved elsewhere? reviewed?).
  const savedWord = useMemo<SavedWord | null>(() => {
    if (!selection) return null
    const start = tokens[selection.startTokenIndex].start
    const end = tokens[selection.endTokenIndex].end
    const match = occurrences.find(
      (occurrence) => occurrence.start_offset === start && occurrence.end_offset === end,
    )
    if (!match) return null
    return {
      itemId: match.vocabulary_item_id,
      totalOccurrences: match.total_occurrences,
      occurrencesInArticle: occurrences.filter(
        (occurrence) => occurrence.vocabulary_item_id === match.vocabulary_item_id,
      ).length,
      reviewCount: match.review_count,
    }
  }, [selection, tokens, occurrences])

  // Owned here, not by the word panel, so a toast (and its Undo) survives closing the panel.
  const [toast, setToast] = useState<ReaderToast | null>(null)
  const dismissToast = useCallback(() => setToast(null), [])

  const originalText = articleQuery.data?.original_text
  // Every token's newline-delimited line (songs: its lyric line).
  const lineOfAnyToken = useMemo(
    () => (originalText !== undefined ? lineIndexByToken(originalText, tokens) : null),
    [originalText, tokens],
  )

  // Saved-words panel: scroll to the word's first occurrence and highlight its context - the
  // lyric line for songs, the sentence for texts (what its card shows).
  function jumpToSavedWord(vocabularyItemId: string) {
    const first = occurrences
      .filter((occurrence) => occurrence.vocabulary_item_id === vocabularyItemId)
      .sort((a, b) => a.start_offset - b.start_offset)[0]
    if (!first || !lineOfAnyToken) return
    const tokenIndex = tokens.findIndex((token) => token.start === first.start_offset)
    if (tokenIndex < 0) return

    const sentence = isSong
      ? null
      : analysisQuery.data?.sentences.find(
          (candidate) =>
            candidate.start <= first.start_offset && first.end_offset <= candidate.end,
        )
    const indices = new Set<number>()
    tokens.forEach((token, index) => {
      const inContext = sentence
        ? token.start >= sentence.start && token.end <= sentence.end
        : lineOfAnyToken[index] === lineOfAnyToken[tokenIndex]
      if (inContext) indices.add(index)
    })
    setHighlightedTokens(indices)
    wordRefs.current[tokenIndex]?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }

  useEffect(() => {
    if (!highlightedTokens) return
    const timeout = setTimeout(() => setHighlightedTokens(null), LINE_HIGHLIGHT_MS)
    return () => clearTimeout(timeout)
  }, [highlightedTokens])

  const handleEditorDirtyChange = useCallback((dirty: boolean) => setEditorDirty(dirty), [])

  function startEditing() {
    clearSelection()
    setShowSavedWords(false)
    setIsRenaming(false)
    setIsEditing(true)
  }

  function stopEditing() {
    setIsEditing(false)
    setEditorDirty(false)
  }

  function handleTextSaved(updated: Article) {
    queryClient.setQueryData(['article', articleId], updated)
    // New offsets everywhere: the analysis (tokens), the saved-word highlights, every
    // vocabulary list and card (context lines may have changed) and the review queue.
    queryClient.invalidateQueries({ queryKey: ['articles'] })
    queryClient.invalidateQueries({ queryKey: ['article-analysis', articleId] })
    queryClient.invalidateQueries({ queryKey: ['article-vocabulary-occurrences', articleId] })
    queryClient.invalidateQueries({ queryKey: ['vocabulary'] })
    queryClient.invalidateQueries({ queryKey: ['vocabulary-item'] })
    queryClient.invalidateQueries({ queryKey: ['reviews'] })
    // Lookups are keyed by offsets into the old text.
    queryClient.removeQueries({ queryKey: ['dictionary', articleId] })
    queryClient.removeQueries({ queryKey: ['translation', articleId] })
    clearSelection()
    stopEditing()
    setToast({ message: 'Changes saved.' })
  }

  function reloadLatest() {
    // Drops these edits: the editor remounts (keyed by updated_at) on the latest text.
    setEditorDirty(false)
    queryClient.invalidateQueries({ queryKey: ['article', articleId] })
  }

  function closePanel() {
    const returnFocusIndex = activeTokenIndex
    clearSelection()
    wordRefs.current[returnFocusIndex]?.focus()
  }

  function startRenaming() {
    setTitleInput(articleQuery.data?.title ?? '')
    setIsRenaming(true)
  }

  function handleDelete() {
    if (window.confirm('Delete this text from your library? This cannot be undone.')) {
      deleteMutation.mutate(undefined, { onSuccess: () => navigate('/app/reader') })
    }
  }

  const article = articleQuery.data
  const titleText = article?.title ?? (articleQuery.isPending ? 'Loading…' : 'Untitled')

  return (
    <div className="min-h-screen bg-[#f3f2ee]">
      <header className="sticky top-0 z-20 flex min-h-[64px] flex-wrap items-center gap-3 border-b border-line bg-white px-6 py-3">
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => guarded(() => navigate('/app/reader'))}>
            <ArrowLeft size={16} aria-hidden="true" /> Back to library
          </Button>
          <Button variant="ghost" onClick={() => guarded(() => navigate('/app'))}>
            <HomeIcon size={16} aria-hidden="true" /> Home
          </Button>
        </div>

        <div className="min-w-0 flex-1">
          {isRenaming ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={titleInput}
                onChange={(event) => setTitleInput(event.target.value)}
                aria-label="Article title"
                autoFocus
                className="min-w-0 flex-1 rounded-sm border border-line px-2.5 py-1.5 text-[12px] text-ink outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
              />
              <Button
                variant="secondary"
                className="min-h-[34px] px-3 text-[11px]"
                onClick={() => renameMutation.mutate(titleInput.trim())}
                disabled={titleInput.trim().length === 0 || renameMutation.isPending}
              >
                {renameMutation.isPending ? 'Saving…' : 'Save'}
              </Button>
              <Button
                variant="ghost"
                className="min-h-[34px] px-3 text-[11px]"
                onClick={() => setIsRenaming(false)}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <strong className="block truncate text-[13px]">{titleText}</strong>
          )}
          {renameMutation.isError && (
            <p className="mt-1 text-[10px] text-danger" role="alert">
              Couldn't rename this text.
            </p>
          )}
        </div>

        {article && !isRenaming && !isEditing && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="secondary"
              aria-expanded={showSavedWords}
              onClick={() => {
                clearSelection()
                setShowSavedWords((current) => !current)
              }}
            >
              <BookMarked size={16} aria-hidden="true" />
              {savedWordsButtonLabel(article.kind)}
              <span className="rounded-full bg-accent-soft px-1.5 text-[11px] text-[#81620b]">
                {savedWordsCount}
              </span>
            </Button>
            <Button variant="secondary" onClick={startEditing}>
              <FilePen size={16} aria-hidden="true" /> {editTextLabel(article.kind)}
            </Button>
            <Button variant="icon" aria-label="Rename article" onClick={startRenaming}>
              <Pencil size={16} aria-hidden="true" />
            </Button>
            <Button
              variant="icon"
              aria-label="Delete article"
              onClick={handleDelete}
              disabled={deleteMutation.isPending}
            >
              <Trash2 size={16} aria-hidden="true" />
            </Button>
          </div>
        )}
      </header>

      {deleteMutation.isError && (
        <p className="px-6 pt-4 text-center text-[11px] text-danger" role="alert">
          Couldn't delete this text.
        </p>
      )}

      {articleQuery.isPending && (
        <div className="flex min-h-[60vh] items-center justify-center text-sm text-muted">
          Loading article…
        </div>
      )}

      {articleQuery.isError && (
        <div className="flex min-h-[60vh] items-center justify-center text-sm text-muted">
          Couldn't load this article.
        </div>
      )}

      {article && isEditing && (
        <div className="grid justify-center gap-5 p-6 lg:grid-cols-[minmax(500px,810px)_344px]">
          <main className="rounded-[3px] border border-line bg-white px-6 py-8 shadow-[0_8px_40px_rgb(49_52_45_/_0.05)] sm:px-12 sm:py-12">
            <TextEditor
              key={article.updated_at}
              article={article}
              onCancel={() => guarded(stopEditing)}
              onSaved={handleTextSaved}
              onDirtyChange={handleEditorDirtyChange}
              onReload={reloadLatest}
            />
          </main>
        </div>
      )}

      {article && !isEditing && (
        <div className="grid justify-center gap-5 p-6 lg:grid-cols-[minmax(500px,810px)_344px]">
          <main className="rounded-[3px] border border-line bg-white px-6 py-10 shadow-[0_8px_40px_rgb(49_52_45_/_0.05)] sm:px-16 sm:py-16">
            {article.song ? (
              <SongHeader title={article.title} song={article.song} />
            ) : (
              <h1 className="my-3 max-w-[600px] text-[clamp(30px,3.4vw,44px)] leading-tight tracking-tight">
                {article.title ?? 'Untitled'}
              </h1>
            )}
            <div className="my-8 flex items-center gap-2 text-action">
              <span className="h-px flex-1 bg-line" />
            </div>

            {analysisQuery.isPending && (
              <p className="text-sm text-muted" role="status">
                Analyzing text…
              </p>
            )}
            {analysisQuery.isError && (
              <p className="text-sm text-danger" role="alert">
                Couldn't analyze this text. Please try again later.
              </p>
            )}
            {analysisQuery.data && codePointIndex && (
              <ArticleText
                originalText={article.original_text}
                codePointIndex={codePointIndex}
                tokens={tokens}
                separableVerbs={analysisQuery.data.separable_verbs}
                activeTokenIndex={activeTokenIndex}
                selection={selection}
                savedTokenIndices={savedTokenIndices}
                highlightedTokenIndices={highlightedTokens}
                wordRefs={wordRefs}
                onWordClick={handleWordClick}
                onWordMouseDown={handleWordMouseDown}
                onWordMouseEnter={handleWordMouseEnter}
                onKeyDown={handleKeyDown}
              />
            )}

            <div aria-live="polite" className="sr-only">
              {announcement}
            </div>
            {selectionNotice && (
              <p role="status" className="mt-4 text-center text-[11px] text-muted">
                {selectionNotice}
              </p>
            )}
            {wordTokenIndices.length === 0 && analysisQuery.data && (
              <p className="text-sm text-muted">This text has no selectable words.</p>
            )}
          </main>

          {selection && analysisQuery.data && codePointIndex && articleId && (
            <WordDetailPanel
              key={`${selection.startTokenIndex}-${selection.endTokenIndex}`}
              articleId={articleId}
              articleKind={article.kind}
              originalText={article.original_text}
              codePointIndex={codePointIndex}
              tokens={tokens}
              selection={selection}
              separableVerbs={analysisQuery.data.separable_verbs}
              savedWord={savedWord}
              song={article.song}
              songDeckId={article.song_deck_id ?? null}
              savedWordsCount={savedWordsCount}
              translationDisabled={translationDisabled}
              onTranslationUnavailable={() => setTranslationDisabled(true)}
              onSaved={() => vocabularyOccurrencesQuery.refetch()}
              onToast={setToast}
              onClose={closePanel}
            />
          )}
          {showSavedWords && !selection && articleId && (
            <SavedWordsPanel
              articleId={articleId}
              kind={article.kind}
              occurrences={occurrences}
              onJump={jumpToSavedWord}
              onClose={() => setShowSavedWords(false)}
            />
          )}
        </div>
      )}
      {pendingLeave && (
        <Dialog
          title="Discard your changes?"
          onClose={() => setPendingLeave(null)}
          actions={
            <>
              <Button variant="secondary" data-autofocus onClick={() => setPendingLeave(null)}>
                Keep editing
              </Button>
              <Button
                onClick={() => {
                  const leave = pendingLeave
                  setPendingLeave(null)
                  setEditorDirty(false)
                  leave()
                }}
              >
                Discard
              </Button>
            </>
          }
        >
          Your edits to this {article?.kind === 'song' ? 'song' : 'text'} haven't been saved.
        </Dialog>
      )}
      {toast && (
        <Toast
          message={toast.message}
          action={toast.action}
          durationMs={toast.durationMs}
          onDismiss={dismissToast}
        />
      )}
    </div>
  )
}
