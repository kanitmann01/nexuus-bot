# North Star path: proof standard, dogfood ritual and known issues

## 1. What this document is

This is the working proof standard for the eight North Star statements, the
ritual the owner follows to test a build against them, and the pointer to where
known issues live.

The target is §7 of [alpha-transition-plan.md](alpha-transition-plan.md#7-the-north-star-path-alpha-proof-standard).
This document does not restate it. It records **what is proven today**, not the
target. Where a statement is not proven, the table says so and says what is
missing.

## 2. The proof standard

A statement counts as proven only when all of the following hold:

- **Each platform.** Windows, macOS and Linux each have a run. A platform with no
  run is not proven on that platform.
- **Fresh profile.** The run uses a new data folder, so no state from an earlier
  run carries over.
- **Evidence per assertion.** Each assertion has a screenshot and a JSON assertion
  log entry. A screenshot alone is not evidence.
- **Deterministic tests for the stated limits only.** Limits such as "a memory
  write only happens through the gate with a stated reason" or "every model call is
  in the ledger before it is made" are tested deterministically.
- **Learning is judged by behaviour.** Statements 2 to 5 are judged by
  real-model scenario evals: the agent learned something nobody told it, can say
  why, and its skills improved over time. Deterministic tests do not prove learning.
- **No re-running to green.** A failed run is recorded as failed. It is not run
  again until it passes, and the first result stays on record.

What does **not** count as proof:

- Unit or component tests alone never prove a statement. They show that code
  behaves as written, not that the product does what the statement says.
- A network observer never proves absence of egress. The renderer's content
  security policy blocks some requests before an observer sees them, and
  main-process requests are not visible to it. Egress evidence comes from the
  model-call ledger.
- A merged pull request is not a proof run. Only a dogfood run with attached
  evidence changes a status.

## 3. The eight statements

Status key: **proven** (every platform and assertion has evidence on a fresh
profile), **partial** (some evidence, some gap), **in progress** (work is landing,
no run yet), **not proven** (no behavioural evidence yet).

| # | Statement (plan wording, abridged) | Status | Evidence today | Still missing |
| --- | --- | --- | --- | --- |
| 1 | **Arrival.** Install on a clean machine, launch, no Python anywhere; the desk asks only for the AI key and what data to read. | Partial | UI and gate tests; packaged evidence recorded in [spec-38-interfaces.md](engagement/spec-38-interfaces.md); `.github/workflows/package.yml`. | Clean-machine install on all three platforms not established. Windows runtime evidence is only the CI smoke job. |
| 2 | **It already knows.** On open, the agent says what changed and what matters, and writes that brief itself. | Not proven | Deterministic brief is tested (`composeBrief`, spec-38). It is being replaced by a model-written brief under the learning standard (D85). | No recorded real-model run of agent-authored behaviour. |
| 3 | **One conversation.** The agent has tools, streams answers with sources, and proposes actions for approval. | In progress | Ask box, streaming answer and outbound ledger are merged (D66, D72). Packaged end-to-end work on the ledger is landing now. | Packaged proof of the full conversation, tool use and approval cards on all platforms. |
| 4 | **It remembers.** Memory is a tool used with a stated reason through the memory gate; correct and forget still work. | Not proven | Gate and IPC tests (memory storage, D86). | Behavioural proof on the real model, including correct and forget in a packaged run. |
| 5 | **It improves.** Weights never change; memory, beliefs and skills change from Kanit's interactions and the agent's own runs, and it can explain why. | Not proven | Eval scaffolding: `pnpm eval` runner and wiring, with safety proof only (D88). | No recorded real-model run. D88: the criterion stays unmet until `pnpm eval` runs against an owner-configured endpoint. |
| 6 | **Interconnected.** Workbook, calendar and mail inform each other in one view of the work. | Not proven | Stores and tests exist, including workbook delta, per-source snapshots and the calendar store (D87). | No cited proof that all three inform one view. Calendar file selection gap (section 5). |
| 7 | **Nothing leaves.** Data stays local; only the configured model endpoint is called; what was sent is visible. | Partial | Model-call ledger, unconfigured-endpoint block and no-bypass guards are merged and tested (D66, D72, D76, D80). | Full statement not proven end to end: what is sent and every egress path. A network observer cannot prove this (section 2). |
| 8 | **Self-healing.** A fix or update shows its diff and a rollback. | Not proven | Updater and rollback tests (D59, D82). | Real-install behaviour on unsigned builds unverified. Install is disabled on macOS until signing lands (D22). |

## 4. The dogfood ritual

Run this on a fresh profile, in one sitting.

1. Install the artifact for your platform. Use a new, empty data folder. Note the
   version (from the package name or build output), the platform and the OS
   build.
2. Create a run folder, for example `dogfood/<version>-<platform>-<date>/`, outside
   the repository. Keep the screenshots and JSON logs there.
3. Walk statements 1 to 8 in order. For each assertion in a statement:
   - take a screenshot;
   - write one JSON entry: assertion id, statement number, expected result, observed
     result, timestamp;
   - mark it `pass`, `fail` or `blocked`.
4. For `fail` or `blocked`, write the reason in one line. A blocked assertion names
   what it was waiting for, such as a missing key or an unsigned build.
5. Do not repeat a failed assertion to make it pass. If you fix something, start a
   new run on a new fresh profile and record it as a new run.
6. Give each statement one overall status for the run: proven, partial, in
   progress or not proven, using the rules in section 2.
7. File the run where the team can see it: attach the run folder to the relevant
   GitHub issue, or open one if none exists. Put a one-line summary in the issue
   comment with the version, platform, statement statuses and the issue links for
   any failures.
8. Update the status column in section 3 only if the run supports the change
   (section 6).

## 5. Known issues

Known issues are not copied into this document. Each one has a recorded blocker
in the repository, and the live list is in the GitHub issue tracker, which is the
authoritative register. See [issue-tracker.md](agents/issue-tracker.md) for how
to search it.

- **Unsigned and unnotarised builds.** macOS install and restart are disabled
  until signing lands (D22). Affects statement 8 and any clean-machine install
  (statement 1). Recorded in [decisions.md](engagement/decisions.md).
- **Third-party licence notices.** Dependencies keep their own licences.
  `THIRD-PARTY-NOTICES.md` and `licensing-exceptions.json` must stay current; the
  default licence check fails on stale notices. See [licensing.md](licensing.md).
  The licence terms in `LICENSE` are not final and are for counsel.
- **Windows and Linux runtime evidence gaps.** Windows runtime evidence is only the
  CI smoke job. Linux has packaged end-to-end tests but no updater or install
  path, and the real Linux icon contract is a follow-up. Recorded in
  [todos.md](engagement/todos.md).
- **Calendar file selection gap.** The main process reads an iCalendar file, but
  the app has no way to choose one yet, so only seeded or test profiles show
  calendar events. It blocks part of statement 6.
- **Missing model-endpoint editor.** Settings has no model-connection editor, so
  the base URL has to be set outside the app. A fresh install therefore cannot
  answer, and it blocks the real-model evals in statements 2 to 5.

## 6. How this document stays honest

- **Who updates it.** The owner, after each dogfood run. Nobody else changes a
  status in section 3.
- **What changes a status.** Evidence attached to a dogfood run: screenshots, the
  JSON assertion log and the run's pass or fail record. A merged pull request does
  not change a status. Neither does a green CI check or a passing unit test.
- **Consistency.** This document must not contradict
  [todos.md](engagement/todos.md) or [decisions.md](engagement/decisions.md). If
  they disagree, the decision log wins. Fix this document to match it, then note
  the change in the commit message.
