# Research — this fork's measurement lab

Upstream keeps a large `research/` tree (datasets, experiments, findings) because it acquires fresh
game corpora and compares scoring protocols there. This fork's evidence is already frozen and
published, so what lives here is the **lab around that frozen evidence**: the governance, the
preflight gate, the study tracker and the one-command study runner. Nothing in `research/` ships in
the browser packages (the package allowlist is `backgrounds, data, engine, flags, fonts, icons,
lib, pieces-img, sounds`), and nothing here fetches or fits anything by itself.

The fitting and reproduction themselves live in `tools/calibration/` (see its README and
PUBLIC_METHOD.md). This directory is how you *run* them safely and *record* what you learned.

## Running a study

```sh
node research/preflight.mjs --purpose fit     # gates: frozen evidence, manifest, engines, models
node research/study.mjs all --minutes 40      # preflight → prepare → evidence → verify → replay
node --test research/*.test.mjs               # the lab's own tests
```

`study.mjs` wraps the documented pipeline in `tools/calibration/README.md`:
`sf19-run.mjs prepare` → `sf19-run.mjs run --minutes N` (bounded, resumable, depth-22 SF19 Lite) →
`sf19-evidence.mjs verify` (against the frozen cohort) → `reproduce-public.mjs` (the offline gate).

## What is here

| File | Purpose |
| --- | --- |
| `PROTOCOL.md` | The scoring protocol this fork ships, and what may change it |
| `MEASUREMENT.md` | How quality / accuracy / rating are defined and measured |
| `DATA_POLICY.md` | What evidence may be used, and the pins that enforce it |
| `INDEX.md` | The study tracker — every study, its status and its evidence |
| `data-policy.mjs` | Verifies the pinned evidence; refuses a run against drifted bytes |
| `preflight.mjs` | The fast gate a study must pass before any engine run |
| `study.mjs` | The one-command study runner (preflight → evidence → verify → replay) |
| `source-replay.mjs`, `replay-hashes.mjs` | Upstream's source/newline equivalence binding, verbatim — pin the fitting code so an archive can prove it did not edit sources |
| `*.test.mjs` | The lab's tests (run with `node --test research/*.test.mjs`) |

## What upstream has that this fork deliberately does not

- **Dataset acquisition and registries** (D001-style manifests, origin formats, reconstruction
  proofs). This fork's corpora are frozen and published; new corpora would need a new policy entry
  in `DATA_POLICY.md` first.
- **`clean-replay.mjs` and the experiment orchestration** (E008/E009/E010). This fork's equivalent
  is `study.mjs` + `reproduce-public.mjs`: replay the published method, don't re-run studies.
- **The findings archive.** Upstream's `findings/` records its own protocol comparisons; this
  fork's conclusions live in `INDEX.md` and `tools/calibration/PUBLIC_METHOD.md`.

If a protocol change is ever proposed, the order is: write the study in `INDEX.md`, regenerate
evidence under the new protocol (`study.mjs all --minutes N`), refit, then let
`reproduce-public.mjs` gate the result. A protocol change whose fitted models came from another
budget must never ship — that rule is enforced by CI, not by memory.
