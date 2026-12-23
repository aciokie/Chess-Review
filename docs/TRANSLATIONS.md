# Interface languages

Chess Review is in **English** by default. `lib/i18n/languages.js` lists the 16 supported
languages (id, native name, flag from `flags/<code>.svg`). The picker lives in the popup
footer; the choice is stored under its own `language` key — never inside `settings` — so
"Reset all …" buttons and release resets cannot touch it. The browser's language is never
used to guess one, and there is no first-use prompt.

**Fork port status.** The engine, the workspace catalog, the **settings catalogs**, the
**engine-explanation phrasebooks** and `lib/i18n/site-labels.js` are ported; the **toolbar
popup**, the **analysis workspace + settings UI**, the **toolbar tooltip** and the
**content-script button labels on both sites** (chess.com + Lichess) are wired. Still not
ported/wired:

- wiring the **Progress page**, upstream's first-choice **notice card** (the "translations
  are new — help us" card shown once per language), and catalog rows for strings the fork
  added after the upstream port (badge settings, Dopamine, the archive, the tour — they fall
  back to English until rows exist; `tests/i18n.test.mjs` locks the row shapes). The fork's
  preview-card copy (its REASONS strings, "Game review preview", …) diverged from upstream's
  card and needs its own rows before those translate. One more small gap: the Lichess
  button's failure-**title** tooltip (`btn.title`, only on the rare "extension didn't
  confirm" path) stays English — the fork's controller has no title-source tracking (the
  chess.com side has no titles at all).

  **Rows-batch scoping (2026-12-22, for the next session):** the catalog is a `String.raw`
  block of pipe-separated 16-column rows (English source first; an empty cell falls back to
  English; `#` comments), and a `# Fork toolbar-popup slice` section already carries 32
  complete fork-only rows — new fork rows follow that pattern. `lib/i18n/workspace.js`
  translates **text nodes AND attributes** (`title`, `aria-label`, `placeholder`, `alt`,
  `aria-description`), so attribute copy needs rows too. Inventory so far — badge settings
  (`analysis.js` ~7452-7566): the hint, "Appearance" + the BADGE_APPEARANCES names and their
  descriptions, "Badge preview", "Number notation (default)", the CATEGORY_SYMBOLS emblem
  names + " (default)", "Number font" + its note + the BADGE_FONTS names/style descriptions
  (font NAMES are proper nouns — do not translate them; the style words are the translatable
  part), the "Checkmate" picker label + CHECKMATE_BADGES names, and the aria-labels
  ("… badge: …", "… badge symbol", "Number font", "Checkmate marker"). Traps: move-grade
  names (Brilliant…Blunder) must NEVER become rows; the source column must byte-match the
  rendered text (em dash vs hyphen, `…` vs `...`, `’` vs `'`). The tour
  (`lib/learning-announcement.js`) is only 5 strings (2 step titles, 2 step texts, "Got it")
  but LOW impact — a fresh install has no saved language yet, so the tour shows in English
  anyway; do it last or skip. The dynamic dots aria-label (`Step 1 of 2`) would need
  placeholder machinery — skip it. Dopamine/review-mode and archive strings still need their
  inventory pass.

Wired 2026-12-22: the settings catalogs (`lib/i18n/messages/<id>.js`, upstream's verbatim —
the placeholders are gone), the **engine-explanation phrasebooks** (`lib/i18n/explanations/<id>.js`
+ `shared.js`, upstream's verbatim; `explainMove` receives the loaded phrasebook and stays
English when none loads) and the **analysis page**: the flag toggle beside Settings opens
the 16-language list, choosing applies in place (the game and layout stay exactly as they
are), startup loads the saved choice, and `storage.onChanged` follows the popup's picker
across tabs. The **toolbar tooltip** follows too (upstream's `localizeToolbar` in
`background.js`; the manifest title is the English fallback), and so do the **injected
game-page button labels**: the background's `reviewButtonLanguage` handler sends only the
extension-owned `SITE_LABELS` into the isolated world, the preview controller tracks each
button's English source and repaints on a language change (`setLabel`), and `content.js`
routes every label through `setReviewLabel` — browser-proven ("Analyze with Chess Review" →
"Mit Chess Review analysieren" → back). The choice lives under its own `language` key —
never inside `settings`.

Strings a catalog does not cover fall back to English — a half-covered page still works;
it just shows English for the missing rows.

## What is translated today (popup)

Buttons, status lines, hints, placeholders and aria-labels the popup renders, including the
recent-games rows: result badges (`Win`/`Loss`/`Draw`), time classes (`Blitz`/`Rapid`/…),
`{0} move(s)`, and the loaded-games templates. Text rendered after the language is applied is
translated too — the localization engine (`lib/i18n/workspace.js`) observes the DOM, keeps
the English source of every node in a WeakMap, and re-renders on a live language switch.

Some text stays English on purpose:

- **Move grades** (Brilliant, Great, Best, Excellent, Good, Book, Inaccuracy, Mistake, Miss,
  Blunder). These names match the review badges; `tests/i18n.test.mjs` fails if one becomes a
  catalog row.
- **Names**: brand/site names (Chess.com, Lichess, Chess Review), coach characters, piece
  sets, font families, Stockfish builds, and the picker's native language names (its row is
  `translate="no"`).

## How a language is chosen and applied

1. The picker writes `language` to extension local storage.
2. `loadLanguage(id)` dynamically imports that language's catalog **only when chosen**
   (English is built in and never loads one). It resolves `true` when ready, `false` when the
   language is unknown or its catalog could not be loaded — the interface then stays English,
   the choice is not applied, and startup carries on. It never rejects.
3. `createTranslator(id)` gives the English translator for any language whose catalog is not
   loaded, so a broken catalog can never affect a working one.
4. Other open tabs follow the choice through `storage.onChanged`.

Error safety: entries that are not non-empty strings are dropped, surrounding whitespace is
preserved, and any error while translating shows the English text instead.

## Files

| File | Purpose |
| --- | --- |
| `lib/i18n/languages.js` | Supported languages: id, native name, flag; the `language` storage key. |
| `lib/i18n/index.js` | Loads catalogs; `t`/`text`/`format`/`localize`/`workspace` on the translator. |
| `lib/i18n/messages/en.js` | English base catalog (empty until the settings slice ports the strings). |
| `lib/i18n/messages/<id>.js` | The 15 non-English placeholder catalogs — empty on purpose; the settings slice fills them (English fallback covers the gap). |
| `lib/i18n/workspace-messages.js` | The workspace/popup copy: one row per string, 16 columns — English source plus one column per workspace language. |
| `lib/i18n/workspace.js` | The localization engine: translates a rendered subtree in place, keeps English sources for live switches. |
| `lib/i18n/playstyle.js` | Playstyle-label phrasing on top of the workspace catalog. |
| `tests/i18n.test.mjs` | Defaults, fallback, broken catalogs, templates, and the grade-name guard. |
| `tests/popup-language.test.mjs` | The real popup.js/popup.html in JSDOM: picker, storage, live translation, templates. |

## Adding a string

Workspace rows use `|` to separate columns; **every column must be filled or left empty
(empty falls back to English)**. The English source column must byte-match what the DOM
renders — em dashes, ellipses (`…` vs `...`), apostrophes (`'` vs `’`) included; a mismatch
fails silently (the row never matches). Keep `{0}`, `{1}` placeholders in all columns —
captured values are inserted verbatim, so names, moves and ratings stay intact. When the same
English has two meanings, use `context` (see upstream's `docs/TRANSLATIONS.md` for the
pattern) — the fork's `text()` path is dormant until the settings slice.

After adding rows: `node --test tests/i18n.test.mjs` (shape + grade guard) and
`node --test tests/popup-language.test.mjs` (the popup actually renders them).

## Adding a language

The workspace catalog has a fixed column per `WORKSPACE_LANGUAGES` entry, so a new language
means adding a column (a coordinated edit of `languages.js` and every row) — deliberately
heavy. The 15 non-English languages are all present; prefer adding a **string** to all
languages over adding a language.

## Engine explanations (when ported)

`lib/move-explanation.js` finds the facts about a move and asks a phrasebook
(`lib/i18n/explanations/<id>.js`) to word them; English is never a phrasebook, and any error
shows the English explanation. Upstream's `docs/TRANSLATIONS.md` describes the phrasebook
format (message ids, `ing`/`act`/`line` forms, two-line limit, Arabic wrap isolation) —
follow it when the phrasebooks are ported.
