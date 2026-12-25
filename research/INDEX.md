# Study tracker

Every study this fork has run or shipped, newest first. A study that changes the scored protocol or
the published models must appear here with its evidence before it ships.

| ID | Study | Status | Evidence / outcome |
| --- | --- | --- | --- |
| S003 | Special-annotation mechanics (Brilliant/Great tolerance, won-position limits) | published | `tools/calibration/BRILLIANT_MOVES.md`; real depth-22 SF19 numbers in `tests/brilliant.test.mjs` |
| S002 | Public model fit (accuracy curves, rating regressions, contextual model) | published | `tools/calibration/public/manifest.json` (recipe, definitions, limitations); `reproduce-public.mjs` gate |
| S001 | SF19 depth-22 MultiPV-1 scored-search protocol (replacing the old fixed 20,000-node searches) | published | `tools/calibration/sf19-cohort.json` (frozen), `sf19-run.mjs` evidence cache, `sf19-evidence.mjs` verification |
| S000 | Fork baseline: the fork's own review pipeline, identity layers, library store and guards | ongoing | `AGENTS.md`, `FIXED-BUGS.md`, `docs/UPSTREAM_PORT_STATUS.md` |

## How to add a study

1. Give it the next `S0NN` id and a one-line question it answers.
2. Record the protocol/budget it uses (depth, MultiPV, threads, engine build, cohort).
3. Run it: `node research/study.mjs all --minutes N` (preflight → prepare → evidence → verify → replay).
4. Record the outcome here and, if it changes what ships, the pins in `DATA_POLICY.md` **together
   with** the models and the protocol — never one without the others.
