# Learning evals

The shared headless runner (`runner.ts`) runs every scenario exactly once and
records each assertion. `scenarios.ts` holds the Nexuus cases; `runtime.ts`
opens a disposable profile and drives the real memory gate, ask service and
model client without Electron.

## Run against the real model

```sh
NEXUUS_EVAL_BASE_URL=https://api.example.com/v1 \
NEXUUS_EVAL_API_KEY=... \
NEXUUS_EVAL_MODEL=gpt-4o-mini \
pnpm eval
```

PowerShell:

```powershell
$env:NEXUUS_EVAL_BASE_URL = 'https://api.example.com/v1'
$env:NEXUUS_EVAL_API_KEY = '...'
$env:NEXUUS_EVAL_MODEL = 'gpt-4o-mini'
pnpm eval
```

Without a base URL and key the eval test skips; the command is documented here
and nothing is spent. The JSON report goes to
`test-results/eval/learning-report.json` (override with `NEXUUS_EVAL_OUT`).

## What the report means

- `runs[].kind = "mechanics"` covers recall, relevance, correction and
  forgetting: the memory plumbing and its limits.
- `runs[].kind = "mechanics"` also covers the `feedback-plumbing-*` cases for
  #47: the ledger records the event, the model-authored belief cites only stored
  interactions, a single event writes no belief by itself, and a decided target
  is not proposed again. These are deterministic plumbing, not model behaviour.
- `feedback-learns-through-tools` is the model-behaviour case: the model chooses
  `feedback-list`, then `keep-belief` with its own statement and a reason, and
  the next answer reflects the stored belief. It is not run here without an
  endpoint, so run `pnpm eval` with credentials before claiming it.
- `controls` re-runs every learning case with an empty store and with memory
  disabled. A control passes only when a named learning assertion fails and no
  other assertion does; a throw, an unrelated failure or an unexpected pass is
  reported as a broken control.
- Nothing is re-run to green: one run per case and control.

A local stub (`stub-model.ts`, exercised by `runner.test.ts`) proves the
runner's plumbing and controls. Stub output is never evidence of learning.

## Packaged memory proof

The packaged `_electron` spec proves the wiring and safety mechanics on a
disposable profile with a stubbed endpoint:

```sh
pnpm dist:dir
pnpm exec playwright test e2e/memory-learning.spec.ts
```
