# How this fork measures quality

Adapted from upstream's `research/MEASUREMENT.md`. The definitions below are the ones the shipped
models implement (`tools/calibration/public/manifest.json` → `definitions`, and
`tools/calibration/PUBLIC_METHOD.md`); this document is the human-readable statement of them.

## Move quality

For each nonforced decision, quality is `100 * exp(-beta * max(0, E(best) - E(played)))`, where `E`
is a symmetric logistic human-outcome curve fitted to training data and `beta` is fitted to
all-legal-move choice likelihood with equal game weights. Forced moves are excluded (there is no
choice to measure).

## Accuracy

The arithmetic mean of move quality over the nonforced decisions of a game. A game with no scored
decision contributes nothing; it is never counted as zero.

## Rating (context)

The recorded rating plus conventional 400/ln(10) units times the log odds of full-game quality
percentile among public, Gaussian rating-weighted peers. Cross-platform transfer is unvalidated and
is declared as a limitation, not hidden.

## Rating (engine-specific)

An engine-specific standardized Huber regression on board/search features; recorded public blitz
ratings are the targets and are excluded from the predictors.

## Stability and reproducibility

- Search results are reproducible **archived engine observations**; reruns on different environments
  can vary, and that is declared.
- `reproduce-public.mjs` refits the coefficients from the frozen inputs and checks the archived
  scores and hashes — the offline gate that makes "the numbers are right" a checkable claim.
- Game-separated CRPS against an unconditional baseline is the declared measure for the contextual
  model (`tools/calibration/sf19-context.mjs`).

## Limits, stated plainly

- Development validation has been used in research; there is no fresh final-test confirmation.
- Context units are a declared performance convention.
- The cohort is frozen: a study that changes it is a new study, with new pins in `DATA_POLICY.md`.
