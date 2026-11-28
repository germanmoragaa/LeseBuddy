import { formatRelativeTime } from '../../../lib/relativeTime'
import type { ArticleKindCounts, ArticleListItem } from '../../../types/article'
import { artistAndYear } from '../../songs/songFormat'

export function itemTitle(article: ArticleListItem): string {
  return article.title ?? article.song?.title ?? 'Untitled text'
}

// Accessible name for the item's link: "Nachtlicht by Die Erfundenen".
export function itemLabel(article: ArticleListItem): string {
  const title = itemTitle(article)
  return article.song ? `${title} by ${article.song.primary_artist}` : title
}

export function itemSubtitle(article: ArticleListItem): string {
  return article.song ? artistAndYear(article.song) : `Text · ${article.word_count} words`
}

export function savedWordsLabel(count: number): string {
  return `${count} ${count === 1 ? 'word' : 'words'} saved`
}

export function activityLabel(article: ArticleListItem, now?: Date): string {
  return article.last_opened_at
    ? `Opened ${formatRelativeTime(article.last_opened_at, now)}`
    : `Added ${formatRelativeTime(article.created_at, now)}`
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

// "12 songs · 3 texts"
export function countsSummary(counts: ArticleKindCounts): string {
  return `${plural(counts.song, 'song', 'songs')} · ${plural(counts.text, 'text', 'texts')}`
}

// Confirmation copy: what deleting keeps.
export function keepsWordsSentence(savedWords: number, plural = false): string {
  if (savedWords === 0) return "This can't be undone."
  const words = savedWords === 1 ? 'The 1 word' : `The ${savedWords} words`
  return `${words} you saved from ${plural ? 'them' : 'it'} stay in your vocabulary.`
}
