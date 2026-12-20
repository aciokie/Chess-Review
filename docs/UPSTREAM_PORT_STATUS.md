# Upstream port status

This is a behavior-first port, not a merge/rebase. The source is the fetched `upstream/main` tip `6f52778a` (2026-12-04). At the shared base `df5d917b`, the fork has 340 local-only commits and upstream has 2,148 upstream-only commits; the raw diff includes research datasets, generated media and other non-product material. Port maintained user-facing advantages in tested slices, not those files wholesale.

## Preservation contract

Every port keeps the fork's existing features, including all puzzle/practice behavior. In particular, do not replace:

- Review mistake practice (`S.practice`) or the `analysis.html#explore` route.
- Chess.com guest-game import, the post-game accuracy preview, recent-game lookup/cache, or the Progress page and backup.
- Layered identity/seat rules, safe cross-tab library saves, or the review retry UI.
- The SF19 exact depth-22, one-line scoring protocol and its matching fitted evidence; no upstream scoring/model/budget change ships without a complete fork-specific recalibration.
- Native SF19 selection/fallback, engine comparison, or tactical-motif badges.

The upstream Learn workspace is a separate page/state store; it must not take over the review's practice state or game library. A new page never routes through `#explore`.

## Ported or already present

| Area | Status | Evidence / notes |
|---|---|---|
| Full-HD automatic layout, Reorganize/group transforms, accuracy pages, graph designs, screen-size preview, modern settings, sound packs, identity, save retry, coach interaction, and review-rendering/performance work | Already present in the fork | Architecture and tests are documented in `AGENTS.md`. Port behavior only if an upstream change demonstrably improves it. |
| Modern phase-accuracy report | Ported | `d28e1d0b`; corrected phase boundary in `0c70ce33`. |
| Variation-analysis preview callback | Ported | `e10c73ca`. |
| Learn workspace and offline puzzle content | Ported in `a0d37ca2` and `df4eb250` | Popup → standalone `learn.html`; 50,000 Lichess CC0 puzzles, lessons, opening courses, puzzle Elo/progress, Time Attack and Knockout. Solved puzzles can open display-only analysis on the selected engine with the review's fallback order; it never writes scoring evidence. It uses a separate `learning:v1` store. Package splitting keeps each browser JSON part bounded; source data remains intact. Existing review mistake practice and `#explore` remain separate. |
| Exact promotion identity in review mistake practice | Fork-side correctness fix in `653d8e75` | A queen promotion can no longer pass when the stored answer promotes to another piece. |
| Preserve completed review when Workers changes | Ported/adapted in `2ebba85d` | The finished review remains while the selected worker count is saved. |
| Bulk import of a chosen range of historical games into the Library | Ported in `df4eb250` | Uses the fork's recent-game pager, counts before review, deduplicates, previews time/capacity with fork-specific SF19 WASM/native priors and separate fast-estimate keys, preserves all favorites and the fork's 1,000-game cap, and runs each game through the normal protected save path. Import depth is job-scoped; imported games do not claim identity or enter player-history inference. The pinned sidebar stays visible until dismissed. Packaged-browser import smoke is passing. |
| Performance-band Accuracy overview | Ported in `d406deb7` | Adds the upstream band-colored overall accuracy and estimated rating to the fork's detailed phase report while retaining its Opening/Middlegame/Endgame rows. Modern users migrate once; Original and prior phase choices remain available. The bands are display-only, with no scoring or evidence changes. |
| Engine explanations in Insights | Ported in `2c0a9d98` | Optional `Engine explanations` setting adds a rule-based explanation from stored PV/eval evidence, alongside—not instead of—the fork's coach commentary. It starts no search, never alters accuracy/rating, and stays hidden during review mistake practice and unplayed Explore variations. |
| Advanced decision/clock insights | Ported in the current slice | Adds reply/recovery, time-pressure, snap/long-think, and critical-decision measures to Advanced stats. Move links step through the exact included decisions; critical decisions are unavailable unless every scored decision has a coherent exact line pair. No extra search or score changes. |
| Interaction-state CSS (focus rings + press states) | Adapted from upstream tip `6f52778a` | Six rule sets ported onto fork components: section-rail disc focus ring + press scale (the fork's disc had no base transition, so it gained `transform .12s`), accuracy-panel/`.acc-page` rings, Reorganize select ring, settings-chip ring, controls-bar `aria-label` press outline (the fork labels those buttons exactly like upstream). Learn's `:active` states already arrived with the workspace port. NOT ported: upstream's `.lib-tab` is a focusable `<button>` with `aria-expanded` + Escape handling — the fork's rail is a hover-only `div` (see candidates). Fork-only fix in the same slice: the closed `.lib-panel` is now `visibility: hidden` (transform alone left it in the tab order — Tab walked into invisible off-screen controls). Locked by `tests/styles-a11y.test.mjs` and the real-browser check `tmp-ext-test/styles-a11y-browser.mjs` (Tab walk: ring on the disc, zero panel stops, hover opens/closes). |

## Remaining maintained upstream candidates

1. **Chess960 support** — currently refused by the fork. Keep variant legality/PGN/engine capability separate from standard calibrated scoring; do not report standard SF19 rating evidence for Chess960.
2. **Player Profile / shareable game-history story** — a large independent product surface. Reuse and preserve the fork's account-scoped Progress, identity and privacy guarantees; avoid cross-account leakage.
3. **Localization framework and translations** — real user-facing capability, but a broad port across the fork's divergent UI. Migrate strings in tested slices; require complete fallback and coverage before shipping a language.
4. **Remaining Learn refinements** — review all current maintained learning/puzzle improvements against the ported workspace. Keep source attribution, offline operation, difficulty/answer validation, local progress and package size intact.
5. **Keyboard-accessible library rail** — upstream ships `.lib-tab` as a focusable `<button>` (aria-label, `aria-expanded`, Escape closes, focus management); the fork's rail is a hover/import-pinned-only `div`, so keyboard users cannot open the Library at all. Porting it is a JS+CSS state slice (hover-only → class-driven open state), not a CSS copy; the closed-panel visibility fix (2026-12-20) already removed the invisible-focus hazard.

## Not a port target by default

- The upstream research workspace, frozen experiments/evidence artifacts and `research:` commits are not product features. A production improvement needs a current maintained user-facing behavior, a compatible evidence contract, and fork-specific tests.
- Puzzle leaderboards that upstream later removed are obsolete; the current upstream direction is local per-mode statistics. Do not add a remote leaderboard or new host/permission without a separate privacy decision.
- Upstream scoring, rating-model, engine-budget and MultiPV changes are blocked unless they match this fork's protocol and are accompanied by a full evidence/model refit. The fork's fixed depth-22 MultiPV-1 scoring search is intentional; runner-up annotation is separate.
- Pure store-copy, branding and animation polish is lower priority than correctness, offline puzzle reliability, and review quality.

## Acceptance per slice

Each slice must include tests for its behavior and the neighboring fork contract it touches. Before commit: `npm run check:imports`, `npm test`, `npm run lint`, `npm run verify:engines`, offline public-model reproduction if scoring-related, package build when shipped, and a real packaged-page browser check for UI/resource paths. The current host has no Firefox browser, so Firefox package behavior still needs an environment that can run Firefox before claiming real-browser verification there.
