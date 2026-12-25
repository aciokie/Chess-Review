# Privacy — what Chess Review stores and sends

Chess Review is a local tool: **no server of ours exists, and nothing you do is uploaded to one.**
This document lists every place data leaves the machine or is kept, so a reader can audit the
extension against it.

## What stays on your machine

- **Your games and reviews.** Saved reviews, the library, per-game analysis caches, the PGN cache,
  your typed handle, remembered sign-ins, layout, settings and the Player profile's collected rows
  and engine samples all live in the browser's own extension storage (IndexedDB / `chrome.storage`).
  They never leave the profile directory of your browser.
- **The Player profile** (`lib/profile/*`) collects games from the sites **you are signed into**,
  using the same public endpoints the review archive already uses, for the accounts you choose in
  its header. It stores the collected rows and a bounded engine-sample cache so a later visit does
  not re-fetch or re-search them. Deleting the profile's data (its gear menu) removes those rows.

## What leaves the machine, and when

- **Game fetches.** Opening a review, the recent-games list, the archive and the profile each fetch
  from `chess.com` / `lichess.org` (the public game/ndjson endpoints) for the account or game you
  asked about. This is the same traffic the sites themselves serve to your browser.
- **Finished Chess.com bot games** are the exception: their moves and result are read from the page
  you already have open and the PGN is rebuilt locally, so reviewing one needs **no** lookup request.
  The Share dialog is never read.
- **Share links.** A shared review or profile is a URL fragment carrying only what you chose to
  share: a game's PGN + minimal metadata, or a profile's *trimmed* report (counts, ratings series,
  openings, opponents, habits — **no PGNs, no library, no identity beyond the public username**).
  The fragment is decoded locally by the recipient's extension; it is never posted anywhere.
- **Engine analysis runs locally.** Stockfish (bundled WASM, or the optional native helper) runs in
  your browser. The profile's accuracy check does the same, in the offscreen document.

## What is never collected

- No analytics, no telemetry, no crash reporting, no remote configuration.
- No signing into anything by the extension itself: sign-in state is *read* from the page you are
  already on, to seat a board and to label whose game it is.
- The profile's share payload is sanitized on decode (`sanitizeReport`): sizes are capped, strings
  truncated, and only `chess.com` / `lichess.org` https links survive.

## Optional pieces

- **Native engine** (`native/`): opt-in, installed by a script you run, used only for analysis.
- **Learn / puzzles**: fully offline (50,000 bundled Lichess CC0 puzzles).

If you find behaviour not described here, that is a bug — please report it.
