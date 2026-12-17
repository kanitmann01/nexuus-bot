---
name: verify-desk-retry
description: Check that inbox and loop notifications never displace Desk Retry and that a failed quiet refresh cannot erase the Desk or stop recovery.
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

## Read quiet recovery results

The same model drives the real Desk through a last readable brief, a repaired source probe, a quiet brief response, and the next timer tick. A probe is not a committed brief. Up to two consecutive quiet faults, each either an INTERNAL envelope or a rejected bridge call, must leave the prior brief and blocked health visible so the next tick can recover on an accepted response.

The seven fault schedules stop after the first successful read. Separate cases check that a held read does not stack or announce a new state, that accepted missing, invalid, paused and named Inbox results win over the probe, and that source changes, foreground Retry and owner disposal retire a held result. This is a bounded React/synthetic-bridge check, not native IPC, a workbook, real time, or a proof for unlimited schedules.

## Reproduce the historical failures

In a separate checkout of `f1d2df3deb081da2aa28898ad4cd1cae0e41c920`, copy only the model test and its config from the current checkout. Run the same commands. For `start → inbox → succeed → finish`, the old view announces loading instead of “I looked again”. A missing dependency or a setup error is not a reproduction.

For #254, copy the latest model and config into separate checkouts of historical `3ceb16c595926c218d3b38bf26670e78dc229801` and pre-fix `fb75c129a2de3dd4e55669a72701b225b2416073`. In each, add `-t 'quiet recovery model.*recovers after faults'` to the run command. On both old revisions, the six fault schedules lose the visible brief at the first quiet error while the no-fault control passes. The unfiltered current model still runs the original Retry scenarios.

## Keep the model aligned

Last checked against `e234d361ed1cb12b4dc56a0e359e662b8432444c`:

- `src/renderer/src/desk-view.tsx`: `DeskView`, `retry`, `refreshQuietly`, the brief and narrative effect, and the loop subscription.
- `src/renderer/src/inbox-refresh.ts`: `notifyInboxChanged` and `subscribeInboxChanged`.

For the #254 extension, follow the checked-in `quiet recovery model` cases and the accepted brief, retry ownership and source-change guards in `DeskView`. The #254 base and historical replay are listed above; the publication head identifies the exact verified extension.

If the bridge or scheduling boundaries change, compare each failing event to the real view before editing the model. Preserve the historical counterexample. For a deliberate contract change, update the transitions and observations together. Advance the sync commit only after replaying both the broken and current revisions.
