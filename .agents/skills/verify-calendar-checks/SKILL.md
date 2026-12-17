---
name: verify-calendar-checks
description: Recheck that Calendar preparation marks stay with the task and occurrence that the person saw. Use after changing the plan snapshot, check identity, or binding.
---

# Verify Calendar prep checks

A checkmark belongs to one unambiguous task in one Calendar occurrence. Reordering should keep that mark on the task; an old click must not update a revised plan. Otherwise a fresh task can look complete and disappear from the Brief.

On Node 24, install the locked dependencies with `corepack pnpm install --frozen-lockfile --ignore-scripts`. Run:

```sh
corepack pnpm exec vitest run --config src/main/calendar/vitest.calendar-checks.config.mts
```

The test runs the real Calendar reader, commitment service and SQLite on temporary local files. Its 36 paths use one prep or follow-up from the initial rendered plan and apply the click before or after one update, across nine plan/source scenarios. Restart retains the binding; both same-path reconnect and switching files start a new binding. Read a failure title as item / click order / change. Compare whether the click succeeded, which displayed item is checked, and which items the Brief lists. No model provider is needed.

The scope does not include arbitrary-length schedules, Electron IPC or screen paint, or an independent replacement of the file after the main process has read it. Separate focused tests cover reopen, upgrade from positional rows, a pending result during relink, retirement on lock or document replacement, the recommendation card and the renderer's cache-only recovery.

## Reproduce the past failure

In a separate checkout of `ff5ca715807b3f081574283f59fc446a4f385145` (the first merged checklist) or `6745adedaf6b35fa669ab841674e2d68e827076d` (before this fix), copy only the model and config from the current checkout, install and run the same command. The fixture falls back to the actual positional API only when the read model has no target field. Both these revisions fail 32 paths and retain the four unchanged-plan controls. For example, show A, replace A's slot with B, then click the old A checkbox: the old implementation accepts the click and shows B checked. A setup or import failure is not a reproduction.

On a scratch variant, remove the plan-revision comparison; the reordered plan must accept a stale click and fail the check. Separately omit the start or binding revision from the occurrence, or permit duplicate item IDs, and verify each breaks its named paths. Restore the guards and rerun all 36 paths.

## Keep the model aligned

First replayed the historical revisions above and the fixed implementation in this pull request. The verified blobs are `958b7020d5ede5489ee3ca3d9c984c7b7add5679` (projection) and `71e3a046095c46a30de120984addd1a8ef5ed769` (model); config `0347432d488065ce54bcd6d7c631d09ca481c4f9`.

- `src/main/calendar/calendar-plan-checks.ts`: `projectCalendarPlan` and `setPlanItemCheck`.
- `src/main/calendar/commitment.ts`: `readCommitmentEvents`, `read`, `briefSection` and `toggleCheck`.
- `src/main/database/migrations/0018_calendar_stable_checks.sql`: additive checked-task storage; positional records remain archival.

If these boundaries change, compare each transition with the real service before updating the model. Replay the broken and fixed revisions, then record the newly verified commit or blobs. Preserve the same-slot replacement counterexample.
