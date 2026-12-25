# Research data policy

Adapted from upstream's `research/DATA_POLICY.md`. Upstream's policy governs the acquisition of
fresh external corpora (approved sources, per-dataset manifests, origin formats, reconstruction
proofs). This fork's corpora are frozen and published, so the policy here is a **pin list plus the
rules around it**, enforced by `data-policy.mjs` and gated by `preflight.mjs`.

## The approved evidence (pinned by sha256)

Pinned directly (no published manifest covers them):

| File | What it is |
| --- | --- |
| `tools/calibration/sf19-cohort.json` | The frozen cohort contract: 750 games, 1,498 sides, 52,239 plies, and its hash |
| `tools/calibration-experiments/dataset-lock.json` | The Lichess validation-sample lock |
| `tools/calibration/public/manifest.json` | The published release manifest — trusted to pin every file it lists |

Pinned through the manifest (verified against the manifest's own `sha256`/`bytes`):
`sf18-evidence.json.gz`, `dataset.json.gz`, `sf18-rating-evidence.json.gz`,
`sf19-rating-evidence.json.gz`, `expected-scores.json`, `validation.json`, `sources.json`.

## The rules

1. **A study reads the evidence; it never rewrites it in place.** Re-fitting under a new protocol
   produces NEW files and a new manifest entry; the pins above move only with a recorded study.
2. **Purposes are declared.** `inspect`, `collect`, `analyze`, `fit`, `validate`, `reproduce`.
   `reproduce` must not write anything; `fit` writes new model files only.
3. **Path containment.** Every artifact path is validated (no absolute paths, no `..`, no drive
   letters, no escapes from the repository) before a byte is read.
4. **Source equivalence.** When fitting code is archived, `replay-hashes.mjs` / `source-replay.mjs`
   bind its exact bytes and newline representation, so a later archive can prove sources were not
   edited between checkout and archive.
5. **Nothing is fetched by the lab.** Evidence regeneration uses the bundled dataset and the pinned
   engine only; network access is a property of the site APIs the *product* uses, not of research.

## Adding a corpus

A new external corpus is a policy change, not a download: add the source (publisher, license,
terms, verification date, permission evidence, exact approved exports) and a dataset manifest to
`data-policy.mjs`'s pins **before** any run reads it, and record the study in `INDEX.md`.
