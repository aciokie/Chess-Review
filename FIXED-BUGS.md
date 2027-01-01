# Fixed Bugs — living report

A running, detailed log of every bug this repository has found and fixed, in the spirit of
`AGENTS.md`: **keep it updated — add entries, revise them, remove them only when an entry was
wrong or duplicated.** Never let it go stale; a future agent should be able to read the newest
session first and understand what broke, why, and how it was repaired.

Maintenance rules (same force as the AGENTS.md workflow rules):

- One entry per bug, **newest session on top**, headed by the date and the commit(s).
- Every entry answers four questions: **what the broken logic was**, **what went wrong**
  (root cause / how it hid), **how it was fixed**, and **how the fix was verified**.
- Include near-miss incidents that were not code bugs (stale working trees, environment damage)
  when they nearly reached `main` — marked `INCIDENT`.
- Update the entry in the same commit as the fix when you can; the report and the code move
  together.
- Scratch evidence (probe scripts, browser checks) lives in the gitignored `tmp-ext-test/`;
  entries here are the durable record, not the scripts.

---

## 2027-01-01 (evening) — TWO stacked stalls: a searchmoves silent hang + an engine-instance hang; watchdog + derivation

### 37. sf18-d19 livelocked for 30+ hours on the last game's endgame lookups
- **What was broken:** sf18-d19 sat at "30 lookups missing" from 13:38 on Jan 1 until the evening,
  through multiple chunk restarts and two server crashes. **Two stacked failures**, both real:
  1. **The searchmoves silent hang (deterministic, position-bound).** The stall lookup is ply 88's
     *played* search (`go depth 19 searchmoves g5h5`) — a LOSING root move in a bare K+P ending:
     with the root restricted to it, every root cutoff vanishes and the depth-19 tree explodes.
     Live-monitored: the engine emitted its 20 handshake lines and then **zero output for 7+
     minutes** (no info lines at all), while the *unrestricted* search of the same position
     streamed info and finished in **1.0 s** (1.1M nodes). The searchmoves search never completed
     in any of 10+ fresh instances × 90 s. The pre-crash grid hung on exactly this lookup at
     13:38 — two hours *before* the drive failure, which was real but unrelated.
  2. **The engine-instance hang (intermittent, load/state-dependent).** In long-lived instances,
     lookups that complete in **1–6 s per-process** (58 of them, ply 89–117, all measured) hung for
     90+ s inside a walk that had already processed ~144 lookups of this game (and the grid's
     workers, ~19,700 searches). Same lookups, fresh per-process engines: fast every time.
- **How it hid:** the first stall was attributed to a "pathological monster position" (#36's
  framing) — plausible because the game's endgame *looks* pathological, and disproven only by
  direct measurement (the stuck lookups complete standalone in ~1 s). The drive failure the same
  evening (real, separate — #36 incident) buried the signal further.
- **How it was fixed:**
  1. The searchmoves hang: **derive the played evaluation from the child position** — search the
     position *after* the played move unrestricted at depth-1 (opponent to move), negate the score
     and flip the WDL (mathematically the mover's evaluation; the derived row's PV reproduced the
     game's actual continuation). Recorded with `derivedFromChild: true`. One ply of one game.
  2. The instance hang: `analyze-games.mjs` worker engines became **replaceable handles**; every
     search runs under `searchWithWatchdog` (exported): >**120 s** → the instance is closed, the
     handle recreated from a fresh instance, and **the same lookup re-searched on fresh state**
     (measured: 1–6 s per-process). Three consecutive timeouts surface the failure to the chunk's
     error path instead of hanging for ever.
  3. The 59 lookups were landed by a **one-lookup-per-process driver** (fresh process + fresh
     engine per lookup, 75 s kill, per-row durable appends) — 58 completed in 1–6 s each; the last
     one via the derivation. Cache complete: **0 missing lookups across all 750 games**.
- **How it was verified:** the cache was re-diffed against the dataset (0 missing best-lookups);
  the grid relaunched and **built sf18-d19 in 1.5 minutes** (78,753 searches, 1498 sides) purely
  from the completed cache, and the 34th model was fitted (CRPS 2.0966, −4.63%).
  `tests/calibration-watchdog.test.mjs` (4 tests: hang→recreate→retry lands; three consecutive
  hangs give up cleanly; a healthy engine never fires the watchdog; the window is 120 s).
  `tests/calibration-overnight.test.mjs` (the real-engine deadline race) passes 11/11 with the
  change. #36's `--minutes` flag remains useful for genuinely long searches; the drive failure
  (#36 incident) was real and separate.

---

## 2027-01-01 — calibration grid: a pathological endgame position livelocked a cell (INCIDENT, recovered)

### 36. sf18-d19 could never finish: a depth-19 monster search restarts from zero every chunk
- **What was broken:** the grid's 45-minute chunks turned a slow search into a **livelock**. The last
  29 straggler lookups of sf18-d19 sit in the cohort's final game, whose ply-89 position is a bare
  kings-and-pawns endgame (`8/8/p1Pk4/P6K/7P/1p6/8/8 b`) — with 5 men and no pieces to prune, a
  fixed-depth search must play out every line, so depth 19 there can legitimately run for **hours**
  while middlegame positions at the same depth take ~0.1 s. Every chunk killed the monster at its
  deadline and the next chunk restarted it from zero: **zero new cache rows for 85+ minutes** and the
  cell could never complete, no matter how many chunks ran.
- **How it hid:** the grid had completed 33 cells — including two 9-hour ones — without meeting a
  monster, so the 45-minute default looked safe. The frozen log tail looked like a crash or a stall;
  the tell was the **cache row count (+0 for 85 min) while the driver and one worker stayed alive
  burning ~0.4 cores** — a live search, not a dead one.
- **How it was fixed:** `evidence-grid.mjs` grew a `--minutes N` flag (default 45) that widens the
  chunk deadline, and the grid was relaunched with `--minutes 300` so one uninterrupted window can
  carry the search to completion. The search protocol is untouched — same engine, depth, Hash,
  keys; only the chunk wall moved. The same remedy applies ahead of the deep d20–d22 cells, whose
  monster positions would be even more expensive.
- **How it was verified:** the stuck lookups were identified exactly by recomputing search keys from
  the dataset against the durable cache (`tmp-ext-test/find-stragglers.mjs`: 29 missing best-lookups,
  all in game `SHGf5dt0`, first at ply 89, FEN printed) — not guessed. The relaunched chunk prints the
  300-minute deadline and the search runs. Kill + resume is lossless by design, so no durable work
  was lost at any point; the recovery cost only the in-flight attempts.

---

## 2026-12-29 — browser-test tooling: undeclared playwright-core, a package.json BOM (INCIDENT), broken system Chrome

### 35. Every browser harness died with `Cannot find module 'playwright-core'`
- **What was broken:** the `tmp-ext-test/` browser harnesses (and the documented
  `chromium.launchPersistentContext` pattern) import `playwright-core`, but it was never a
  devDependency — the harnesses only worked while an untracked manual install happened to exist.
  After a dependency refresh, every harness run threw `Cannot find module 'playwright-core'`.
- **How it hid:** the scratch harnesses are gitignored and nothing in `tests/` imports the module,
  so `npm test` and CI never exercised it. The module had been installed by hand at some point, and
  its absence only surfaced when a fresh `node_modules` met the harnesses again.
- **How it was fixed:** `playwright-core@^1.66.1` added to `devDependencies` and installed, plus the
  bundled browsers fetched once with `npx playwright install chromium` (Chrome for Testing 161 +
  headless shell + ffmpeg).
- **How it was verified:** `import('playwright-core')` resolves; `chromium.launch()` opens a page;
  and the full documented pattern — Chrome + `launchPersistentContext` + `--load-extension` +
  isolated profile — loads the packaged extension and brings up its MV3 service worker
  (`tmp-ext-test/pw-proof.mjs`; extension id resolved). `npm run check:imports` stays green.

### INCIDENT: a PowerShell redirect left a BOM in `package.json`, breaking `npm run build`
- **What was broken:** `package.json` began with a UTF-8 BOM (`EF BB BF`). `npm` and `require()`
  tolerate it, but `scripts/package.mjs` does `JSON.parse(await readFile('package.json', 'utf8'))` —
  BOM and all — so the release build threw `SyntaxError: Unexpected token` at the version read.
- **What went wrong:** a `Get-Content | -replace | Out-File -Encoding utf8` round-trip of the file
  (PowerShell 5.1 writes UTF-8 **with BOM** — the same redirect family AGENTS.md already warns
  writes UTF-16). Self-inflicted during this session's playwright fix; caught by checking the
  working tree before committing, so it never reached `main`.
- **How it was fixed:** the 3 BOM bytes stripped byte-surgically with a Node one-liner (content and
  line endings otherwise untouched).
- **How it was verified:** `JSON.parse(fs.readFileSync('package.json','utf8'))` succeeds again and
  `npm pkg get devDependencies.playwright-core` still resolves. Rule reinforced in AGENTS.md: never
  round-trip tracked text files through PowerShell redirection — use the write/edit tools.

### Machine note (not a repo bug): this machine's system Chrome is half-updated and cannot launch
`chrome.exe` is pinned to a gutted `153.0.8010.37` version directory that is missing `icudtl.dat`,
so every launch — with or without Playwright — dies with `Invalid file descriptor to ICU data
received` (a complete `159.0.8154.59` directory sits unused beside it). This is a stuck Chrome
update on the machine, not a repository defect; the fix is to reinstall/finish updating Chrome.
Until then the healthy bundled Chrome for Testing (`%LOCALAPPDATA%\ms-playwright\chromium-*`) works
for both plain launches and the extension pattern, and `browser-smoke.mjs` honors `CHROME_PATH`.

---

## 2026-12-28 — calibration evidence harness: per-cell collection, SF19-Full support, batched durability

### 34. The per-search fsync throttled evidence collection to ~1/7 of the engine's real speed
- **What was broken:** `analyze-games.mjs` (the search driver behind `sf19-run.mjs`) called
  `writer.sync()` (fsync) after **every search**, on one write chain shared by all workers. An fsync
  costs ~110 ms on this machine, and serialized it capped the whole run near **9 searches/s no matter
  how many workers ran** — about 1/7 of what the actual search work sustains (a depth-8 search is
  ~5 ms). A 750-game cohort cell that should take ~20 min was looking at ~2.5 h, which made the
  45-cell per-depth grid look like weeks instead of days.
- **How it hid:** the only cell ever generated before was SF19-Lite depth 22, where each search takes
  4–6 s — the ~110 ms fsync was ~2% overhead there and invisible. The bottleneck only bites when
  searches are *fast* (shallow depths), so the harness "worked" for the deep cell it was built for and
  the new per-depth shallow cells are what exposed it. Nothing ever failed; only `searches/s` showed it.
- **How it was fixed:** durability is now batched. Every row is still appended immediately (a process
  kill loses nothing — the OS page cache holds it), but the fsync runs every ~500 rows or ~5 s,
  whichever comes first, plus one final sync on stop. The search protocol, cache rows, keys and config
  hash are untouched, so existing caches stay valid and fitted models stay consistent; only the
  power-loss window widens to the last batch, which a resumed chunk re-searches.
- **How it was verified:** measured **7.4×** on the sf18-d8 cell (9 → 67 searches/s; ~2.5 h → ~35 min;
  330/1498 sides done in the first 3-min chunk after the change). `node --check` clean,
  `tests/calibration-independent.test.mjs` 10/10, and the full gate green (`npm test` 1266/1266,
  including `calibration-overnight`, which really spawns the driver).

---

## 2026-12-28 — performance pass: a motif cache, a retained-graph rebuild, and a dead settings toggle

### 31. Toggling the time-per-move chart on a retained eval graph did nothing
- **What was broken:** the Visual → Layout "Time-per-move chart" toggle routes through
  `setSetting` → `renderGraph()` (analysis.js), but `renderTimingChart()` was only called at the
  **end of the rebuilding path**. When the plot was unchanged the retention fast path returned
  early, so toggling the setting on a finished review drew no chart — and toggling it off left the
  old chart mounted forever. The chart lives inside `UI.graph`, which the retained draw keeps.
- **How it hid:** the slow path (a real plot change) always re-added the chart, and the toggle is
  usually flipped right after a review starts — before any retained draw existed — so the common
  flow worked; only toggling on a *settled* graph exposed it. No test covered the toggle at all.
- **Fix:** new `syncTimingChart()` — the retained path calls it too: add the chart when wanted and
  missing, remove it when unwanted and present. The rebuilding path calls the same helper (its
  `replaceChildren` wipes the chart, so "wanted and missing" redraws exactly as before).
- **Verified:** new test in `tests/render-retention.test.mjs` ("toggling the time-per-move chart
  updates a retained graph") — drawn when on, kept across a retained navigation draw, removed when
  toggled off, redrawn when toggled on. `npm test` green.

### 32. Every analysis flush re-detected every tactical motif from scratch (~347 ms per pass, real engine)
- **What was broken:** `classifyLine` ran on every engine result and every live move, and its motif
  loop rebuilt a `Chess` per ply and ran all seven detectors for **every ply of the game** — even
  though a review never alters earlier positions. Measured with the real `detectMotifs` on the
  160-ply perf fixture: **347 ms per full pass** (~2.2 ms/ply), the single largest per-flush cost
  in the app, paid again on every flush. The vm harness hides it (it injects `Chess` but not
  `detectMotifs`, so the per-ply `try/catch` swallowed a ReferenceError and the loop cost only the
  Chess constructions — ~8 ms, which is why `classify` read 13.6 ms instead of ~360).
- **How it hid:** the harness blind spot above, plus the loop's own `try/catch` (a thrown detector
  degrades to `[]` instead of failing loudly), plus motifs being display-only (nothing downstream
  complained about the cost).
- **Fix:** each ply's detection is cached on the state against its exact inputs — the FEN it was
  played from and the move itself (`state.motifKeys`). A flush re-detects only plies whose inputs
  changed (a live move or an undo at the tip); an unchanged game detects nothing. The motif array
  is no longer wiped per flush. `classifyVariationMoves` seeds the shared prefix from the mainline
  cache (same positions), like it already does for `_sacCache`/`_forcedCache`.
- **Verified:** new `tests/motif-cache.test.mjs` (2: first pass detects each ply once, later flushes
  of an unchanged game detect nothing, a changed ply re-detects alone; a variation reuses the
  prefix). Perf fixture `classify` 13.6 → 9.4 ms median; in a real browser the per-flush motif cost
  drops from ~347 ms to ~0 for an unchanged game. `npm test` green.

### 33. The retained eval-graph check ran after the whole graph had already been rebuilt
- **What was broken:** `renderGraph`'s retention fast path (keep the SVG, move only the marker)
  fired **after** the function had already built the evaluation points, the full curve path strings
  (`line`/`fill` — unused by the default bars3 design), 160 bar rects, the classification dots, the
  entire SVG string, five event-handler closures, and a `JSON.stringify` key over ~160 objects.
  Every navigation step and every analysis flush paid all of it to throw it away. Measured
  regression vs the 2026-10-31 baseline: `navigate30MarkerOnly` 12.2 → 32.7 ms.
- **How it hid:** the fast path *worked* (nodes were reused — `tests/render-retention.test.mjs`
  passed), so only the perf audit exposed the waste; the baseline doc's 12 ms figure predated the
  modern graph designs and the JSON key.
- **Fix:** reordered — the retention key is now one cheap numeric pass over the evaluations (which
  plies have an eval, their centipawn value, plus the classifications; `barLimit` falls out of the
  same pass), the fast-path check runs **before** any path/string building, and a retained draw
  touches only the marker, the bars3 guide, the timing chart and the readout. The rebuilding path
  is byte-identical to before (same strings, same DOM).
- **Verified:** `tests/render-retention.test.mjs` + `tests/eval-graph.test.mjs` (35 tests) green —
  node reuse, marker movement and redraw-on-change all preserved. Perf fixture
  `navigate30MarkerOnly` 32.7 → **9.5 ms** (better than the 12.2 baseline), `navigate30`
  297.3 → 260.3, `flushRender` 26.5 → 21.2. One robustness note: the key tolerates a non-array
  `S.classif` (a test sets an object) via an `Array.isArray` branch, so it can never throw on it.
  Real browser (`tmp-ext-test/perf-render-browser.mjs`): a full nnue review of a 14-ply game, then
  two navigations — the same SVG and marker nodes are retained while the marker moves (x1 38.4 →
  371.2), console clean.

### INCIDENT (not a code bug): the pulled research pins failed on this checkout until the stale CRLF bytes were normalized
- **What happened:** after pulling `963f12ca` (which repinned `sf19-cohort.json`/`dataset-lock.json`
  by their **LF** bytes and added `text eol=lf` for them), `research/preflight.mjs` and the research
  tests failed here: the worktree copies still held the **old CRLF** checkout, because a
  `.gitattributes` change does not re-normalize files that are already checked out (and
  `core.autocrlf=true` had written them as CRLF). The repo itself was correct — the blobs in HEAD
  are LF and hash to the new pins.
- **Fix:** rewrote the two worktree files CRLF→LF (then `git add --renormalize` confirmed nothing
  was staged — the blobs already matched). Preflight and the research tests went green. The durable
  lesson: after a pull that adds `eol=lf` to files that were already checked out under `autocrlf`,
  delete them and `git checkout -- <paths>` (or rewrite the bytes) before trusting a research-gate
  failure — it is the checkout, not the evidence.

---

## 2026-12-22 (slice 17) — the player-profile engine host; a first-job race in the ported wiring

### 30. A profile job started in the gap after the offscreen document opened would have failed
- **What was broken:** the Player profile engine runs in the offscreen document on Chrome (a service
  worker cannot create Workers). `offscreen.createDocument()` resolves when the document **exists**,
  not when its scripts have registered their `runtime.onMessage` listener — so a `start` sent in
  that gap gets a transport error ("Receiving end does not exist") instead of reaching the host.
  Upstream's `profileEngineRequest` awaits `ensureDocument()` and sends once, so the first job of a
  session could fail for no user-visible reason.
- **How it hid:** nothing in the fork calls the profile host yet (stage 5's UI is what will), so the
  race was unreachable — and the same shape already works for the post-game preview because that
  path goes through `preview-runner.js`'s delayed retries (`HOST_DELAYS`), which the profile path
  did not share.
- **Fix:** `background.js`'s `profileEngineRequest` now retries **once, 250 ms later, and only for
  the transport-error class** (`Receiving end does not exist` / `message port closed` / `establish a
  connection`). An answer the host actually gave — including an error — is never resent, so a
  `start` can never run twice.
- **Verified:** `tmp-ext-test/profile-host-browser.mjs` (real browser: analysis.html boots with the
  new imports, `profileEngine` status answers `{active:false}`, and `profileHostData` serves no data
  to a non-preview sender) plus `tests/profile-engine.test.mjs` (7, including the ported
  "Chrome offscreen host … proxies storage and PGN access") and the runner-interface test in
  `tests/button-preview.test.mjs`.

---

## 2026-12-22 (slice 15) — the Progress page translates; the render-diff caught what the row lists missed

### 28. The daily tracker's day cells announced "1 games" to screen readers
- **What was broken:** `dailyPanel` built each cell's `aria-label` as
  `` `${dayLabel(cell.key)}: ${cell.games} games` `` — a hardcoded plural. Every other count on
  the page already switched on `=== 1` ("1 game" / "N games"), so a day with a single saved game
  was announced as "Sat, Dec 12: 1 games" while the same cell's tooltip said "1 game".
- **How it hid:** it is a screen-reader-only string (never painted), and the seeded fixtures all
  had ≥ 2 games per day, so no visual check could ever show it. It surfaced only because the
  Progress-page i18n pass dumped **every rendered string, attributes included**, from a real
  browser run — the dump listed `@aria-label: Sat, Dec 12: 1 games` next to the correct tooltip.
- **Fix:** `progress.js` now builds the label with the same ternary the tooltips use
  (`${cell.games} ${cell.games === 1 ? "game" : "games"}`), and the two catalogue rows that
  translate it are the `{0}: {1} game` / `{0}: {1} games` templates.
- **Verified:** `tmp-ext-test/progress-dump.mjs` (real browser, seeded library) re-run after the
  fix shows `@aria-label: …: 1 game` for single-game days; the German browser check
  (`tmp-ext-test/progress-language-browser.mjs`) and the en/de render-diff
  (`tmp-ext-test/progress-de-leftovers.mjs`) are both clean.

### 29. Two Progress-page strings could never translate: a trailing-space text node and a missing row
- **What was broken:** (1) the tracking strip rendered `` `Tracking ` `` as one text node with a
  **trailing space** before the bold handle. The DOM translator trims surrounding whitespace
  before matching a row (`lib/i18n/workspace.js` → `translator.workspace`), so the row source
  would have to be `"Tracking "` *with* the space — a catalogue cell that no validator would
  accept and that a future edit would silently "fix" away. (2) The decision panel's
  "left bar = you, right = opponent." key and the "Tracking" label had **no rows at all** — they
  were in the planned list but never made it into a batch script.
- **How it hid:** both are invisible unless you compare the two languages. The English page looks
  perfectly correct; the German page simply kept those two fragments in English. Row-list
  authoring from source reading is not enough — conditional and rarely-rendered strings need a
  rendered comparison.
- **Fix:** the label is now its own text node (`el("span", {}, "Tracking", " ", el("b", …))`) so
  the trimmed source matches the `Tracking` row, and both fragments got rows
  (`build-progress-p3d.mjs`).
- **Verified:** the en/de render-diff — dump the page with `PROG_LANG=en` and `PROG_LANG=de`,
  report every string that renders **identically** in both — went from 5 hits to 3, and the 3
  remaining are all legitimate: "Format" and "Trends" are the same word in German, and the
  KPI date range comes from `toLocaleDateString(undefined, …)` (the browser's locale, exactly
  as before this slice). `tmp-ext-test/progress-de-leftovers.mjs` is the durable checker.

### Method note (why this slice found two bugs the row lists did not)
The Progress page has ~300 UI strings, many built from conditionals that a seeded library does
not always render. Reading the source and writing rows from that reading left gaps; dumping
**every rendered text node and labelling attribute** from a real browser (English *and* German)
and diffing the two dumps found both defects above in one pass. That diff is now the standard
check for any page-wide localization slice: `tmp-ext-test/progress-dump.mjs` +
`tmp-ext-test/progress-de-leftovers.mjs`.

---

## 2026-12-22 (slice 14) — the settings panel translates; the dead settings catalog; the /variants/ closure

### 27. The ported settings catalogs were dead weight — the whole settings panel stayed English in all 15 languages
- **What was broken:** the previous localization slice ported the per-language settings catalogs
  (`lib/i18n/messages/<id>.js`) verbatim and declared the settings UI "wired" — but the fork's
  settings panel rendered **zero** of their translations. Two independent gaps stacked: (1) the
  fork never ported upstream's `settingsText()` render-time helper, so the catalogs' `text`
  tables had no consumer anywhere in the codebase; (2) `lib/i18n/workspace.js` excluded `#settings`
  from the live DOM translator (upstream's rule, because upstream translates that panel at render
  time and the two mechanisms would fight). Net effect: every settings string — including the
  fork's own new badge-settings and Dopamine copy — was English-only, silently, because the
  English fallback makes a dead translation pipeline indistinguishable from a working one.
- **How it hid:** the catalogs load without error (they're valid), the panel works without
  error (English is the fallback), and the browser proofs at the time asserted the TOP-BAR
  labels ("Settings" → "Einstellungen") — which live outside `#settings` — not the panel's
  contents. A port can be "verbatim" and inert at the same time.
- **Fix:** make the fork's single proven mechanism cover the panel. (1) Lifted `#settings` from
  the `EXCLUDED` selector in `lib/i18n/workspace.js` — a deliberate, commented fork deviation
  (the fight upstream avoids cannot happen here: there is no render-time mechanism to fight).
  (2) Added a `# Fork settings slice` to `lib/i18n/workspace-messages.js`: 40 rows × 15 languages
  covering the Review & Coach category (section titles, row labels, options, hints, reset button)
  and the settings category picker (names + descriptions + the dynamic region aria-labels).
  Existing rows ("Coach", "Insights", "Engine", "Settings", "Engine explanations") now fire in
  the panel for free. The pipeline (byte-exact source extraction → validation → row build) is
  `tmp-ext-test/extract-settings-strings.mjs` + `build-settings-rows.mjs`, reusable for the
  follow-up category batches.
- **Deliberate non-goals (documented, not oversights):** move-grade names stay English (the
  catalog's own rule, test-locked); font names are proper nouns; emblem names / font style words
  and the dynamic aria-label composites ("Brilliant badge: …") are follow-up batches (global-row
  polysemy risk + low value); the other four categories' strings are follow-up batches.
- **Verification:** `tests/i18n.test.mjs` 10/10 (shape locks: 16 columns, no grade-name rows);
  600/600 lookups resolve through the real parser (`tmp-ext-test/check-new-rows.mjs`); full suite
  1224/1224 (the exclusion lift breaks nothing — the language-setting tests run in English, which
  never translates); **real-browser proof** (`tmp-ext-test/settings-language-browser.mjs`): boot
  German → gear aria-label "Einstellungen", picker "Visuell/Analyse & Coach/Engine/Sound/
  Entwicklerwerkzeuge", sections "Analysemodus/Coach/Einblicke/Coach-Panel-Abzeichen", labels
  and options German, grade names still English in the badge preview, the Dopamine segment takes
  the setting, sections toggle, clearing the language restores English, clean console.

### The /variants/ URL follow-up: closed as investigated-no-action (no bug existed)
- The ledger carried "content scripts do not match `/variants/` URLs" as a Chess960 follow-up.
  The live archive API disproves the premise: chess.com serves 960 games at the ordinary
  `/game/live/<id>` URL (`rules: "chess960"` is metadata, not a path — e.g.
  `game/live/190108698211`), which `GAME_ID_RE` and the manifest already match; `/variants/chess960`
  is the id-less hub page. Verified end-to-end through the real parser. The 960 preview card
  remains a (honest) refusal by name — `PREVIEW_UNSUPPORTED` — never a wrong score. Lesson filed
  in the ledger: check the platform's actual behavior before "fixing" a documented gap.

---

## 2026-12-22 (slice 13) — Lichess labels wired, the late-button source clobber, the deadline-stop exit-1 flake

### 26. A deadline stop could exit 1 instead of its promised 0 — a late engine-death rejection went unhandled under extreme load
- **What was broken:** `tools/calibration-experiments/analyze-games.mjs` (experimental tooling,
  never packaged) promises that a deadline/SIGINT stop exits 0 with a resumable partial cache —
  its own comment: "those rejections are not run failures … so a stop exits 0". In one full
  `npm test` run the stop path crashed instead: the child's stderr held an uncaught
  `Engine exited null` (engine.mjs's 'exit' handler) and the process exited 1, failing
  `tests/calibration-overnight.test.mjs`'s "real evaluation deadline exits with a resumable
  partial cache and no completed game" (1217/1218 — the only failure, in untouched code).
- **Root cause / how it hid:** a stop kills the engines with work possibly in flight; under
  extreme machine load (a full parallel suite — the failing child lived 13 s) a late
  engine-death rejection can surface as an **unhandled** rejection after the run's own
  try/catch has moved past it, and Node crashes the process with it (exit 1). Every rejection
  path is handled when traced statically (init/search await their `until`; the worker's catch
  checks `stopping`), so the leak needs a specific event-loop timing — seven under-load repro
  attempts (6 child runs with 4 CPU burners, 1 suite run with 10) did not reproduce it. The
  wall-clock trigger (a 100 ms deadline racing a real engine startup) also means the test's
  failure point moves with machine load — the AGENTS.md "never assert a wall-clock budget"
  anti-pattern in its purest form.
- **Fix (structural, scoped):** the run now registers
  `process.on('unhandledRejection', …)` for its lifetime: while `stopping` is true the
  engine-kill noise IS the shutdown and is swallowed; when not stopping the error is rethrown,
  so a REAL failure still crashes with its true error. The listener is removed in `finally`
  beside the SIGINT/SIGTERM ones. The stop contract is now true by construction, whatever
  timing the leak needs.
- **Verification:** `tests/calibration-overnight.test.mjs` 11/11 after the fix (and alone
  before it); a bogus-engine probe (`--engine C:\nonexistent\stockfish.js`) still exits 1 with
  the real ENOENT — the guard cannot mask a genuine failure; full gate green.

### 25. `register()` re-recorded a label's source as its current text — late-injected buttons were stuck in their old language forever
- **What was broken:** the content-script label port (e1636539) had `register()` in
  `button-preview-content.js` record `options.label.textContent` as the label's English source.
  The builders already record the true source via `setReviewLabel` *before* calling `register`,
  and by the time a **second** button is injected — chess.com's game-over modal appearing after
  the sidebar/panel button, Lichess's `.follow-up` row re-created on SPA navigation — the
  `textContent` is already the **translated** label, so the clobbered "source" became that
  translation. (The comment claiming "upstream's register does the same" was wrong: upstream's
  `register` never re-reads text; the builder's `setReviewLabel` is the only recorder.)
- **How it hid:** on a fresh page load the translations arrive asynchronously *after* the first
  synchronous injection, so the first button's source was still English. Only a button injected
  after the catalog landed got clobbered — and the browser check at the time covered one button.
- **User-visible:** choose German, finish a game, the modal button reads "Mit Chess Review
  analysieren" correctly — then switch back to English: the first button reverts, the modal
  button stays German until the page is reloaded.
- **Fix:** `register()` no longer touches `labelSources` at all, and the language-switch repaint
  loop only repaints a label that HAS a recorded source — a label from an unwired builder keeps
  the text its builder wrote (no `undefined` textContent risk).
- **Verification:** reproduced in a real browser FIRST —
  `tmp-ext-test/button-labels-browser.mjs` scenario 2 (saved German → late modal anchor → both
  buttons German → clear the choice) failed pre-fix with exactly
  `["Analyze with Chess Review","Mit Chess Review analysieren"]` and passes post-fix with both
  reverted. The same shape is proven on Lichess with a re-created follow-up row
  (`tmp-ext-test/button-labels-lichess-browser.mjs`). Full gate green.

### What shipped (the Lichess half of the content-script label system)
- `lichess-content.js` now routes **every** label write through a `setReviewLabel` helper (the
  identical upstream pattern `content.js` uses) and passes `label` to `register`, so the injected
  Lichess fbt button — plus its "Opening review…", "Couldn't open review — retry" and
  "Reload the page ↻" cues — follows the interface language. `LI_REVIEW_LABEL` is the same string
  as chess.com's, and all six extension-owned labels were verified to have catalog rows in all
  15 languages (`tmp-ext-test/check-site-rows.mjs`), so no new rows were needed.
- `background.js` re-applies the toolbar tooltip on `onInstalled` too: an install or update resets
  the action title to the manifest default and `onStartup` only fires on the next browser start,
  so a saved non-English language would have shown the English tooltip until then.
- Known small gap (documented, not fixed): the Lichess button's failure **title** tooltip
  (`btn.title`, only on the rare "extension didn't confirm" path) stays English — the fork's
  controller has no title-source tracking (upstream's `setTitle` was not ported; chess.com has no
  titles at all). **CLOSED 2026-12-25 (slice 22):** the preview controller grew `setTitle` (the
  source is remembered and a language switch repaints it), `lichess-content.js` routes the failure
  title through it, and `tests/button-preview.test.mjs` locks EN→DE→EN for it.

---

## 2026-12-22 (slice 12) — the blank workspace + the review archive

### 24. The fork's 404 errors carried no status — the archive's "no such player" detection would never fire
- **What was broken (latent, found while porting):** the review archive's Chess.com source
  distinguishes a missing player from a broken connection via `error.status === 404` on
  `fetchArchives`. The fork's `chesscom.js` threw `new Error("HTTP 404 at <url>")` with **no
  `.status` property** — so every failure would have read as a generic connection error and the
  friendly "Chess.com has no player called X." path (and its no-remember rule) was unreachable.
- **Fix (additive):** `fetchWithRetry` now attaches `error.status = res.status` and accepts a
  `signal` it passes to `fetch`; `fetchArchives`/`fetchMonthGames` accept `{signal}`. Existing
  callers pass nothing and are unaffected (the extra property is additive); the fork's
  `tests/recent-games.test.mjs` and the whole suite stayed green unmodified.
- **Also caught pre-ship by `check:imports`:** the fork's `lib/import-request.js` predated
  upstream's `importDelay`/`fetchImport` exports — the new archive sources import them, so the
  module graph was broken until both were appended verbatim from upstream (the fork's four
  original exports and their tests are untouched).
- **Verification:** `tests/blank-workspace.test.mjs` (10: the fork's flow — blank payload,
  workspace mount/unmount, render safety — plus source units: month boundaries, the chess.com
  mapping with the 960-inclusive rules filter, 404-vs-empty on BOTH providers, the Lichess ndjson
  stream and `ownAccount`, the latter three verbatim from upstream's portable tests) +
  `tmp-ext-test/blank-workspace-browser.mjs` (real browser, no job seeded: workspace renders
  instead of the error page, form + site selector + validation messages, clean console). Full
  suite 1,183 tests / 120 suites green.

### What shipped (the architecture decision the audit had flagged)
- Opening `analysis.html` with no job now shows the **blank workspace** (upstream's launch mode,
  owner-approved 2026-12-22) instead of "No analysis job specified": the review archive's search
  lives in the insight panel, its game list in the Moves panel, its month controls in the
  controls bar. `loadJob` returns `{source:"blank"}`, `main()` branches to `showBlankWorkspace()`,
  and `applyGame` retires the workspace (`setBlankWorkspace(false)`) the moment a game opens —
  including a game opened FROM the archive (`openGame: applyGame`). Five upstream library files
  came over verbatim (`review-archive.js/.css/-source.js`, `profile/sources.js`,
  `profile/pgn-source.js`); the fork's identity layers (`identity:v1`, `playerHistory:v1`) are
  the archive's own-account evidence, exactly as upstream intends. Documented follow-ups: the
  close-game button (upstream's `ip-close-game` → `closeReviewGame`) and the 960 preview card.

---

## 2026-12-22 (slice 11) — Chess960 reviews enabled (variant.js) + two latent 960-castle bugs

### 23. A 960 castle would have badged, highlighted and forked around the WRONG squares
- **What was broken (latent, found while porting):** the fork's position records stored the raw
  move `to` — for a Chess960 castle that is the ROOK's square (chess.js records 960 castles
  king-takes-rook). Everything downstream that reads `pos.to` therefore pointed at the wrong
  place: the category badge and last-move highlight landed on the rook's square instead of the
  king's destination, the Dopamine effect origin followed, and the follow-the-mainline check
  accepted only ONE of the two shapes a 960 castle can be played in (onto the rook, or onto the
  king's destination — upstream's `isLegalTarget` documents both) — playing the other shape on
  the recorded castle would fork a variation instead of following the game.
- **Fix:** positions (and explore/variation nodes) record `to: mv.kingTo || mv.to` — the king's
  destination, identical to the raw square for standard moves and standard castles (locked by
  test) — plus `castleTo` for the raw recorded square, which the follow-check accepts alongside
  `to`. `renderSelection` marks the king's destination as a legal target too (upstream's rule).
- **Verification:** `tests/chess960-review.test.mjs` (7: variant resolution, the refusal message,
  `isChess960Start`, `/variants/` URLs, the castle record for a constructed 960 + standard
  regression, a full 960 game through `loadGame`/`computeDerived`, the opening-skip detection) +
  the flipped `chess960-chessjs` gate test + `tmp-ext-test/chess960-browser.mjs` — upstream's own
  fixture (Shredder rights, ECO header, ends 9. Qxg7#) reviewed end to end on the bundled nnue
  engine: 18 positions, 17 classified moves, "Opening unknown" (the misleading ECO name dropped),
  mate badge on the final position, clean console.

### The gate change (recorded so the refusal is not "re-fixed")
- `buildPositions` now gates through upstream's `assertReviewableVariant` (lib/variant.js,
  verbatim): standard + Chess960 + from-position load; Crazyhouse/Atomic/etc. are refused by name
  with the engine-capability message. This REPLACED the old standard-only header check and the
  interim headerless-960 refusal from the chess.js adoption slice — both were stopgaps from
  before 960 became reviewable (owner decision, 2026-12-22). The popup recent-games lists were
  aligned the same way (960 games listed; unplayable variants still dropped). Deferred, by
  design: the post-game preview card still refuses 960/Set-up games, and content scripts do not
  match `/variants/` URLs — both are documented follow-ups, not oversights.

---

## 2026-12-22 (slice 10) — the one-time install tour (learning-announcement) + its inline switch

### Session record: shipped code clean; the hunt's finds were all in the check harness
- **What was built:** upstream's `lib/learning-announcement.js` (verbatim except the step list —
  upstream's Learn step is removed because this fork's Learn lives behind the extension icon and
  the analysis page's rail Learn button is a deliberate placeholder a tour step could not
  honestly demo), the install-only gating (`background.js` onInstalled → `INTRO_NEW_INSTALL`),
  the mount in `main()` (never in the screen preview; the origin-wide lock makes double-showing
  impossible), and the inline `.ip-explanations-toggle` switch in the opening strip that the
  tour's final step demonstrates (upstream positions its button absolutely in its heading; the
  fork places it at the end of the opening flex row so the coach-clear padding keeps working).
- **The hunt (shipped code):** the claim/lock/persistence path is upstream's, locked by the
  ported suite's 38 tests (fail-closed on every storage/lock failure, exactly-once across 12
  simultaneous claims, updating users never shown). No shipped defect found. The fork's
  `setEngineExplanations` callback adds a no-op guard (the module's claim-time `(false)` call
  does not re-render when explanations are already off — the fork default).
- **The finds (tests/tooling, all fixed):** (1) a test awaited `blank.ready` — a property the
  setup helper does not expose — so the dismissal fired mid-claim (`controller.ready` was the
  real handle); (2) three engine-app tests called the `gotIt()` getter without `.click()`, so
  nothing was ever clicked; (3) both browser-check polls returned their FIRST sample instead of
  polling until the condition (the demo delay and the choreography's aria-disabled both outlast
  the first read); (4) a nested promise in a check result serialized as `{}`. Each was caught by
  an assertion doing its job — recorded because the pattern (a helper that *looks* like it waits
  but does not) cost four debug cycles.
- **Verification:** `tests/learning-announcement.test.mjs` (38: upstream's claim/lock/persistence
  suite verbatim + the fork's two-step flow, deferred-card, morph, paced-demo and dismissal
  tests) + `tmp-ext-test/intro-tour-browser.mjs` (real browser, new-install marker seeded:
  step 1 highlights Playstyle → the demonstration turns engine explanations ON by itself and
  slides the switch → Got it closes → reopening never shows it → the switch toggles standalone
  with persistence; clean console). Full suite 1,165 tests / 118 suites green.

---

## 2026-12-22 (slice 9) — Dopamine review mode adopted; the audit closed presentation candidate #6

### 22. Switching the review mode repainted the attribute and palette but left the commentary stale
- **What was broken:** `setSetting("reviewMode", …)` ran `applySettings` (root attribute + CSS
  palette flipped instantly) but no branch re-rendered the review panel — the insight column
  kept the previous mode's markup (no `dopamine-comment` class, no category dataset, plain
  SAN) until something else happened to repaint it.
- **How it was caught:** the browser check asserted the styled commentary right after the
  switch and failed on `styled:false` while the attribute/palette checks passed — the split
  symptom pointed straight at the missing render branch.
- **Fix:** `reviewMode` joined the render-time branch beside the badge keys (the commentary's
  styling is chosen at render time, like the coach disc's). Verified in the same harness:
  switch on → styled + dotted SAN + category dataset; switch off → all clear.
- **Verification:** `tests/review-effects.test.mjs` (5: overlay lifecycle/dedupe, book+forced
  never celebrate + motion-off, default untouched, full mode cycle, migration fallback) +
  `tmp-ext-test/dopamine-browser.mjs` (real review: default untouched → Dopamine applies
  attribute/palette/commentary/persistence → the effect plays on a fresh result → switching
  back clears everything; clean console). Full suite 1,127 / 117 suites green.

### Audit results that closed candidate #6 (no code, recorded so it is not re-audited)
- **`lib/fluid-actions.js` — skip:** `git grep` over upstream finds the module's definition
  and **no consumer at all** (dead upstream); the fork's learn-nav already carries its own
  inline `data-fluid` implementation. Nothing to port.
- **`lib/category-label.js` — skip for now:** its only upstream consumer is the board-hover
  badge tip (`badgeTooltip` feature, itself not ported); the fork's `q-tip` covers the tooltip
  niche with the static icons the owner keeps. Porting it would mean changing a surface's
  look or building the tooltip feature first — documented, not forced.
- **`lib/review-effects.js` + `.css` — adopted:** default `reviewMode:"normal"` (upstream's
  own default) keeps the fork's review byte-identical; the mode is opt-in. Upstream's full
  dopamine *comment renderer* (engine-line chips, threat panel) belongs to its refactored
  comment engine and was NOT ported — the fork keeps its commentary, taking only the
  presentation layer (class + dataset + the dotted SAN). The coach-replies coupling
  (`coachEngineReplies ?? reviewMode==="dopamine"`) is also not ported: the fork's coach
  defaults stay independent.

---

## 2026-12-22 (slice 8) — checkmate-badge adoption (lib/mate-mark.js) + Learn's ignored fifth argument

### 21. Learn passed a style option to `mateMark` — and the fork's ancestor `mate-mark.js` silently dropped it
- **What was broken (latent):** `lib/learning/workspace.js` called
  `mateMark(board, node, square, flipped, this.settings())` — a **fifth argument** that only
  exists in upstream's signature. The fork's `lib/mate-mark.js` was the older ancestor taking
  four parameters, so Learn's options were silently discarded on every call.
- **Why it mattered at adoption:** replacing the file with upstream's superset (four hash
  styles + appearance-aware `checkmateBadgeSvg` + `badgeKey` dedupe) would have activated that
  stale call — and Learn's standalone settings object carries no `checkmateBadge` key, so
  `checkmateBadgeSvg` would fall back to upstream's `'slab'` and **silently change Learn's mate
  badge** from the glyph it has always drawn (the `rounded` one) to a different style.
- **Root cause / how it hid:** the Learn module was ported from a later upstream point than
  `lib/mate-mark.js` itself — the call site expected the new signature while the library file
  stayed at the ancestor. An unused optional argument raises no error, and no fork test covered
  Learn's mate badge.
- **Fix:** adopt upstream's `lib/mate-mark.js` verbatim (strict superset — the fork's hardcoded
  glyph is byte-identical to its `rounded` style: same path, width 8.5, round cap, `#e02e2e`
  r=49 disc), with the fork defaulting `checkmateBadge: "rounded"` (upstream defaults to
  `"slab"`) so **no existing board changes**. Learn's call pins `checkmateBadge:"rounded"` —
  Learn is a standalone workspace (own store, never the review's settings) and the pin keeps
  its current appearance; a static test locks the pin. The style picker lives in
  Settings → Visual → "Checkmate marker" (four styles with samples); `setSetting` repaints the
  badge layer in place (`refreshMateBadgeStyle`, upstream's mechanism: the layer dedupes on the
  badge key, so the dataset moves with the content).
- **Verification:** `tests/mate-mark.test.mjs` — the five original behaviour tests pass
  unchanged (glow, aria-label, flip, variation, clearing) plus five new locks (style table +
  rounded-glyph identity against the old inline SVG, ink/enamel discs, migration validation,
  in-place refresh + repaint, the Learn pin). `tmp-ext-test/mate-badge-browser.mjs`: fool's
  mate → default badge is the old glyph with glow + label → Visual → "Checkmate marker" offers
  all four → picking Slab repaints in place and persists → clean console. Full suite
  1,122 tests / 116 suites green.

---

## 2026-12-22 (slice 7) — coach-panel badge settings UI (no shipped-code defects; the finds were in the tools)

### Session record: the bug hunt came up empty on shipped code — and that was verified, not assumed
- **What was built:** the "Coach panel badge" section (Review & Coach): appearance seg, live
  11-category preview, per-category emblem pickers, number-font dropdown; three display-only
  keys (`badgeAppearance`/`badgeFont`/`badgeSymbols`) with load-time validation
  (`migrateBadgeSettings`).
- **The hunt (shipped code):** the riskiest assumption — that a badge preference could not
  disturb saved reviews — was checked directly: `analysisSettingsKey()` is an explicit
  whitelist (engine build/depth/hash/skill/calibration version/annotation generation), so the
  new keys are structurally excluded; `settingsForStorage()` spreads `S.settings`, so they
  persist (browser-proven). The `gradeLabel` signature change (3 → 5 optional params) is
  backward compatible for every existing caller, and with default options its behaviour is
  byte-identical (the symbol branch only fires when an emblem is actually configured). The
  `seg()` extension defaults to the old rendering. No defect found.
- **The finds (tooling/tests, all fixed):** (1) the browser check's first option-click used a
  bare `[data-symbol="numbers"]` selector, which silently hit the FIRST matching menu in the
  panel (Brilliant's row) instead of Inaccuracy's — the check "passed" a no-op; scoped to
  `[data-symbol-category="inacc"]` it exercises the real path (and the font assertion then
  caught the stale emblem). (2) A test compared vm-realm objects with `deepStrictEqual`, which
  refuses cross-realm structure matches — `structuredClone` normalises (the harness's
  JSON-snapshot precedent exists for the same reason). (3) `setSetting` in a test needs
  `buildUI` first (`renderReview` mounts into `UI.review`).
- **Verification:** `tests/badge-settings-ui.test.mjs` (4) + the updated
  `tests/settings-categories.test.mjs` section list (the new section is intended; the test
  correctly demanded the update) + `tmp-ext-test/badge-settings-browser.mjs` — real browser:
  Enamel turns the coach disc into the enamel disc AND persists to storage, the Wave emblem
  changes both the preview cell and the live disc (numeral gone), Lato follows in the disc's
  font-family, console clean. Full suite 1,117 tests / 116 suites green.

---

## 2026-12-22 (slice 6) — the coach avatar covered the coach panel's score/eval

### 20. In the default (automatic) layout, the coach portrait sat ON the insight panel's head row
- **What was broken (user-reported, measurement-proven):** with the coach on (the default), the
  insight panel's head row — category badge, move, **score**, eval — ran full width UNDER the
  floating coach portrait. Measured at 1600×950: `ip-eval` was 100% inside the coach box
  (30×19px overlap = the entire element), and the score pill, when present, sat beside it in the
  same covered strip. The responsive grid layout was fine (its head kept a 104–182px clearance);
  only the fork's default composition was affected — i.e. almost every user.
- **Root cause:** the full-HD rule zeroed the head's clearance (`padding-right: 0`, commented
  "the evaluation stays at the right edge beside the coach") — but the layout engine places the
  coach box OVER the panel's right edge (`coach.x = sideX + sideW − coachW`), so the panel's
  right edge is *under* the portrait, not beside it. A second trap surfaced while fixing: the
  first attempt (`coach width − pad`) still left a 10px overlap, because the head's padding lives
  inside the panel's `transform: scale(...)` inner while the coach box is in stage pixels — at
  the measured 0.924 panel scale, 120 layout px of padding is only ~111 stage px.
- **Fix:** `applyLayout()` now writes the MEASURED coach box width (`--coach-box-w`) and the
  panel content scale (`--coach-panel-scale`) onto the stage; the full-HD head rule computes
  `max(0px, calc(var(--coach-box-w, var(--coach-clear)) / var(--coach-panel-scale, 1) - var(--pad)))`
  — stage px divided back through the scale, minus the ip-body padding that already counts
  toward the clearance. The `--coach-clear` constant stays as a safe over-clearing fallback;
  grid mode is untouched (the variables are removed when the composition is inactive).
- **Verification:** `tmp-ext-test/coach-overlap-browser.mjs` measures real rects and exact
  intersection areas in both layouts: before — eval overlap `{w:30,h:19}` (full element);
  after — **zero overlap on every head child in both layouts**, head padding exactly
  132/0.924−12 = 130.9px as derived. Same harness then proved the ported scored badge (below):
  disc renders with the category colour + numeral, the static icon stays, the old pill is gone,
  and Badge Space Mono loads from the bundled `fonts/`. Full suite green (1,113 tests).

---

## 2026-12-22 (slice 5) — upstream chess.js adoption (960-capable) + the en-passant landmine

### 19. `put()`/`remove()` wiped a legal en-passant square every time (pre-existing, inherited from upstream lineage)
- **What was broken:** `_updateEnPassantSquare` (called by `put()` and `remove()`) cleared the
  ep square on EVERY invocation, so an unrelated board edit silently deleted a legal en-passant
  capture. Proven: `4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 1` offers `dxe6`; after `put(N, h3)` the
  capture and the FEN ep field were both gone.
- **Root cause / how it hid:** two independent faults. (a) The occupancy checks compared squares
  against `null`, but this library represents empty squares as `undefined` (`delete` / `new
  Array(128)`) — `undefined !== null` is always true, so the "must be occupied/empty" clauses
  always fired. (b) The direction constants pointed the pawn-occupancy check at the push's
  DEPARTURE square (always empty after a double push) instead of the landing square `fen()`
  validates. It hid because the move pipeline never calls the function — only `put()`/`remove()`
  do — and the fork's only `put()` caller (`lib/learning/content.js` `setup()`) calls `clear()`
  first, leaving `_epSquare` EMPTY. The bug is byte-identical in the fork's base chess.js and in
  upstream's, so it predates the adoption; it was found by the mandatory bug hunt while
  verifying the adoption, not by a failing test (no fork test exercised ep through put/remove).
- **Fix:** rewrote the check to the geometry `fen()` already proves correct (landing square =
  `ep ± 16` toward the side to move's own back rank; the double-pushed pawn must still sit there;
  a pawn of the side to move must stand beside it; ep square itself must be empty) with plain
  truthiness instead of `null` comparisons. The adopted chess.js is otherwise upstream's file
  byte-for-byte (clean `git checkout upstream/main -- lib/chess.js`; the fork had not touched it
  since the base).
- **Verification:** `tests/chess960-chessjs.test.mjs` — legal ep survives `put()`, stale ep dies
  on `remove()`, un-capturable ep dies on `put()`; plus the suite's full 1,105 tests and a real
  browser review on the adopted library (nnue review + move-preview hover, clean console).
- **Adoption verification (the owner's "use the engine, I don't want any mistakes" rule):**
  `tmp-ext-test/chess960-oracle.mjs` replayed real Stockfish 19 against the library in both
  directions — SF played 120 plies from the standard start and 120 from a genuine 960 start
  (every bestmove legal in chess.js; castles carry `rookFrom/kingTo/rookTo` and land king+rook
  correctly; every chess.js FEN reparses identically and feeds back to SF), and chess.js played
  80 random 960 plies with SF's depth-1 bestmove inside its legal set at every position. The
  960 castle UCI shape (king-takes-rook) is pinned by Stockfish's own `UCIEngine::move` source
  (standard mode remaps `to` to the g/c file; 960 mode prints the rook square) and by unit tests
  accepting both input shapes.

### INCIDENT (not a code bug) — three false alarms, all caught by the verification discipline
- While probing the adoption I "found" three library bugs that were all MY bad test inputs:
  Shredder-FEN castling letters written as *pieces* (`RABGKBR1` — `A`/`G` are not pieces),
  display-oriented rank order forgotten in hand-built FENs (a "legal ep" position that actually
  had the capturing pawn two ranks away, and a 9-rank `4K1R2`), and an assertion using
  `startsWith('O-O')` — which `'O-O-O'` also matches. In every case the library was right and the
  probe was wrong; the engine-oracle and the FENE validator caught each one before any shipped
  code changed. Recorded because the lesson is the workflow: on legality-critical code, verify
  probes against an authority (the engine, `validateFen`, `get()`) before believing a failure.
- Two scratch-tool bugs in the same session (the oracle client awaited Stockfish's silent
  `position`/`setoption` commands and deadlocked; it also replayed the move history on top of the
  current FEN) hung/derailed the first oracle runs. Both fixed in the scratch harness; no shipped
  code involved.

### Hardening shipped with the adoption
- `buildPositions` (analysis.js) now refuses a **headerless** Chess960 start: the `[Variant]`
  header check cannot see a 960 game that arrives as `[SetUp]/[FEN]`, and the 960-capable chess.js
  parses it cleanly where the old library failed. The gate checks `isChess960()` on the STARTING
  position (a 960 game can lose all castling rights mid-game and report standard at the end) and
  throws the same message the header produces. Locked by `tests/chess960-chessjs.test.mjs`.
- The move-preview castling derivation (slice 4's fork adaptation) became dead code once the
  adopted chess.js attaches `rookFrom`/`kingTo`/`rookTo` to every castle — removed, with the
  two-slide lock kept in `tests/move-preview.test.mjs`.

---

## 2026-12-22 (slice 4) — move-preview port (upstream #5, display-only)

### 18. A naive port would have shipped a castling preview where the king slides but the rook pops
- **What would have gone wrong:** upstream's `slide()` reads `move.rookFrom`/`move.kingTo` —
  fields its 960-capable chess.js attaches to castling moves. The fork's chess.js does not
  (verified from a castling-legal position: the generated move is `{from:'e1', to:'g1',
  piece:'k'}` — no rook fields, though the object-form O-O executes correctly and moves the
  rook). Without an adaptation the hover preview would animate the king e1→g1 while the rook
  teleported to f1.
- **Fix:** the port derives the rook's slide from the king's two-square jump when the move
  object carries no rook fields (kingside `h→f`, queenside `a→d`, on the king's rank);
  upstream's 960 branch is kept intact, so both shapes work if the fork ever adopts upstream's
  chess.js (Chess960 candidate #1).
- **Verification:** `tests/move-preview.test.mjs` counts WAAPI slide calls — a castling preview
  must animate **two** slides (king + rook) where a quiet move animates one; plus painted-layer
  assertions (king on g1, rook on f1, origins empty, real board untouched), hold/release/unwind
  teardown, the `motion:false` path and bad-input refusal. Real browser
  (`tmp-ext-test/move-preview-browser.mjs`): a real nnue review → hovering an insight link opens
  the layer with 32 pieces (the correct pre-decision FEN) → pointer leave releases → Escape
  cancels → clean console.
- **Audit notes (no defects found):** the fork already shipped the supporting CSS
  (`.board{position:relative}`, `.sq.anim-top`, `.sq.has-badge`) — only the three
  `.move-preview`/`.previewing-move` rules were missing. And an early "the fork's chess.js
  rejects castling" scare was a probe artifact: castling is simply illegal from the start
  position (f1/g1 still occupied).

---

## 2026-12-22 (slice 3) — overview-reveal port (upstream #5, display-only)

### 17. Two defects a naive port would have shipped — caught before it landed
- **What would have gone wrong #1 — restored reviews replayed the count-up on every open.**
  The reveal's mount guard rides on `S.restoredAnalysis`, a field the fork never had: its
  restore path (`canRestoreAnalysis`) filled in the saved evals but set no marker. Upstream's
  rule is explicit ("Saved reviews open with their full results"), so without the flag every
  reopened game would animate its numbers from zero — the exact behavior upstream guards against.
  **Fix:** the restore branch now stamps `S.restoredAnalysis = !!restored` on every apply pass,
  and the mount guard reads it. **Reproducing test:** the integration test in
  `tests/overview-reveal.test.mjs` (restored flag set → no slots, no `data-revealing`), plus the
  real-browser phase 2 (reopen the same game → full results, zero replay).
- **What would have gone wrong #2 — the reveal rendered garbled.** The module emits
  `.acc-reveal-slot/ghost/ink/accessible` spans; upstream styles them in `lib/panel-designs.css`,
  a file the fork does not have. Porting the JS alone would have stacked the ghost, ink and
  accessible copies visibly on top of each other. **Fix:** the four rules live in `styles.css`
  now, with a **structural lock test** so a deleted rule fails the suite.
- **Harness lessons re-confirmed the hard way:** the `job:<id>` handoff is one-shot — the
  second-open browser phase died on "Analysis data not found" until the job was reseeded
  (AGENTS.md documents the trap; the script now reseeds). And headless Brave defaults
  `prefers-reduced-motion: reduce`, so the first run's "window not caught" INFO was the reveal
  *correctly skipping* — pinning `no-preference` caught it live (`revealing: true`, 14 slots,
  ink mid-count at `11.8`).
- **Verification:** `tests/overview-reveal.test.mjs` (7 tests: controlled-frame animation to
  completion + restore, `once` semantics, `matches`, reduced-motion skip, disabled mount, the
  CSS lock, and the renderStats integration incl. the restored guard), full suite 1091/1091, and
  `tmp-ext-test/overview-reveal-browser.mjs` (real nnue review → caught the animation window →
  settled to the true values with phase bands intact → restored second open never replayed →
  clean console).

---

## 2026-12-22 (slice 2) — phase-performance port (upstream #5, display-only)

### 16. A corrupt accuracy value was banded "Blunder" instead of "no data"
- **Broken logic:** the fork's inline `accuracyBandCategory` guarded only non-finite values —
  an out-of-range accuracy (`-5`, `150`, from a corrupt save or a hand-edited backup) fell
  through to the `"blunder"` band and painted the summary as if the number were real.
- **What went wrong:** the inline threshold table predates the guarded version reaching the
  fork; when the banded overview was ported (`d406deb7`) the band colours came across but the
  range guard did not.
- **Fix:** ported upstream's `lib/phase-performance.js` **verbatim**; `accuracyBandCategory` now
  delegates (`phasePerformance(value)?.category ?? null`) — one threshold table shared by the
  dials, scorecards and phase rows. The port also brings upstream's behaviour of banding each
  phase accuracy in the banded overview (like `renderPhaseReport`'s cells): `data-phase-category`
  + the QUALITY colour inline, Elo columns neutral, a missing score never banded.
- **Verification:** `tests/phase-performance.test.mjs` (thresholds + the range guard, `-5` →
  null), extended `tests/accuracy-band-overview.test.mjs` (phase rows banded per side, missing
  score unband, Elo columns neutral), and the real-browser check
  `tmp-ext-test/phase-band-browser.mjs` (a real nnue review → banded, coloured phase cells,
  scorecards intact, clean console). Full gate 1084/1084.
- **Harness note:** the first run failed with `phasePerformance is not defined` — the vm harness
  strips every `import` line, so a new `lib/` module analysis.js imports must also be injected
  into `tests/helpers/app.mjs`'s context. Recorded as a reminder in AGENTS.md's Test Notes.

---

## 2026-12-22 — keyboard-accessible library rail (upstream port #6, adapted + enhanced)

### 15. The library rail was mouse-only — keyboard users could not open the Library at all
- **Broken logic:** `.lib-tab` was a plain `div` with `cursor: pointer` — not focusable, and
  clicking it did nothing. The rail opened only through CSS `:hover` (or the import-pin class),
  so a keyboard user had **no way** to reach the saved-games panel, and a mouse user who clicked
  the tab got no response. Upstream had already rebuilt this component as a focusable button with
  `aria-expanded`, Escape-to-close and an inert closed panel; the fork's rail never received that.
- **What went wrong:** the fork's hover-only rail predates upstream's redesign and was never
  revisited; the closed panel additionally stayed in the tab order (the separate 2026-12-20
  visibility fix, entry #14, addressed that half).
- **Fix (adapted from upstream, enhanced):** the tab is now a real `<button>` **Tab stop**
  (upstream's is `tabindex="-1"` + programmatic focus — the fork's users need to Tab to it), with
  `aria-label` matching the visible text, `aria-controls`/`aria-expanded`, and a panel `id`.
  The import-only `setLibraryOpen(open)` became the shared open-state function with upstream's
  guard (a running import keeps the rail open) and `{force}` semantics; hover, click, focusout,
  Escape (close + refocus) and outside-mousedown all route through it; the `.open` class replaces
  `import-pinned`; the closed panel is inert **and** visibility-hidden.
- **Verification:** `tests/library-rail.test.mjs` (6 tests: button/ARIA contract, click toggle,
  Escape + focus return, hover, outside click, import-pin guard incl. force) and the real-browser
  check `tmp-ext-test/library-rail-browser.mjs`: an actual Tab-key walk reaches the tab at stop
  #27 with a `solid 2px` ring, real Enter opens it (aria-expanded, panel visible, inert off),
  real Escape closes it and returns focus, the hover path works, and the console stays clean.
- **Harness discovery recorded in AGENTS.md:** CDP button activation needs `rawKeyDown + char +
  keyUp` — `rawKeyDown` alone moves focus (Tab worked) but never activates a button (Enter did
  not), which cost one false "wiring broken" diagnostic before the char event was added.

---

## 2026-12-20 (polish 2) — adapting upstream UI code (focus/press states + a real tab-order bug)

Context: the ask was "use upstream code in the UI updates". Upstream's tip (`6f52778a`, 2026-12-04)
has not moved since the port ledger's base, and the fork's design registries are a superset of
upstream's — so there were no new upstream *variants* to port. What upstream does have is richer
interaction-state CSS (`:focus-visible` 38 rules vs the fork's 15, `:active` 8 vs 2); the shared
components were adapted rule by rule (section-rail disc ring + press scale, accuracy-panel rings,
Reorganize selects, settings chips, controls-bar press outline) and recorded in
`docs/UPSTREAM_PORT_STATUS.md`. The Learn `:active` states were already ported with the workspace.

### 14. Tab walked into the invisible library panel
- **Broken logic:** the closed `.lib-panel` was moved off-screen with `transform: translateX(-100%)`
  only — transform does not remove an element from the tab order or from pointer hits, so a
  keyboard user tabbing through the review page landed focus on the invisible library controls
  (rescan/import/list buttons) hanging off the left edge, with no visible focus anywhere.
- **What went wrong:** the rail is hover-opened, so mouse users never saw the hazard; upstream had
  already re-shaped this component (a focusable `.lib-tab` button with `aria-expanded` and
  Escape-to-close) but the fork's rail is still the hover-only `div`, and the closed state's
  visibility was never considered.
- **Fix:** the standard pattern — closed panel `visibility: hidden` with
  `transition: transform .26s, visibility 0s linear .26s` (the slide-out animation stays visible);
  hover/import-pinned `visibility: visible` with an immediate visibility transition.
- **Verification:** `tests/styles-a11y.test.mjs` (structural lock on the ported rules and the fix)
  plus the real-browser check `tmp-ext-test/styles-a11y-browser.mjs` (Brave over CDP, 1600×950
  viewport — the rail is hidden by design below 1100×600): Chrome parsed all 1032 rules including
  the ported ones; an 83-stop Tab walk showed the section-rail ring on the disc
  (`outline: none` on the button, `solid` on the disc, by design) and **zero** stops inside the
  closed panel; hovering the rail flipped the panel to `visible` and leaving returned it to
  `hidden` after the slide-out.
- **Follow-up recorded in the ledger:** the fork's library rail is still mouse-only — upstream's
  keyboard-accessible `.lib-tab` button is candidate #5 in `docs/UPSTREAM_PORT_STATUS.md`.

---

## 2026-12-20 (polish) — popup + Progress accessibility

### 13. The popup shipped with no keyboard focus styling and no reduced-motion guard at all
- **What was broken:** `popup.html` (its own inline design system) had **zero** `:focus-visible`
  rules and **zero** `prefers-reduced-motion` handling while running seven transitions: keyboard
  users got Chrome's default UA ring on a themed dark UI, and motion-sensitive users had no way to
  opt out. The analysis page (`styles.css`) and Learn (`learn.css`) already had both; the Progress
  page was audited and **already ships** a global focus ring plus a blanket
  `* { animation/transition: none !important }` guard and a `reducedMotion()`-checked count-up —
  no change needed there.
- **Fix:** house-style accent rings (`outline: 2px solid var(--accent)`) on
  `button/select/summary/a:focus-visible` (tightened offsets for recent rows and chips); inputs
  and textareas keep their existing border-colour focus indicator instead of doubling it; and the
  same blanket reduced-motion guard progress.html uses.
- **Verification:** `tests/popup-a11y.test.mjs` (structural: the rules exist in the shipped block
  and parse as valid CSS through JSDOM) **plus** a real-browser check
  (`tmp-ext-test/popup-a11y-browser.mjs`, Brave over CDP): a Tab walk hit 11 distinct controls and
  every BUTTON/SUMMARY/SELECT showed a computed `solid 2px` ring; with `prefers-reduced-motion`
  pinned to `no-preference` `.primary` computed `0.15s, 0.05s` transitions, and under emulated
  `reduce` every control computed `0s`.
- **Discovery recorded in AGENTS.md:** headless Chrome/Brave defaults `prefers-reduced-motion` to
  **reduce** — the first run of the browser check "failed" precisely because the guard was already
  silencing transitions. A check that asserts motion must pin `no-preference` first.

---

## 2026-12-20 — deep bug-hunt session (adversarial probes + untested paths)

Method: read the un-audited modules end to end (`library-import.js`, `game-statistics.js`
insights, `analyze-flow.js`, `playstyle.js`, `tcn.js`, `move-animation.js`, the puzzle badge/arrow
modules), then probed every pure function with adversarial inputs
(`tmp-ext-test/bug-probe.mjs` — reusable, gitignored) and checked each suspicious result against
the tests and the real data before touching anything.

### 10. Playstyle stats silently dropped games whose numbers arrived as strings
- **Broken logic:** `lib/playstyle.js` `norm()` filtered with strict `Number.isFinite(rec.myAcc)`
  (and the same for `opAcc`/`myRating`/`opRating`). A record carrying `"82.4"` instead of `82.4` —
  possible from hand-edited backup JSON or an older save — was treated as "no score" and vanished
  from `avgAcc`, `bestAcc`, `worstAcc`, `avgElo`. Probe proof: two games (82.4-as-string + 70)
  reported `avgAcc: 70` instead of `76`.
- **What went wrong:** same family as the `library-store` `myAccSort` bug fixed on 2026-12-18
  (entry 9): one coercion line among neighbors, asymmetric with `savedAt` which *is* coerced.
- **Fix:** `norm()` now coerces numeric strings (`num()` helper); non-numeric, empty and null stay
  `null` — exactly like a missing score.
- **Verification:** new test in `tests/playstyle.test.mjs` (string `myAcc`/`myRating` count; junk
  stays out). Honest footnote: my **first** version of the fix crashed on numeric input
  (`value.trim()` on a number) — the pre-existing suite caught it before it shipped.
- **Commit:** this session's commit (see git log).

### 11. The TCN promotion path was completely untested (verified, then locked)
- **What went wrong:** `decodeTcn`'s promotion branch (`to` indices 64-81 → piece + one of three
  destination-file options) had **zero** test coverage — the fixtures are real games with no
  promotions. A subtle off-by-one there would mis-decode every promotion in every live guest-game
  import.
- **Investigation:** every form was verified against real boards through `lib/chess.js`: push
  (`0~` → e7-e8=Q), capture-left (`Z{` → d7-c8=Q), capture-right (`Z}` → d7xe8=Q), black push
  (`m~` → e2-e1=Q), black capture (`m}` → e2xf1=Q), underpromotion (`0^` → e7-e8=N) — all legal.
  Two probe traps documented for the next agent: a FEN that leaves a side in check makes chess.js
  reject *every* move (three false "decoder bugs" came from exactly this), and this chess.js takes
  strict SAN (`d8=Q`, not `d8q`).
- **Fix:** not a code bug — a coverage gap. Two tests added to `tests/tcn.test.mjs` (decode shapes
  + legality on valid boards).
- **Verification:** both new tests pass; the 61-ply real-game fixtures still decode identically.

### 12. `tcn.js`'s alphabet comment invited a "fix" that would corrupt the decoder
- **What went wrong:** the module comment said "84-char alphabet" while the string is **85 chars
  with one duplicate `+`** — intentional, matches the chess-tcn-js reference, and locked by an
  existing test ("85 chars, 84 unique"). The comment misled this hunt's first pass into flagging
  the duplicate as a bug (an `INDEX` map overwrite) before the test file revealed the intent.
- **Fix:** comment corrected to state the truth (85/84-unique, duplicate intentional, indices
  0-63 squares / 64-81 promotions / rest markers) and to warn against "fixing" it.
- **Verification:** no code change; `tests/tcn.test.mjs` alphabet-shape test unchanged and green.

### Investigated and cleared (not bugs — do not "fix")
- **`decodeTcn`'s `from > 75` skip**: documented drop/variant markers; real moveLists decode
  exactly (61-ply fixture), and any genuinely bad input fails loudly in `chess.move` → the caller
  falls back to the page's move list. Silently-skipping was checked against the "wrong game" risk:
  misalignment makes the following `chess.move` throw, which is the safe failure mode.
- **`GAME_ID_RE` not matching bare `/analysis/{id}`**: documented intended coverage
  (`/game/{id}`, `/game/live|daily/{id}`, `/analysis/game/live/<id>/review`); `analyze-flow.js`
  carries a built-in diagnostic that warns to widen the regex if the scheme ever changes.
- **`moveAnimationDuration` returning NaN for a garbage `animSpeed`**: the slider is bounded 1..10
  and `learn.js` guards with `Number.isFinite`; a bad value only affects a CSS transition speed.
- **`displacedBy` / `trimLibrary` / `importRoom` math, `rangeSince` year boundary, `approx`
  rounding edges, `isValidUsername`, `formatTimeControl` (`"1e3"` → `"1 s"` parseInt semantics)**:
  all probed; garbage in, harmless out, correct at the boundaries.
- **`lib/game-statistics.js` insights** (`decisionInsights`/`replyInsights`/`criticalDecisions`/
  `timingInsights`): conservative "unavailable → null" guards throughout; no defect found.

---

## 2026-12-18 (evening) — bug-hunt + dead-weight session

### 1. The popup said "1 games loaded" after fetching a single game
- **Broken logic:** `popup.js` `recentCountStatus()` pluralized only its "All …" branch:
  `All ${n} game${n === 1 ? "" : "s"} loaded…` was correct, but the partial-load branch (more
  pages remain) hardcoded `` `${n} games loaded. Click one to review it.` `` — so exactly one
  game rendered "1 games loaded. Click one to review it."
- **What went wrong:** the two branches were written at different times and only one got the
  pluralization guard. Nothing tested the partial-load status text, so it never surfaced.
- **Fix:** applied the same `game${n === 1 ? "" : "s"}` guard to the second branch, and added the
  matching catalog row `{0} game loaded. Click one to review it.` in all 15 workspace languages
  (495 catalog lookups machine-verified through the real parser, 0 problems).
- **Verification:** new regression test in `tests/popup-language.test.mjs` (a `done: false` pager
  with one game must render "1 game loaded. Click one to review it."); `recent-games`,
  `popup-language`, `i18n` suites green (40/40).

### 2. Lichess rows rendered "blitz 3+0" while Chess.com rows rendered "Blitz 3+0" — and the lowercase never translated
- **Broken logic:** `recent-games.js` `describeDetails()` printed `entry.timeClass` verbatim.
  The Chess.com API supplies a title-cased `time_class` ("Blitz"); Lichess entries carry lowercase
  ("blitz" from `timeClassFromLichessTimeControl`, locked by an entry-level test). The same popup
  therefore showed two casings for the same concept, and only the title-cased text matched the
  translation catalog rows (`Blitz`/`Rapid`/`Bullet`/`Classical` exist; lowercase does not) — so
  Lichess time classes were never translated in any language.
- **What went wrong:** a display concern lived in the data layer. The tests locked the lowercase
  *entry* value (correct — the entry data should stay as the platform reports it), which made the
  lowercase *display* look intentional.
- **Fix:** title-cased the first letter in `describeDetails()` (display layer only; entries and
  their locked tests untouched), updated the three display assertions to the new spec, and fixed
  the doc comment.
- **Verification:** `tests/recent-games.test.mjs` green; catalog rows now match both sites.

### 3. `browser-smoke.mjs` leaked a full extension copy + browser profile on every run (~520 MB accumulated)
- **Broken logic:** every run `mkdtemp`'d a staging copy of the packaged extension per package and
  a Chrome profile directory under `web-ext-artifacts/` — and never removed them. 29 leaked Chrome
  copies (494 MB) + 10 Firefox copies had accumulated.
- **What went wrong:** cleanup was simply never written; the directories are inside a gitignored
  folder, so nothing ever flagged them.
- **Fix:** staging dirs and profiles are tracked in `stagingDirs` and removed in the `finally`
  block (after the browser is killed, with a 500 ms settle for profile locks).
- **Verification:** syntax + lint green; the existing `release-0.2.5-ID82eT` record still works
  (a full smoke run is exercised by CI's `browser-smoke.yml` and locally on demand).

### 4. Dead CSS rule and a dead selector query
- **Broken logic:** `styles.css` still carried `.section-rail.is-compact { … }` although the only
  code that ever toggled `is-compact` was the dead `place()` method removed earlier the same day
  (entry 7 below). `lib/learning/workspace.js` `positionCentered()` queried
  `.section-rail.is-compact:not([hidden])` first — but the Learn page never contains a section
  rail (that lives on the analysis page), so the query could never match and always fell through
  to `.topbar`.
- **What went wrong:** both were left behind by the earlier `place()` removal — the CSS rule was
  outside the file that changed, and the Learn query was ported code nobody re-audited.
- **Fix:** removed the CSS rule; simplified the Learn query to `.topbar` with a comment explaining
  why.
- **Verification:** learning suites green (8/8); lint green.

### 5. 5.17 GB of stale build artifacts
- **What went wrong:** `web-ext-artifacts/` held 77 directories: every superseded build
  (`release-0.2.0` … `release-0.2.5`, including 14 stale builds of the current version) plus all
  leaked smoke staging dirs from entry 3.
- **Fix:** deleted everything except `release-0.2.5-ID82eT` (the directory `latest-release.json`
  points `test:browsers` at) and the JSON records — **5.17 GB → 0.86 GB**. Also removed this
  session's spent one-shot scratch scripts (`add-i18n-rows.mjs`, `add-singular-row.mjs`,
  `probe-popup-strings.mjs`); the reusable harnesses (`popup-i18n-browser.mjs`,
  `verify-i18n-rows.mjs`) and the AGENTS.md-referenced `preview-fixture.mjs` stay.
- **Lesson recorded:** keep only the current release directory; the smoke script no longer leaks
  (entry 3).

---

## 2026-12-18 — localization first slice (popup) session

### 6. Every language switch logged `ERR_FILE_NOT_FOUND` in the console
- **Broken logic:** `loadLanguage(id)` dynamically imported `lib/i18n/messages/<id>.js`, which did
  not exist for any language (the fork had not ported upstream's per-language settings catalogs).
  The lenient `.catch(() => null)` kept the feature working — the interface still translated via
  the workspace catalog — but the browser logged a failed resource (`net::ERR_FILE_NOT_FOUND`) on
  **every** language switch.
- **What went wrong:** "graceful degradation in JS" was mistaken for "no observable failure". In
  this repo a console `ERR_FILE_NOT_FOUND` is precisely the signature of a black-screen module
  error (see AGENTS.md), so benign-looking console noise is still a defect.
- **Fix:** created empty placeholder catalogs for all 16 languages (`lib/i18n/messages/*.js` —
  `{messages: {}, text: {}, context: {}}` with a comment pointing here and to
  `docs/TRANSLATIONS.md`). The dynamic import now resolves cleanly; settings strings fall back to
  English until the settings slice fills them.
- **Verification:** the real-browser check (`tmp-ext-test/popup-i18n-browser.mjs`, Brave over CDP:
  English default → French render → live switch to German) passes with **zero** console errors,
  warnings or exceptions.

---

## 2026-12-18 — test/CI hardening + stale-tree session

### 7. Dead `place()` in `lib/section-rail.js` hid a real logic flaw
- **Broken logic:** the 23-line upstream placement method was never called (analysis.js positions
  the rail itself via `placeSectionRail()` because upstream's rect math could land it off-screen)
  and had zero coverage. Its `fits` computation could still report `true` when the rail extended
  past the caller's `bottom` limit: when the limit was too tight for the minimum rail height, the
  code kept the unlimited `bottom` and passed the fit check anyway.
- **What went wrong:** ported dead code that nothing audited; the only "test" was a query
  selector in the Learn page that could never match (entry 4).
- **Fix:** removed the method (and its now-dead CSS rule, entry 4) with a comment explaining why
  there is deliberately no placement method. Also removed the unread `t: Date.now()` field both
  `gamecache.js` setters wrote (the LRU index owns ordering; nothing ever read `t`).
- **Verification:** `check:imports`, full suite, lint green (commits `7f8d4dc7`, `b68f438d` era).

### 8. `browser-smoke.mjs` had Windows-only browser paths and crashed when a browser was missing
- **Broken logic:** the script fell back to hardcoded `C:\Program Files\…` paths and, when the
  binary was missing (no Firefox on this machine), died with an `ENOENT`-style failure that killed
  the whole run — the Chrome half never reported. On Linux/macOS it could not run at all.
- **Fix:** per-platform candidate resolution (`CHROME_PATH`/`FIREFOX_PATH` still win), a missing
  browser is skipped with a loud warning and a skip entry in `browser-smoke-results.json`, and the
  run fails only if **nothing** ran; review wait budget raised 120 s → 300 s for slower CI runners.
  New CI workflow `.github/workflows/browser-smoke.yml` builds the packaged extensions and runs
  the smoke on every push to `main` + PRs.
- **Verification:** proven locally on Brave — Chrome half ran end to end (migration, both engine
  builds' reviews, 5,002-record library, Progress page), Firefox half skipped cleanly (commit
  `e3e88937`).

### 9. `library-store.js` indexed string `myAcc` as `-1`, silently breaking accuracy sort
- **Broken logic:** `normalizeRecord()` coerced `savedAt` and `opRating` to numbers for their sort
  indexes but compared `myAcc` with bare `Number.isFinite(clean.myAcc)` — a legacy/v1 record whose
  `myAcc` arrived as a string (`"82"`) indexed as `-1` and sorted **below every real score**.
- **What went wrong:** an asymmetry between three adjacent coercion lines; no v1-era record had a
  string `myAcc` in practice, so it never surfaced — the new v1→v2 upgrade test found it.
- **Fix:** coerce like the other two (`Number.isFinite(Number(clean.myAcc)) ? Number(clean.myAcc) : -1`).
- **Verification:** `tests/library-store.test.mjs` (new, fake-indexeddb) asserts the v1→v2 upgrade
  normalizes `"82"` → 82; full suite green (commit `cd199a20`).

### INCIDENT — stale working-tree copies nearly reverted shipped fixes (not a code bug)
- **What happened:** five files (`analysis.js`, `background.js`, `lib/identity.js`,
  `lib/playstyle.js`, `progress.js`) carried uncommitted edits that byte-matched **older commits**
  (e.g. `lib/playstyle.js` == `0f2d0681`, before the win/loss seat fix `d630afdd`): they reverted
  the playstyle seat logic, the accuracy NaN guard, the `rememberAccount` hardening, and deleted
  the Progress Playstyle section — breaking 3 test suites while HEAD passed them 22/22 (proven in
  a detached worktree of HEAD).
- **How it was handled:** the user chose to discard (`git restore`); tree returned to green.
- **Lesson:** when `git status` shows modifications you did not make, match each file against
  history (`git diff <commit> -- <file>` per recent commit) **before** trusting or committing it —
  stale copies can pass a casual read as "feature work" while silently reverting fixes.
