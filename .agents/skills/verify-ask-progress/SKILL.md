---
name: verify-ask-progress
description: Check that Ask finishes healthy work without mistaking silence for disconnected IPC. Use after changes to Ask timing, stream events, or cancellation.
---

# Verify Ask transport progress

A quiet but healthy request must not be cancelled as a broken connection. A genuinely silent bridge must still time out. Progress is not an answer and cannot make the main process's deadlines longer.

On Node 24, install locked dependencies with `corepack pnpm install --frozen-lockfile --ignore-scripts`. Run:

```sh
corepack pnpm exec vitest run --config vitest.ask-progress.config.mts
```

The model uses the real Ask service, SQLite store reader, and React view, with a fake clock and a scripted model. It explores six read durations on either side of the renderer watchdog and the local read limit, crossed with immediate and nearly idle-limited next model rounds. It also checks bounded provider activity with no visible text, the unchanged overall deadline, genuinely lost transport, and active request retirement or reordered events. These are 23 bounded cases, not a proof about operating-system scheduling or shipped Electron IPC.

## Reproduce the past failure

Copy only `ask-progress.model.test.mts` and `vitest.ask-progress.config.mts` into a separate checkout of `a6a218d6c9c72d688d99bd18cf5e9f70ce6782aa` (merged #262), or `61fc206525a9ccbb4c67a1fc583de0907545eaf4` (before the fix). Run:

```sh
corepack pnpm exec vitest run --config vitest.ask-progress.config.mts -t 'historical source replay'
```

For example, the model returns a hidden tool call at 12 seconds. A legitimate local read completes at 39 seconds. Main alone answers correctly; before the fix, the view cancels at 30 seconds and incorrectly says the main process did not respond. Both old revisions fail 13 replay cases, with three controls passing. A setup or import failure is not a reproduction.

A scratch variant with only dispatch and settle signals must fail at the exact 30-second read limit, when the transport watchdog and the read limit can expire together. Omitting actual provider-activity progress must fail the no-visible-text case. Restore the guards and rerun all 23 cases.

## Keep the model aligned

The verified production service blob is `5a16715fc817f9b53acd3ee1ca6ab800fbcbf9a0`, model `b92e05e06468c83f3cfb5b1cf1fb31a3373bb875`, and config `0614900251c90ec3f1358134f85330e91811d711`.

- `src/main/ask/ask-service.ts` owns provider idle, local read and overall deadlines and emits progress only from live work.
- `src/shared/ask.ts` defines payload-free progress in the existing sequenced event stream.
- `src/renderer/src/ask-view.tsx` still enforces transport silence and only completes on a terminal event.

If these boundaries change, replay the older revisions and the fixed case before recording a new sync commit or blobs. Do not weaken the exact read-limit, genuine disconnected-bridge, or overall-deadline controls.
