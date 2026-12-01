import type { ArticleKind } from '../../types/article'

export function savedWordsButtonLabel(kind: ArticleKind): string {
  return kind === 'song' ? 'Words from this song' : 'Words from this text'
}

export function editTextLabel(kind: ArticleKind): string {
  return kind === 'song' ? 'Edit lyrics' : 'Edit text'
}

export const TEXT_CONFLICT_MESSAGE = 'This text changed elsewhere. Reload to edit the latest version.'
