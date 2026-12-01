import type { VocabularySource } from '../../types/vocabulary'

export function sourceTitle(source: VocabularySource): string {
  return source.song?.title ?? source.title ?? 'Untitled text'
}

// My vocabulary filtered to the words saved from one song or text. The filter lives in the
// URL (?song=<article id>), so these links survive reloads and can be shared or bookmarked.
export function vocabularyForArticlePath(articleId: string): string {
  return `/app/vocabulary?${new URLSearchParams({ song: articleId }).toString()}`
}
