# Todos / dispatch list

Last updated 2026-12-08 ~23:1x, after the owner's North Star amendment (D82).

## Closed waves

- **Wave 1** (#35 workbook delta, #59 updater): merged, issues closed.
- **Wave 2** (#36 opening brief, #60 update panel): merged, issues closed.
- **#106 face + icon**: closed complete-by-exception (D34, criterion table on the issue).
- **Wave 3 / parallel wave** (#112 CSV hardening, #117 Linux e2e, #118 icon guards, slice C rail face): merged. #115 stopped and discarded (D60, recorded in `face-port-exceptions.md`).
- **#104** per-source workbook snapshots: merged (`1c173d0`, PR #128), issue closed. **#127** (retention pruning) closed as not planned - nobody needs it before v0.1.
- **#37** degraded desk states: merged (`2446ced`, PR #130), issue closed.
- **#38** packaged opening-brief e2e: merged (`1903fea`, PR #131), issue closed.
- **#39** ask box + streaming answer + outbound ledger: merged (`ca1ec72`, PR #132), issue closed. **#133** (the four #39 minors) closed as not planned and folded into #40, which now carries the deadline unification and the client-seam tidy in its own budget.
- **Docs wave 4** (D71-D77): merged (`dd3a6e2`, PR #134).

## In flight

- **#40** source names in answers - branch `ticket/40-source-names`, RED tests committed (`1eab204`). Scope changed since the RED tests were written: D78 adds one bounded context reader, without which #40 could only ship `sources: []`. No open PR.
- #41 and #42 have worktrees prepared at base; neither has started.
- **North Star §7 states Hermes-style learning** (`docs/alpha-transition-plan.md` §7, D82): statements 2-5 now state what the agent has - its own brief, tools it chooses when and why to use, memory through the gate, and memory/beliefs/skills that change continuously from Kanit's interactions and its own runs while the weights stay fixed - plus the hard limits, with no prescribed loop, schedule or phase sequence; the test standard is behaviour on the real model, with deterministic tests only for the limits. **PR #138 awaits owner merge**; **#126 stays folded into #55** and the deterministic brief is reversed. **#43 does not start before #138 lands.** #40/#41/#42 are unaffected - conversation plumbing, not learning.

## Queue (order matters)

#40 -> #41 -> #42 -> #43..#46 (#8) -> #47..#49 (#9) -> #50/#51 (#10) -> #55..#58 (#11); **#126** (model-written narrative) is closed as not planned and folded into #55 as a note.

- **The learning chain is owner-gated.** #43-#49 and #55 have been rewritten in place for D82; nothing in that chain starts before the owner approves the §7 amendment and the rewritten tickets, and #43 does not start before #138 lands. #40 -> #41 -> #42 still run first and in series, unaffected.
- **#40 then #41, in series.** They are sequential writers on `ask-service.ts` and `ask-view.tsx`, and both add variants to the same discriminated union in `shared/ipc-contract` - exactly where two independently green PRs drift when combined.
- **#40** ships `src/main/ask/ask-context.ts` -> `gatherAskContext({ database, dataSourcePath })` per D78: at most 50 changed workbook rows and 20 unread inbox items newest-first, main-only identities, display names only, `Source name unavailable` fallback, first-consumption order, per-request snapshot. No migration, no dependency, no new goldens. It also absorbs #133: one deadline owner in `ask-service.ts` (keeping `model-stream.ts`'s abort-race handling), and the `createRawModelClient` seams tidied - it has two call sites, so it is not a D64 single-caller seam.
- **#41** uses an injected `confirm` seam, not a native modal (D79), publishes `action:proposed` only after the terminal `end`, carries `{ proposalId }` only, appends `ACTION_UNAVAILABLE` (D75), keeps proposals session-only in memory, and refetches the Inbox and brief after a successful approve.
- **#42** asserts the shipped DOM (`Ask a question` / `Ask` / `data-answer-state` / `data-error-code`, no `data-message-role`, no `data-answer-text`) and the `model_calls` ledger, never a `webRequest` "no network" claim (D76, D80). It must not assert source names or a card until #40 and #41 merge.
- **Migrations are strictly sequential.** 0005 (`model_calls`, D66/D72) is merged. **0006 is reassigned to memory storage pending owner approval**; D69's conversation persistence moves later, and nothing else in the queue needs a migration.

## Follow-ups still open (all `needs-triage`, none blocking)

| Issue | What |
| --- | --- |
| #109 | renderer shell to semantic tokens (paused by D63) |
| #113 | desk health signal for blocked-at-rest (paused by D63, D43) |
| #120 | worker-side CSV parse (deferred, D61) |
| #121 | real Linux icon contract (AppImage/deb desktop entry) |
| #122 | coverage ratchet, non-blocking (D59) |

Closed this round: #104, #115, #126, #127, #133.

## Lessons that changed how work is dispatched

1. **Locked tests do not prove conformance.** Five tickets have now found behaviour that survived the whole locked suite: an unstable wait-claim id (#119), a guard deletion (#36), a missing deadline layer (#39), a false-green timeout row (#39), and sources that could only ever be `[]` (#40). Every implementation round ends with negative controls, and the reviewer's tests are the ones that bite.
2. **Only the checker may amend the checker's tests.** Four times a decision changed underneath a guard (#39 enum order, endpoint redaction, byte columns, error-code tail). Each time a *fresh* verifier amended the guard in the open, with a reason and a control proving it still catches what it was written for. The implementer never edits the constraint on its own code.
3. **A network observer cannot prove absence of egress.** CSP blocks renderer `fetch` before a `webRequest` hook fires, and main-process `fetch` is invisible to it. Both egress mutations passed in #38's suite. Egress evidence is the ledger (D66, D72), not an observer (D76).
4. **Service-owned timeouts, not adapter-owned.** #39's timeout tests all passed while the service had no timeouts, because they ran through the one adapter that had them.
5. **Assert the product, not the spec.** Spec-42 named a DOM and a table that were never built; the test follows the shipped names and the ledger (D80).
6. **A spawn with no session file is a cwd problem first** (D81), not an endpoint problem.
7. **Never rebase a branch an agent is working in** (D40), **never remove a worktree another agent may be running in** (D81), and **never leave scratch files in a worktree source tree** - they break Biome in `pnpm check`.

## Open questions for the owner

The OS icon colour variant is closed (D28: dark-scheme variant, matching the face). Nothing below blocks the queue.

1. #42's test-build seam (a separately compiled, non-distributed test package) still needs sign-off before its builder starts; D80 records that a loopback OpenAI-compatible SSE stub needs no product seam at all, so the cheaper option exists.
2. Windows runtime evidence is still only the `smoke` job; Linux has packaged e2e but no updater/install path, and the Linux icon contract is #121.
3. A later ticket for per-claim citations and disambiguation of equal source names is deliberately not opened yet (`spec-40`, owner questions).
