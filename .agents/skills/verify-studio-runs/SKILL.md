---
name: verify-studio-runs
description: Verify Studio run ownership after edits to Run in desk, Refresh plugins, the renderer bridge, or the run model.
---

# Verify Studio run ownership

Only the row that started a run may show its reply or unlock its button. Otherwise a second click can start a duplicate run, or a retired result can replace the latest one.

On Node 24, install the locked dependencies with `corepack pnpm install --frozen-lockfile --ignore-scripts`. Run:

```sh
corepack pnpm exec vitest run --config vitest.studio-runs.config.mts
```

## Read a failing path

Open `src/renderer/src/studio-run.model.test.tsx`. The model drives the real React view with synthetic bridge replies. A step is a user click or a bridge promise settling; inspect the next visible row, button and alert. Each chosen reply has three outcomes: success, typed error, or rejection.

- 12 paths: start both rows in either order. Whichever finishes first releases only its own button. The other succeeds last.
- 15 paths: finish the old run before, during or after refresh, or during or after the next successful run on the same ID. Refresh immediately retires the old result and blocks running until the list arrives.
- 6 paths: refresh twice. Settle the older list before or after the newer successful list. Only the newer list may supply rows or accept results.

This is a bounded check of renderer state, not a guarantee about scheduling beyond these paths. It never runs a plugin. It does not prove backend cancellation, deduplication across refreshes, writes, or behavior after unmount.

## Reproduce a past mistake

In a separate checkout, copy only the model and its Vitest config onto the old revision, install as above and run the same command.

- `39e10495b254eb462653f167f316079746960a84`: finish a run, refresh, and the obsolete output survives.
- `42637de9c26a064058ca1573b29eb898474dd003`: start alpha then beta; alpha unlocks while still pending. If alpha instead finishes after refresh, its retired reply appears again.

A missing fixture or setup failure is not evidence. Confirm the named button or output changed incorrectly. An ID-only owner lookup must also fail when fresh rows reuse IDs.

## Keep the model aligned

Checked at `7000de1aea4e8bc61a47c57085cf354b0f975dc9`:

- `src/renderer/src/studio-view.tsx`: `StudioView`, `loadPlugins`, `refreshPlugins`, and the row controls.
- `src/renderer/src/studio-run.tsx`: `useStudioRows`, `reload`, `runAction`, `run`, `replaceOwner`, and `StudioRunResult`.

Compare the failing step with the current renderer before changing the model. For an intended behavior change, update both the schedules and the visible results. Keep the historical counterexamples. Advance the sync commit only after checking the covered functions and rerunning both old and current code.
