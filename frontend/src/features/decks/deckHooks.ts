import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import {
  addItemsToDeck,
  createDeck,
  createSongDeck,
  deleteDeck,
  listDecks,
  removeItemFromDeck,
  updateDeck,
} from '../../lib/api'
import type { Article } from '../../types/article'
import type { DeckCreatePayload, DeckListResponse, DeckUpdatePayload } from '../../types/deck'

export function useDecks() {
  return useQuery({ queryKey: ['decks'], queryFn: listDecks })
}

export function useCreateDeck() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: DeckCreatePayload) => createDeck(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['decks'] })
    },
  })
}

// One-click song deck (POST /decks/from-article/{id}). The backend already adds the words
// saved from this song, so their vocabulary entries change too.
export function useCreateSongDeck(articleId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => createSongDeck(articleId),
    onSuccess: (result) => {
      // The Reader's article query key; song_deck_id is set right away, then refetched.
      queryClient.setQueryData<Article>(['article', articleId], (article) =>
        article ? { ...article, song_deck_id: result.deck.id } : article,
      )
      // Shown (and checked) at once instead of after the refetch below.
      queryClient.setQueryData<DeckListResponse>(['decks'], (list) =>
        list && !list.items.some((deck) => deck.id === result.deck.id)
          ? { ...list, items: [...list.items, result.deck] }
          : list,
      )
      queryClient.invalidateQueries({ queryKey: ['decks'] })
      queryClient.invalidateQueries({ queryKey: ['article', articleId] })
      queryClient.invalidateQueries({ queryKey: ['articles'] })
      queryClient.invalidateQueries({ queryKey: ['vocabulary'] })
      queryClient.invalidateQueries({ queryKey: ['vocabulary-item'] })
      queryClient.invalidateQueries({ queryKey: ['reviews'] })
    },
  })
}

export function useRenameDeck() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ deckId, payload }: { deckId: string; payload: DeckUpdatePayload }) =>
      updateDeck(deckId, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['decks'] })
    },
  })
}

export function useDeleteDeck() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (deckId: string) => deleteDeck(deckId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['decks'] })
      queryClient.invalidateQueries({ queryKey: ['vocabulary'] })
      queryClient.invalidateQueries({ queryKey: ['reviews'] })
    },
  })
}

export function useAddItemsToDeck() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      deckId,
      vocabularyItemIds,
    }: {
      deckId: string
      vocabularyItemIds: string[]
    }) => addItemsToDeck(deckId, vocabularyItemIds),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['decks'] })
      queryClient.invalidateQueries({ queryKey: ['vocabulary'] })
      queryClient.invalidateQueries({ queryKey: ['vocabulary-item'] })
      queryClient.invalidateQueries({ queryKey: ['reviews'] })
    },
  })
}

export function useRemoveItemFromDeck() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ deckId, vocabularyItemId }: { deckId: string; vocabularyItemId: string }) =>
      removeItemFromDeck(deckId, vocabularyItemId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['decks'] })
      queryClient.invalidateQueries({ queryKey: ['vocabulary'] })
      queryClient.invalidateQueries({ queryKey: ['vocabulary-item'] })
      queryClient.invalidateQueries({ queryKey: ['reviews'] })
    },
  })
}
