import uuid
from collections.abc import Callable
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from app.api.deps import get_clock, get_current_verified_user
from app.core.db import get_db
from app.models import Deck, User
from app.schemas.deck import (
    DeckCreateRequest,
    DeckFromArticleRequest,
    DeckFromArticleResponse,
    DeckItemsAddRequest,
    DeckListItem,
    DeckListResponse,
    DeckRead,
    DeckUpdateRequest,
)
from app.services.article_service import get_article_for_user
from app.services.deck_service import (
    ArticleNotSongError,
    DeckNameTakenError,
    VocabularyItemsNotOwnedError,
    add_items_to_deck,
    create_deck,
    create_deck_from_article,
    delete_deck,
    get_deck_for_user,
    get_deck_with_counts_for_user,
    list_decks_for_user,
    remove_item_from_deck,
    update_deck,
)

router = APIRouter(prefix="/api/v1/decks", tags=["decks"])


def _name_conflict() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail=[
            {
                "loc": ["body", "name"],
                "msg": "A deck with this name already exists.",
                "type": "value_error.conflict",
            }
        ],
    )


def _not_found() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Deck not found")


def _to_list_item(deck: Deck, total_count: int, due_count: int) -> DeckListItem:
    return DeckListItem(
        **DeckRead.model_validate(deck).model_dump(), total_count=total_count, due_count=due_count
    )


def _get_or_404(db: Session, user: User, deck_id: uuid.UUID) -> Deck:
    deck = get_deck_for_user(db, user, deck_id)
    if deck is None:
        raise _not_found()
    return deck


@router.post("", status_code=status.HTTP_201_CREATED, response_model=DeckListItem)
def create(
    data: DeckCreateRequest,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> DeckListItem:
    try:
        deck = create_deck(db, user, data.name, data.description)
    except DeckNameTakenError:
        raise _name_conflict() from None
    return _to_list_item(deck, total_count=0, due_count=0)


@router.post(
    "/from-article/{article_id}",
    status_code=status.HTTP_201_CREATED,
    response_model=DeckFromArticleResponse,
    responses={200: {"description": "The song deck already existed and is returned as is."}},
)
def create_from_article(
    article_id: uuid.UUID,
    response: Response,
    data: DeckFromArticleRequest | None = None,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    now_fn: Callable[[], datetime] = Depends(get_clock),
) -> DeckFromArticleResponse:
    """One-click song deck: 201 with the new deck, or 200 with the existing one (idempotent).
    The body is optional; include_saved_words defaults to true."""
    article = get_article_for_user(db, user, article_id)
    if article is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Article not found")
    include_saved_words = data.include_saved_words if data is not None else True
    try:
        deck, added_count, created = create_deck_from_article(
            db, user, article, include_saved_words=include_saved_words
        )
    except ArticleNotSongError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "article_not_song",
                "message": "Song decks can only be created from songs.",
            },
        ) from None
    except DeckNameTakenError:
        raise _name_conflict() from None

    if not created:
        response.status_code = status.HTTP_200_OK
    with_counts = get_deck_with_counts_for_user(db, user, deck.id, now_fn())
    assert with_counts is not None  # just created or found for this user
    return DeckFromArticleResponse(
        deck=_to_list_item(*with_counts), added_count=added_count, created=created
    )


@router.get("", response_model=DeckListResponse)
def list_decks(
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    now_fn: Callable[[], datetime] = Depends(get_clock),
) -> DeckListResponse:
    rows = list_decks_for_user(db, user, now_fn())
    return DeckListResponse(items=[_to_list_item(deck, total, due) for deck, total, due in rows])


@router.get("/{deck_id}", response_model=DeckListItem)
def get_deck(
    deck_id: uuid.UUID,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    now_fn: Callable[[], datetime] = Depends(get_clock),
) -> DeckListItem:
    result = get_deck_with_counts_for_user(db, user, deck_id, now_fn())
    if result is None:
        raise _not_found()
    deck, total, due = result
    return _to_list_item(deck, total, due)


@router.patch("/{deck_id}", response_model=DeckRead)
def patch_deck(
    deck_id: uuid.UUID,
    data: DeckUpdateRequest,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> DeckRead:
    deck = _get_or_404(db, user, deck_id)
    try:
        updated = update_deck(db, deck, data.model_dump(exclude_unset=True))
    except DeckNameTakenError:
        raise _name_conflict() from None
    return DeckRead.model_validate(updated)


@router.delete("/{deck_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(
    deck_id: uuid.UUID,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> None:
    deck = _get_or_404(db, user, deck_id)
    delete_deck(db, deck)


@router.post("/{deck_id}/items", status_code=status.HTTP_204_NO_CONTENT)
def add_items(
    deck_id: uuid.UUID,
    data: DeckItemsAddRequest,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> None:
    deck = _get_or_404(db, user, deck_id)
    try:
        add_items_to_deck(db, user, deck, data.vocabulary_item_ids)
    except VocabularyItemsNotOwnedError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Vocabulary item not found"
        ) from None


@router.delete("/{deck_id}/items/{vocabulary_item_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_item(
    deck_id: uuid.UUID,
    vocabulary_item_id: uuid.UUID,
    user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> None:
    deck = _get_or_404(db, user, deck_id)
    remove_item_from_deck(db, deck, vocabulary_item_id)
