# North Star path: proof standard, dogfood ritual and known issues

## 1. What this document is

This is the working proof standard for the eight North Star statements, the
ritual the owner follows to test a build against them, and the pointer to where
known issues live.

The target is §7 of [alpha-transition-plan.md](alpha-transition-plan.md#7-the-north-star-path-alpha-proof-standard).
This document does not restate it. It records **what is proven today**, not the
target. Where a statement is not proven, the table says so and says what is
missing.

See the [platform evidence record](north-star-evidence.md) for the current CI coverage and artifacts.

## 2. The proof standard

A statement counts as proven only when all of the following hold:

- **Each platform.** Windows, macOS and Linux each have a run. A platform with no
  run is not proven on that platform.
- **Fresh profile.** The run uses a new data folder, so no state from an earlier
  run carries over.
- **Evidence per run.** Each run records screenshots and JSON assertions. A
  screenshot alone is not evidence.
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
  evidence can make a statement proven.

## 3. The eight statements

Status key: **proven** (every platform and assertion has evidence on a fresh
profile), **partial** (some evidence, some gap), **in progress** (work is landing,
no run yet), **not proven** (no behavioural evidence yet).

| # | Statement (plan wording, abridged) | Status | Evidence today | Still missing |
| --- | --- | --- | --- | --- |
| 1 | **Arrival.** Install on a clean machine, launch, no Python anywhere; the desk asks only for the AI key and what data to read. | Partial | Packaged arrival e2e (`e2e/arrival.spec.ts`: only the key and data-source asks, no Python process); the Windows `smoke` job writes its screenshot and JSON, retained only on failure ([spec-38-interfaces.md](engagement/spec-38-interfaces.md) notes this); `.github/workflows/package.yml` builds unsigned installers on all three platforms. | Clean-machine install on all three platforms not established. Windows runtime evidence is the CI `smoke` and `real-install` jobs; macOS has only the package build. |
| 2 | **It already knows.** On open, the agent says what changed and what matters, and writes that brief itself. | Not proven | The brief is model-written: `src/main/brief/agent-brief.ts` makes a ledgered `brief` model call over the deterministic data (`composeBrief`) and stored memory (D85). Tests use a stub model. | No recorded real-model run of agent-authored behaviour; `evals/brief.eval.ts` has no recorded run. A fresh install cannot reach a model (section 5). |
| 3 | **One conversation.** The agent has tools, streams answers with sources, and proposes actions for approval. | Partial | Ask box, streaming answer with source names, approval card and outbound ledger are merged (D66, D72). The agent can read its stores (inbox, mail headers, workbook delta, calendar) and edit or forget its own skills through the memory gate (#257). Send, reply and file actions arrive as approval cards: approving a send or a reply is one click and shows the full subject and body on the card with Copy buttons for the owner to paste into a mail client, filing keeps its native confirmation and then marks the thread handled locally, and the app never sends mail itself (#260). Packaged `e2e/ask.spec.ts` streams an answer with a source, approves one action and dismisses another, and `e2e/ask-tools.spec.ts` drives a two-round read-store ask, against a stub model endpoint. | No real-model run, so agent-chosen tool use is not shown; the new eval scenarios have not been run against a real model; no macOS run. |
| 4 | **It remembers.** Memory is a tool used with a stated reason through the memory gate; correct and forget still work. | Partial | Gate and IPC tests (memory storage, D86); packaged `e2e/memory-learning.spec.ts` shows recall, correction and forgetting on a disposable profile against a stub model. | The agent capturing a preference through the gate is not proven end to end (the spec seeds the first memory); no real-model behavioural run. |
| 5 | **It improves.** Weights never change; memory, beliefs and skills change from Kanit's interactions and the agent's own runs, and it can explain why. | Not proven | Eval scaffolding: `pnpm eval` runner and wiring, and accept/dismiss learning tools (`src/main/learning/learning.ts`), with plumbing and safety proof only (D88). | No recorded real-model run. D88: the criterion stays unmet until `pnpm eval` runs against an owner-configured endpoint. |
| 6 | **Interconnected.** Workbook, calendar and mail inform each other in one view of the work. | Partial | Packaged `e2e/statement-6.spec.ts`: workbook, calendar and mail on one shared subject appear in one view, an ask is answered from them, and one failed source is labelled; the Windows `smoke` job writes its screenshots and JSON, retained only on failure. Only the model endpoint is stubbed; the test places the calendar file itself (calendar store, D87). Packaged `e2e/calendar-connect.spec.ts` proves a real profile can choose, refuse, persist and recover a calendar file. | No macOS or real-model run. |
| 7 | **Nothing leaves.** Data stays local; only the configured model endpoint is called; what was sent is visible. | Partial | Model-call ledger storing each call's request body and response text (bounded), the Ledger screen with lazy detail, Copy and Clear history, the unconfigured-endpoint block (`MODEL_NOT_CONFIGURED`) and a source guard against unledgered egress (`src/main/model/model-egress.test.ts`); the packaged statement-7 proof compares the screen byte for byte with the loopback stub's wire body and reply (#256). | What was sent is now visible and proven on packaged Windows. Cross-platform runs remain, and a network observer cannot prove absence of egress (section 2). |
| 8 | **Self-healing.** A fix or update shows its diff and a rollback. | Partial | Packaged `e2e/update-statement-8.spec.ts` (Windows only): the panel shows the new version and what changed, the updater verifies the download and rollback selects the previous version; only the final install launch is stubbed (D8, D82). Explicit checks resolve the public GitHub Releases by default (D114); `NEXUUS_UPDATE_FEED_URL` remains a test override. The Windows `real-install` job runs real installers of two throwaway builds. | No installed-build update proof is recorded against the GitHub source yet. Install is disabled on macOS until signing lands (D22); Linux has no updater path. |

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
7. File the run where the team can see it, for example a zipped run folder linked
   from a GitHub issue, with a one-line summary: the version, platform, statement
   statuses and the issue links for any failures.
8. Update the status column in section 3 only if the run supports the change
   (section 6).

Today most of this cannot be completed through the app alone. Settings has the
endpoint editor (provider, base URL, model and key) with a `Test connection`
action, so a fresh install can be configured in the app; a real-model run is
still needed to exercise statements 2 to 5, and the log must say so. The app
can choose a calendar file, so statement 6 no longer needs a seeded profile.
The Ledger shows what was sent and what came back (statement 7), and explicit
checks resolve the public GitHub Releases by default (statement 8), though no
installed build has yet proved an update from that source. A local profile now
has to be created and unlocked before onboarding. Statement 5 is about
improvement over time and cannot be shown in one sitting. Record each of these
as `blocked`, not `pass`.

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
- **Windows, macOS and Linux runtime evidence gaps.** Windows runtime evidence is
  the CI `smoke` and `real-install` jobs, not a clean-machine run, and macOS has
  only the package build. Linux has packaged end-to-end tests but no updater or
  install path, and the real Linux icon contract is a follow-up. The Linux points
  are recorded in [todos.md](engagement/todos.md).
- **Local profile gate.** Every launch now starts at the local profile login and
  every first run creates a passphrase before onboarding (D114). This adds a
  step to statement 1, so the "only AI key and data" arrival wording needs the
  owner's next revision.

## 6. How this document stays honest

- **Who updates it.** The owner, after each dogfood run. Nobody else changes a
  status in section 3.
- **What makes a statement proven.** Evidence attached to a dogfood run:
  screenshots, the JSON assertion log and the run's pass or fail record. A merged
  pull request does not make one proven. Neither does a green CI check or a
  passing unit test. The partial statuses above rest on the recorded packaged
  tests and CI jobs named in the table.
- **Consistency.** On what runs today, the evidence wins: a CI job or a packaged
  test that exists on main outranks a prose summary. If this document,
  [todos.md](engagement/todos.md) or [decisions.md](engagement/decisions.md)
  disagree about evidence, check the code and fix the prose. todos.md is a queue
  snapshot, not a status register, and decisions.md records decisions rather than
  proof, so neither is the tie-breaker for the table above.
