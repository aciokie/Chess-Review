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
  are new — help us" card shown once per language), and the **remaining settings-row batches**
  (the Visual / Engine / Sound / Developer categories' contents — the Review & Coach category
  and the category picker are done, see below; also the archive, the tour, the badge-symbol
  emblem names — `tests/i18n.test.mjs` locks the row shapes). The fork's preview-card copy
  (its REASONS strings, "Game review preview", …) diverged from upstream's card and needs its
  own rows before those translate. One more small gap: the Lichess button's failure-**title**
  tooltip (`btn.title`, only on the rare "extension didn't confirm" path) stays English — the
  fork's controller has no title-source tracking (the chess.com side has no titles at all).

  **The settings panel is translated (2026-12-22, slice 14 — FIXED-BUGS #27).** The fork never
  ported upstream's render-time `settingsText()` (so the settings catalogs' `text` tables had no
  consumer), and `lib/i18n/workspace.js` excluded `#settings` from the live DOM pass — the whole
  panel was English-only in all 15 languages. The fix lifts `#settings` from `EXCLUDED` (a
  commented fork deviation — the render-time fight upstream avoids cannot happen without
  `settingsText`) and adds a `# Fork settings slice` to `lib/i18n/workspace-messages.js`: 40 rows
  × 15 languages covering the **Review & Coach category** (section titles, row labels, options,
  hints, reset) and the **settings category picker** (names, descriptions, region aria-labels).
  Existing rows ("Coach", "Insights", "Engine", "Settings", "Engine explanations") fire in the
  panel for free. Browser-proven: boot German → picker/sections/labels/options German, grade
  names still English, controls work, clearing restores English.

  **The Visual category is translated too (2026-12-24, slice 14):** a second `# Fork settings
  slice: Visual category` adds 83 rows × 15 languages — the default category's section titles,
  row labels, hint/info sentences, option names (bar styles, UI-setup labels, board-theme names,
  checkmate-badge names), chip titles and reset buttons. Two deliberate exclusions: the raw-id
  segment options ("dots"/"both"/"area"/"rows"/"cover"/"small"… — generic lowercase ids, low
  value, global-row risk) and **"Original"** (it is both a design-dropdown option AND a font
  NAME, `BADGE_FONTS.original` — a row would rename the font, so the design option stays
  English). Seven strings already had rows and fire for free ("Layout", "Evaluation", "Eval",
  "Solid", "Reorganize panels", "Export", "Import"). Browser-proven in the same check: boot
  German → all 11 Visual sections + labels + reset buttons German, grade names still English,
  the Dopamine segment still takes its setting, clearing restores English.

  **The Engine category is translated too (2026-12-24, slice 14):** a third `# Fork settings
  slice: Engine category` adds 23 rows × 15 languages — the section titles (Search / Move
  classification / Accuracy points), the generic labels (Analysis lines / Workers / Panel lines /
  Build / Compare builds / Rating estimate / Strength (Skill) / Hash (MB)), the rating + scoring
  options, the hint sentences and the reset button. "Depth" already had a row and fires for free
  (de "Tiefe", zh "搜索深度"). Deliberately NOT rows: the classification slider labels ("Good
  above" / "Inaccuracy above" / "Blunder above" / "Clear advantage" / "Mistake min. loss" /
  "Miss tolerance" and the six Accuracy-points labels "Excellent" / "Good" / … — they reference
  the fixed English grade vocabulary, kept consistent with the badges), the engine build names
  (proper nouns), and the complex `ENGINE_INFO` tooltips + `scoringNote()` strings (a documented
  follow-up — embedded grade/engine names and 7 dynamic variants). The builder now REFUSES an
  English function word leaked into a non-English cell (the Visual batch's failure mode).
  Browser-proven: boot German → Engine sections/labels/buttons German, classification labels
  still English. The "Scoring" row + its two buttons + the "Reviews then run…" hint are
  conditional on an SF19 build (not rendered for the default Stockfish 18 NNUE) — verified by
  the 345-lookup parse check and firing whenever an SF19 build is selected.

  **The Sound category is translated too (2026-12-24, slice 14):** a fourth `# Fork settings
  slice: Sound category` adds 27 rows × 15 languages — the sections (General + the five
  SOUND_EVENT labels Move / Capture / Check / Castle / **Brilliant move**, the last keeping the
  English grade word), the labels (Sound effects / Master volume / Volume / Pitch), the reset
  button, the two hint sentences (the brilliant cue hint uses the translated "Off"/"Incorrect"
  so it matches the visible labels) and the five dynamic aria-labels ("Move sound" … — rendered
  as `label + " sound"`; the DOM translator matches the rendered value) plus the shared effect
  names "Sound 01"–"Sound 09". "Sound", "Speed" and "Off" already had rows and fire for free.
  Deliberately NOT rows: "Lichess" (brand) and the 55 generated EVENT_SOUNDS sample names
  ("01 · Firm Tap" … — effect names derived from the filenames; low value, huge effort).
  Browser-proven: boot German → Sound sections German (incl. "Brilliant-Zug"), labels + reset
  German, the "Move sound" aria-label translated.

  **The Developer tools category is translated too (2026-12-24, slice 14):** a fifth `# Fork
  settings slice: Developer tools category` adds 10 rows × 15 languages — the two sections
  (Keyboard shortcuts / Screen-size preview), the two shortcut labels (Launch analysis / Undo
  last move — "Undo last move" also labels the undo button's aria-label), their info tooltips,
  the shortcut input's title attribute ("Press a key combo to set, or Esc to cancel"), the
  launch-shortcut hint (chrome.commands is a technical token kept as-is), the preview button
  ("Open screen-size preview") and its hint. `chrome.commands`, `Esc`, `Chrome` stay as-is and
  are RTL-isolated in Arabic. **Every settings category + the category picker is now covered.**

  **The Engine scoring notes are translated (2026-12-24, slice 14):** a sixth `# Fork settings
  slice: Engine scoring notes` adds the 9 `scoringNote()` returns × 15 languages — the status
  hint shown in the Engine category (which of the 9 appears depends on the selected build and
  the public-scoring state; the default Stockfish 18 NNUE shows the "public Stockfish 18 NNUE
  model" note). Technically-worded: Stockfish / Stockfish 18 NNUE / Stockfish 19 / WASM / Hash
  / `Install Native Engine.bat` / "Reset to default" (the translated button wording) stay
  consistent with the other rows. Browser-proven: the default Engine category's `.set-note`
  is the German note.

  **The Engine `ENGINE_INFO` tooltips are translated too (2026-12-24, slice 14):** a seventh
  `# Fork settings slice: Engine tooltips` adds the 14 rendered info-tooltip strings × 15
  languages (the hover tooltips on Analysis lines / Panel lines / Depth / Workers / Build /
  Rating estimate / Strength / Hash and the 6 classification thresholds). Embedded grade words
  (Good / Excellent / Inaccuracy / Blunder / Mistake / Miss / Great / clear advantage) and
  technical tokens (Stockfish, NNUE, WASM, Windows, Skill Level, Hash, Elo, CPU) stay English;
  the ratingMode tooltip references the translated "Use recorded rating"/"Moves only" button
  labels. The dead `fastAnalysis` entry (never rendered) is deliberately not a row.
  Browser-proven: hovering the "Analysis lines" label renders the German classifyLines tooltip
  in `.q-tip-body`.

  **Remaining row batches (same playbook):** the badge-symbol emblem names and
  font style words (picker-internal; global-row polysemy risk — check each word's other render
  contexts first; font NAMES are proper nouns, never rows), the dynamic aria-label composites
  ("Brilliant badge: …" — would need template machinery), the archive/blank-workspace strings,
  the preview-card copy, and the tour (5 strings, LOW impact — a fresh install has no saved
  language yet). Reusable pipeline: `tmp-ext-test/extract-settings-strings.mjs` (byte-exact
  source verification) → `build-settings-rows.mjs` (validated 16-column row build; fr/it/tr get
  the typographic apostrophe) → `check-new-rows.mjs` (600-lookup parse check). The Visual batch
  adds `extract-visual-strings.mjs` / `build-visual-rows.mjs` / `check-visual-rows.mjs`, the
  Engine batch `extract-engine-strings.mjs` / `build-engine-rows.mjs` / `check-engine-rows.mjs`
  the Sound batch `extract-sound-strings.mjs` / `build-sound-rows.mjs` / `check-sound-rows.mjs`
  and the Developer batch `extract-developer-strings.mjs` / `build-developer-rows.mjs` /
  `check-developer-rows.mjs`, plus `extract-engineinfo-strings.mjs` (a 4-variant byte check for
  \"-escaped quotes and \\u-escaped dashes) → `build-scoringnote-rows.mjs` / `check-scoringnote-rows.mjs`
  (the 9 scoring notes) and `tooltips-sources.json` → `build-tooltips-rows.mjs` /
  `check-tooltips-rows.mjs` (the 14 ENGINE_INFO tooltips). The Engine + Sound +
  Developer + tooltip builders carry the English-leak refusal, and the Sound extractor special-cases the
  `label + " sound"` concatenations like the Visual CONCAT_ARIA. Traps that still apply: move-grade names must
  NEVER become rows (test-locked); sources must byte-match the rendered text (em dash vs hyphen,
  `…` vs `...`, `’` vs `'`); rows are GLOBAL to the translated zone — a common word translates
  everywhere it renders, so verify each candidate's other contexts first.

  **Catalog integrity is now test-locked (`tests/i18n.test.mjs`):** a duplicate English source
  is a real bug (the parser is last-wins, so a duplicate silently kills the earlier translation)
  — a test fails on any duplicate; and font NAMES (`BADGE_FONTS[].name`) must never be rows
  (they render in the badge number-font picker, and lifting the `#settings` exclusion put that
  picker through the translator for the first time — a row would rename the font). "Original"
  is the one string that is both a design option and a font name, so it is deliberately NOT a
  row; the design option stays English.

  **Category inventory notes (2026-12-22, Visual + Sound read):**
  - *Visual* (`visualSettings`, analysis.js ~7882-7998) — **DONE 2026-12-24 (83 rows; the
    inventory below is the record of what was read and what was skipped).** ~50 safe strings — 11 section titles
    ("Interface presets", "Tabs", "Theme", "Board / Pieces", "Checkmate marker", "Best-move
    arrow", "Loading", "Move animation", "Layout", "Move list", "Background"), row labels
    ("Setup", "Evaluation bar", "Frame", "Coordinates", "On the frame", "Size", "Show arrow",
    "Show the threat", "Opacity", "Shaft width", "Head size", "Color", "Animation", "Speed",
    "Eval", "Curve", "Time-per-move chart", "Panels", "Style", "Badges", "Badge size",
    "Pieces", "Layout file"), their hint/info sentences, option names that are real words
    ("Flat", "Gradient", "Solid", "Mono", "Accent", the UI_SETUPS labels, board-theme names
    "Meadow"…"Terracotta" as chip titles, CHECKMATE_BADGES names), and buttons ("Reset to
    default", "Reorganize panels"/"Done reorganizing", "Reset layout", "Export", "Import",
    "Reset all visual settings"). SKIP the raw-id segment options ("dots"/"bounce"/"spinner"/
    "wave", "both"/"bar"/"graph", "area"/"line"/"color"/"minimal", "rows"/"cards"/"compact",
    "icon"/"dot"/"label") — generic lowercase ids, low value, global-row risk. The board-frame
    info and threat info contain LITERAL straight quotes (`"Accent"`, `"why was that bad /
    what am I missing?"`) — byte-match those exactly. The colour-picker POPUP (`.board-cpick`,
    "Custom accent" title) stays excluded from translation — a documented small gap; the chip
    TITLES ("Custom colours — click to pick", "Custom accent — click to pick", "Arrow color —
    click to pick") are `title` attributes inside #settings and DO translate.
  - *Sound* (`soundSettings` ~7742-7753 + `fxEventControls`): SOUND_EVENTS labels are section
    titles — "Brilliant move" is allowed (not an exact grade name) but "Move" and "Check" are
    risky generics: verify every other render context of each word before adding a row ("Move",
    "Check" may render elsewhere on the page). "Capture"/"Castle" moderate. Plus "General",
    "Sound effects", "Master volume", the two hint sentences, the per-event volume/pitch/speed
    labels, and "Reset all sound settings". The "Lichess"/"Off" dropdown options and the
    FX_SOUNDS candidate names need the same context check.
  - *Engine* (`motorSettings` ~8197+) and *Developer* (`developerSettings` ~7756+): not yet
    inventoried — do the read pass first. Developer already shows "Keyboard shortcuts",
    "Launch analysis" + info, and the shortcut input's title ("Press a key combo to set, or
    Esc to cancel").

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
