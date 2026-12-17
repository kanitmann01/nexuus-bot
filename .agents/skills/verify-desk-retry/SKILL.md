---
name: verify-desk-retry
description: Check that inbox and loop notifications never displace Desk Retry. Use after edits to DeskView request handling, inbox notifications, or this model.
---

# Verify Desk Retry

A source change must not swallow a Retry result or trigger another summary. Otherwise the Desk can stay on “Loading opening brief…” after the retry finished.

In a fresh checkout with Node 24, run `corepack pnpm install --frozen-lockfile --ignore-scripts`. Then run:

```sh
corepack pnpm exec vitest run --config vitest.desk-retry.config.mts
```

## Read the result

`src/renderer/src/desk-retry.model.test.tsx` drives the real React view against a synthetic IPC bridge. Read the failing test name from left to right, starting with a Retry click after a failed initial read. An inbox or loop event before `start` belongs to the new read. Later notifications require one quiet read of the newest revision after the Retry settles. The quiet read must not acknowledge a Retry or ask for a summary.

The model checks every path with zero, one or two notifications before the read, during the read and during a successful summary. There are 17 failed-read paths and 31 successful-read paths. Failure refers to the simulated read, not the check. The model does not cover repeated clicks, unmounts, summary failure, real IPC, or the database.

## Reproduce the historical failure

In a separate checkout of `f1d2df3deb081da2aa28898ad4cd1cae0e41c920`, copy only the model test and its config from the current checkout. Run the same commands. For `start → inbox → succeed → finish`, the old view announces loading instead of “I looked again”. A missing dependency or a setup error is not a reproduction.

## Keep the model aligned

Last checked against `e234d361ed1cb12b4dc56a0e359e662b8432444c`:

- `src/renderer/src/desk-view.tsx`: `DeskView`, `retry`, `refreshQuietly`, the brief and narrative effect, and the loop subscription.
- `src/renderer/src/inbox-refresh.ts`: `notifyInboxChanged` and `subscribeInboxChanged`.

If the bridge or scheduling boundaries change, compare each failing event to the real view before editing the model. Preserve the historical counterexample. For a deliberate contract change, update the transitions and observations together. Advance the sync commit only after replaying both the broken and current revisions.
