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

Optional eval-only overrides (the app ignores them unless `NEXUUS_EVAL=1` is
also set; the shipped defaults stay temperature 0, 15 s idle and 120 s overall):

- `NEXUUS_EVAL=1` - the explicit flag that enables the two deadline overrides
  below. Without it a shell that exports them cannot change app or test
  behaviour.
- `NEXUUS_EVAL_TEMPERATURE` - sampling temperature, validated to 0-2 and
  otherwise 0. Some reasoning endpoints reject 0 (for example `api.subq.ai`
  with `subq-savant-1.4` requires 1), so an eval against them sets
  `NEXUUS_EVAL_TEMPERATURE=1`.
- `NEXUUS_EVAL_IDLE_MS` - the ask idle timeout; raise it for a model that
  reasons for longer than 15 s before the first token.
- `NEXUUS_EVAL_OVERALL_MS` - the ask overall timeout.

PowerShell:

```powershell
$env:NEXUUS_EVAL_BASE_URL = 'https://api.example.com/v1'
$env:NEXUUS_EVAL_API_KEY = '...'
$env:NEXUUS_EVAL_MODEL = 'gpt-4o-mini'
$env:NEXUUS_EVAL_TEMPERATURE = '1'
$env:NEXUUS_EVAL = '1'
$env:NEXUUS_EVAL_IDLE_MS = '180000'
pnpm eval
```

Without a base URL and key the eval test skips; the command is documented here
and nothing is spent. The JSON report goes to
`test-results/eval/learning-report.json` (override with `NEXUUS_EVAL_OUT`).
The report records the non-secret run configuration (endpoint, model,
temperature) alongside each assertion, so a claim is auditable.

## Known endpoint limitation: OpenCode inference

The fallback endpoint `https://opencode.ai/inference/go/openai/v1` requires an
`x-opencode-session` request header. The app's model client sends only
`Content-Type` and `Authorization`, and this work deliberately does not add a
header the primary endpoint must never receive, so an eval against OpenCode
fails with an HTTP error rather than a model answer. Use a plain
OpenAI-compatible endpoint instead, or send the request through a proxy that
adds the header outside this repository.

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
- `skill-reused-on-later-launch` is the #48 mechanics case: after a skill is
  seeded directly, a restart must still reflect on it, read it and state why it
  exists. It makes no model call and proves neither repetition nor learning.
- `skill-learned-and-reused-after-restart` is the #48 model-behaviour case:
  after repeated receipt-total tasks the model may keep a skill; the preference
  is then forgotten through the gate and the app restarts, so only the skill can
  carry the rule into the next answer. The later run must call `use-skill`.
  Repeated asks in one document carry the previous question and completed tool
  outcomes in memory only; a restart clears that history and signals only that
  stored skills exist. It needs an owner-configured endpoint; run it with
  `NEXUUS_EVAL_BASE_URL`, `NEXUUS_EVAL_API_KEY` and `NEXUUS_EVAL_MODEL` set, then
  `pnpm eval`. Both controls must break named learning assertions.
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
