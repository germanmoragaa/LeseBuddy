# Known NLP pipeline limitations

Found and confirmed empirically against the real `de_core_news_md` model (not hypothetical).
Not asserted in `test_nlp_analyze.py` — documented here instead of hidden, per
docs/blueprint.md section 11 ("track known failure cases instead of treating every response
as correct").

## Predicative adjectives are tagged `ADV`, not `ADJ`

`"Er ist sehr glücklich."` → `glücklich` comes back as `pos=ADV` (fine-grained tag `ADJD`),
not `ADJ`. This follows the German TIGER/STTS annotation scheme's own distinction: `ADJA`
(attributive, inflected, pre-nominal — `"ein großes Haus"`) maps to the coarse tag `ADJ`,
while `ADJD` (predicative/adverbial use — `"das Haus ist groß"`) maps to `ADV`. It's correct
per the scheme, but a learner selecting `glücklich` in `"Er ist glücklich"` and seeing it
labeled "Adverb" instead of "Adjective" would reasonably find that confusing. Not something
our pipeline can fix without overriding the model's own tagging convention — flagged here
instead.

## `anfangen` + `zu`-infinitive isn't detected as a separable verb

`"Da fing sie an zu weinen."` — the particle `an` gets `dep_="pm"` (not `"svp"`) with
`"weinen"` (the infinitive) as its head, not `"fing"` (the finite verb our matcher expects).
Our detector requires `dep_ == "svp"`, so this construction produces no `SeparableVerb` entry
at all — a false negative by design, not a crash. The classic split/fronted pattern this
feature targets (`"Ich rufe dich morgen an."`, `"Der Zug fährt um acht ab."`) is unaffected.

## A coordinated clause can cause a false-positive separable-verb attachment

Found during the manual walkthrough against a real seeded article, not constructed as a test
case: `"Wir setzen uns auf eine Bank und essen zusammen."` ("We sit down on a bench and eat
together.") The parser attaches `zusammen` to `setzen` (`dep_="svp"`, `tag_="PTKVZ"`, head
`"setzen"`), producing the separable verb `"zusammensetzen"` ("to convene/get together") — a
real German verb, just the wrong reading here. The intended parse has `zusammen` as a plain
adverb modifying the *second*, coordinated verb `essen` ("eat together"), not `setzen`. Our
detector has no way to tell these apart; it trusts the parser's attachment. Coordinated
clauses sharing an implied subject/object across "und" are a plausible source of more cases
like this — not something this feature can fully rule out.

## A mistagged sentence-initial verb can corrupt the combined lemma

`"Mach dich auf, bevor es heiß wird."` — the particle attachment itself is found correctly
(`auf`: `dep_="svp"`, `tag_="PTKVZ"`, head `"Mach"`), but the parser tags capitalized,
sentence-initial `"Mach"` as a proper noun (`pos=PROPN`, `tag=NE`) instead of the imperative
verb `machen`. Its `lemma_` stays `"Mach"` rather than normalizing to `"mach"`/`"machen"`, so
the computed combined lemma (`particle.lemma_.lower() + verb.lemma_.lower()`) comes out as
`"aufmach"`, not the correct infinitive `"aufmachen"`. The particle-attachment detection and
the lemma-quality problem are two independent failure modes that happen to show up in the
same sentence here.

## Apostrophe contractions: what the normalizer can't fix

Since analysis version 2, words with an apostrophe are expanded before spaCy runs
(`app/services/nlp/contractions.py`; the invented lines in `nlp_eval.json` now pass). Before that,
`"rauskomm'n"`, `"mei'm"` and `"spiel'n"` came back as `PROPN` with the contraction as their
"lemma", and `"hab'"`/`"zähl'"` were split into a verb plus a stray `'` punctuation token. What
remains:

- **Uncontracted colloquial forms are untouched.** `"Mit mei'm Herz lauf ich los."` fixes
  `mei'm`, but `lauf` (no apostrophe) stays unlemmatized, so the separable verb comes out as
  `"loslauf"`. Only words containing an apostrophe are ever normalized.
- **The first dictionary-confirmed candidate wins, not the best reading.** `X'` tries `Xe` before
  `X`, so an imperative `"geh'"` becomes `"gehe"`, not `"geh"`. The lemma (`gehen`) is the same,
  so this rarely matters to a learner, but the detected morphology can be off.
- **`'n` always means `ein`.** In speech it can also stand for `den`/`einen` (`"hab 'n Plan"`).
  The override can't tell them apart.
- **Words missing from the dictionary stay contracted.** A slang verb with no Wiktionary entry
  or form keeps its original spelling, and spaCy guesses as before (usually `PROPN`). That's a
  deliberate choice: an unconfirmed expansion would be a guess presented as a fact.
- **The capitalized-verb lemma repair only covers expanded tokens.** `"Ruf' mich an"` and
  `"Komm' ..."` get a proper lemma (`rufen`, `kommen`) from a lower-cased second pass. The
  apostrophe-free `"Mach dich auf"` case above is deliberately left as it was, so texts without
  contractions analyse exactly as before.
