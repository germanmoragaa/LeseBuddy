from pydantic import BaseModel, ConfigDict, computed_field, model_validator

from app.models.dictionary_entry import DATASET_NOUN_POS

# Standard nominative article per spaCy/dictionary gender code. The only exception - a
# plurale-tantum noun with no gender at all still getting "die" - is handled in `article`
# below, not here, since it has nothing to do with gender.
GENDER_TO_ARTICLE = {"Masc": "der", "Fem": "die", "Neut": "das"}


class DictionaryTranslationRead(BaseModel):
    text: str
    sense_label: str | None = None


class DictionaryEntryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    pos: str
    gender: str | None
    plural_only: bool
    plural: str | None
    glosses: list[str]
    # Deliberately NOT named "source" — the ORM model already has a `source` column holding
    # the dataset provenance (e.g. "kaikki-de-extract"), and from_attributes validation would
    # silently pick that up instead of this field's intended "dictionary" UI label.
    source_label: str = "dictionary"
    # The entry's dictionary translations in the caller's translation language (by sense,
    # source order within a sense); filled by the endpoint, empty when that language isn't
    # imported. Shown as "Other meanings" next to the contextual DeepL translation.
    translations: list[DictionaryTranslationRead] = []

    @model_validator(mode="after")
    def _plural_for_nouns_only(self) -> "DictionaryEntryRead":
        # Defense in depth: a verb's "plural" is an inflected form ("wisset!"), never shown.
        if self.pos != DATASET_NOUN_POS:
            self.plural = None
        return self

    @computed_field  # type: ignore[prop-decorator]
    @property
    def article(self) -> str | None:
        """Nominative article (der/die/das) derived from gender, or "die" for a
        plurale-tantum noun that has no gender at all (e.g. "Eltern"). None when neither is
        known - never guessed."""
        if self.gender is not None:
            return GENDER_TO_ARTICLE.get(self.gender)
        if self.plural_only:
            return "die"
        return None


class DictionaryLookupResponse(BaseModel):
    lemma: str
    pos_detected: str
    is_separable_verb: bool
    entry: DictionaryEntryRead | None
