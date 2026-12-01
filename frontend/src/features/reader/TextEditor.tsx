import { useMutation } from '@tanstack/react-query'
import { Lock, Sparkles } from 'lucide-react'
import { useEffect, useId, useState } from 'react'

import { Button } from '../../components/Button'
import { Dialog } from '../../components/Dialog'
import { ApiError, isApiErrorDetail, previewArticleText, updateArticleText } from '../../lib/api'
import type { Article, ArticleTextImpact, ArticleTextUpdatePayload } from '../../types/article'
import { TEXT_CONFLICT_MESSAGE, editTextLabel } from './readerLabels'

// Mirrors the backend's ARTICLE_TEXT_MAX_LENGTH (and AddSongDialog's limit).
const TEXT_MAX_LENGTH = 50_000

function errorCode(error: unknown): string | null {
  if (error instanceof ApiError && isApiErrorDetail(error.detail)) return error.detail.code
  return null
}

function errorMessage(error: unknown): string {
  switch (errorCode(error)) {
    case 'article_text_conflict':
      return TEXT_CONFLICT_MESSAGE
    case 'lyrics_empty':
      return 'Nothing is left once lyrics-page leftovers are removed. Paste the lyrics themselves.'
    case 'text_too_long':
      return 'This text is too long.'
    case 'metadata_read_only':
      return "This song's title and artist come from Genius and can't be changed."
    default:
      return "Couldn't save your changes. Please try again."
  }
}

const fieldClass =
  'w-full rounded-sm border border-line px-3 py-2 text-[13px] text-ink outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action'

interface TextEditorProps {
  article: Article
  onCancel: () => void
  onSaved: (article: Article) => void
  // Reports unsaved changes, so the Reader can guard its own navigation.
  onDirtyChange: (dirty: boolean) => void
  // After a 409: drop these edits and load the latest version.
  onReload: () => void
}

/**
 * Edits a song's lyrics (or a text) after saving. Save first asks the backend what the edit
 * would do to the saved words (a dry run): if any would be lost, a dialog lists them before
 * anything is written; otherwise it saves straight away.
 */
export function TextEditor({ article, onCancel, onSaved, onDirtyChange, onReload }: TextEditorProps) {
  const textId = useId()
  const isSong = article.kind === 'song'
  // Manually entered songs only: Genius metadata stays read-only.
  const metadataEditable = isSong && article.song?.genius_linked === false
  const initialTitle = article.song?.title ?? article.title ?? ''
  const initialArtist = article.song?.primary_artist ?? ''

  const [text, setText] = useState(article.original_text)
  const [title, setTitle] = useState(initialTitle)
  const [artist, setArtist] = useState(initialArtist)
  const [lostImpact, setLostImpact] = useState<ArticleTextImpact | null>(null)

  const dirty =
    text !== article.original_text ||
    (metadataEditable && (title.trim() !== initialTitle || artist.trim() !== initialArtist))
  const isTooLong = text.length > TEXT_MAX_LENGTH
  const lineCount = text.length === 0 ? 0 : text.split('\n').length
  const canSave =
    dirty && text.trim().length > 0 && !isTooLong && (!metadataEditable || (!!title.trim() && !!artist.trim()))

  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])

  // Closing the tab or reloading with unsaved edits asks first. (In-app navigation is
  // guarded by the Reader; the router isn't a data router, so useBlocker isn't available.)
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  function payload(): ArticleTextUpdatePayload {
    return {
      text,
      // Exactly as the API sent it - never through Date (microseconds would be lost).
      expected_updated_at: article.updated_at,
      ...(metadataEditable ? { title: title.trim(), artist: artist.trim() } : {}),
    }
  }

  const saveMutation = useMutation({
    mutationFn: (body: ArticleTextUpdatePayload) => updateArticleText(article.id, body),
    onSuccess: (updated) => {
      onDirtyChange(false)
      onSaved(updated)
    },
  })

  const previewMutation = useMutation({
    mutationFn: (body: ArticleTextUpdatePayload) => previewArticleText(article.id, body),
    onSuccess: (impact, body) => {
      if (impact.lost.length > 0) setLostImpact(impact)
      else saveMutation.mutate(body)
    },
  })

  const error = saveMutation.error ?? previewMutation.error
  const isConflict = errorCode(error) === 'article_text_conflict'
  const isBusy = previewMutation.isPending || saveMutation.isPending

  function save() {
    saveMutation.reset()
    previewMutation.mutate(payload())
  }

  return (
    <div>
      <span className="text-[10px] font-extrabold uppercase tracking-wide text-action">
        {editTextLabel(article.kind)}
      </span>
      <h1 className="mt-1 mb-5 text-[clamp(24px,2.6vw,32px)] leading-tight tracking-tight">
        {article.song?.title ?? article.title ?? 'Untitled'}
      </h1>

      {metadataEditable && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <label className="block text-[11px] font-bold">
            Title
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={255}
              className={`mt-1 ${fieldClass}`}
            />
          </label>
          <label className="block text-[11px] font-bold">
            Artist
            <input
              value={artist}
              onChange={(event) => setArtist(event.target.value)}
              maxLength={255}
              className={`mt-1 ${fieldClass}`}
            />
          </label>
        </div>
      )}

      <label htmlFor={textId} className="mb-1.5 block text-[11px] font-bold">
        {isSong ? 'Lyrics' : 'Text'}
      </label>
      <textarea
        id={textId}
        value={text}
        onChange={(event) => setText(event.target.value)}
        autoFocus
        spellCheck={false}
        className="min-h-[60vh] w-full resize-y rounded-sm border border-line px-4 py-3.5 font-serif text-[16px] leading-[1.7] text-ink outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
      />
      <small className="mt-1 block text-right text-[10px] text-muted">
        {lineCount} {lineCount === 1 ? 'line' : 'lines'}
      </small>

      <div className="mt-3 grid gap-2">
        {isSong && (
          <p className="m-0 flex gap-2 rounded-sm bg-accent-soft p-3 text-[11px] text-ink">
            <Sparkles size={14} aria-hidden="true" className="mt-px shrink-0" />
            <span>
              Leftovers copied from a lyrics page ("12 Contributors", "Embed", "You might also
              like") are removed automatically when you save.
            </span>
          </p>
        )}
        <p className="m-0 flex gap-2 rounded-sm bg-surface-mint p-3 text-[11px] text-ink">
          <Lock size={14} aria-hidden="true" className="mt-px shrink-0" />
          <span>
            Saved words move with your edits. A word that can't be found in the new text any more
            is removed from it but stays in My vocabulary; you'll be asked before that happens.
          </span>
        </p>
      </div>

      {isTooLong && (
        <p role="alert" className="mt-3 text-[11px] text-danger">
          The text is too long ({text.length.toLocaleString()} characters). Please keep it under{' '}
          {TEXT_MAX_LENGTH.toLocaleString()} characters.
        </p>
      )}
      {error && (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-sm bg-surface-coral px-3.5 py-2.5 text-[11px] text-danger"
        >
          <span>{errorMessage(error)}</span>
          {isConflict && (
            <Button variant="secondary" onClick={onReload}>
              Reload
            </Button>
          )}
        </div>
      )}

      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={isBusy}>
          Cancel
        </Button>
        <Button onClick={save} disabled={!canSave || isBusy}>
          {isBusy ? 'Saving…' : 'Save changes'}
        </Button>
      </div>

      {lostImpact && (
        <Dialog
          title={
            lostImpact.lost.length === 1
              ? '1 saved word will be removed'
              : `${lostImpact.lost.length} saved words will be removed`
          }
          onClose={() => setLostImpact(null)}
          actions={
            <>
              <Button variant="secondary" data-autofocus onClick={() => setLostImpact(null)}>
                Keep editing
              </Button>
              <Button
                onClick={() => {
                  setLostImpact(null)
                  saveMutation.mutate(payload())
                }}
              >
                Save anyway
              </Button>
            </>
          }
        >
          <p className="m-0">
            These can't be found in the new text any more, so they'll be removed from it. They
            stay in My vocabulary.
          </p>
          <ul className="mt-3 max-h-[220px] list-none overflow-y-auto p-0">
            {lostImpact.lost.map((lost, index) => (
              <li key={`${lost.word}-${index}`} className="border-b border-line py-1.5 last:border-b-0">
                <strong className="text-ink">{lost.word}</strong>
                {lost.line && <span className="block truncate text-[11px]">{lost.line}</span>}
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </div>
  )
}
