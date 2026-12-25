# The scoring protocol this fork ships

Adapted from upstream's `research/PROTOCOL.md` for this fork's fixed method. The protocol is the
contract between the extension's scores and the published models; changing it is a study, not an
edit.

## The scored search

- **Engine:** Stockfish 19 (Lite WASM for evidence; Full/native for the same protocol in reviews),
  pinned by `engine/checksums.json`.
- **Depth:** exact depth **22**, no node cap. A depth search has no duration cap; the native host's
  watchdog asks the helper whether it is alive rather than timing it out.
- **MultiPV:** **1**. Widening it moves line 1's score (measured: 1205→1227 cp, 218→203 cp, ~2× the
  nodes/time), so `settings.engineLines` must never reach the scored search.
- **Threads:** **1** for every scoring search, regardless of the configured worker count.
- **Scope:** exact-only, restricted-move searches; runner-up evidence comes only from the separate
  annotation pass (`annotateKeyMoves`), never from the scored search.

## The evidence and the models

- The frozen cohort is `tools/calibration/sf19-cohort.json` (750 training games, 1,498 player
  sides, 52,239 plies; the two dropped sides are recorded there).
- Evidence is regenerated with `tools/calibration/sf19-run.mjs` (bounded, resumable, durable
  per-search cache) and written/verified by `tools/calibration/sf19-evidence.mjs`.
- The public models in `data/calibration.json` are **fitted**, never hand-edited. `reproduce-public.mjs`
  refits the coefficients offline and checks the archived scores and hashes; CI fails on drift.

## What may change the protocol

Only a recorded study: a new entry in `INDEX.md`, evidence regenerated under the new protocol, a
refit, and a passing `reproduce-public.mjs`. **Never** ship a protocol change whose fitted models
came from another budget — the models, the protocol and the evidence file must land together.

## What is deliberately NOT a protocol knob

- Accuracy/rating *definitions* live in `MEASUREMENT.md` and the manifest's `definitions`; changing
  them changes what the numbers mean, which is a bigger study than a budget change.
- Annotation categories (Great/Brilliant) are annotations: they never move accuracy or rating.
