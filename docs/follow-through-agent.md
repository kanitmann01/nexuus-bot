# Follow-through Agent experiment

Track a confirmation you are waiting on instead of wondering when to follow up. Open
**Follow-through** from the Desk or Agents. Try the fictional work without a calendar
connection, or add a personal project and a confirmation with a real due time. Select
the exact upcoming review occurrence yourself; names and prose are not used to link it.

## Ordinary work, not a teaching step

**Draft now** opens an editable local nudge; nothing sends or gets copied.
**Wait until this review** sets the item aside locally, with its actual review time and
due override visible. The original item stays in the list. Both actions work with
learning off. Marking a confirmation received, leaving it alone, or merely following
a learned Wait recommendation is not a positive training signal.

If you independently choose Wait for at least two different confirmations across two
distinct known reviews in one project, with no eligible contrary Draft choice, the
agent can recommend **Wait** for another confirmation in that project. An already
drafted item stays yours to handle. A deadline at or before the review takes
precedence, and other projects are unaffected. Missing, duplicate, stale, changed,
or past evidence results in **Needs review** rather than an inferred wait. The
recommendation itself never sets an item's state.

Inspect the explanation for the observed choices and current linked evidence. Undo
learning in a project removes its learned evidence without removing ordinary work.
Disabling or forgetting learning clears the applicable observations; only fresh
ordinary choices made after that can count. A contradictory eligible Draft choice
suspends the preference. The profile retains only a bounded, expiring observation
per explicitly handled item: opaque item/review identifiers, choice, and time. It
does not retain draft changes, note text as training data, source contents, paths,
credentials or model feedback. Personal and fictional work are isolated, and locked
profiles expose neither counts nor work.
Learning uses private per-mode equality tokens rather than retaining raw event IDs or
calendar times in its observations. Moving and reconnecting the same meeting still
counts as just one review.

## Calendar boundary

Use a timed, unambiguous occurrence from the connected local calendar file within the
upcoming week. A changed or reconnected source requires a new explicit link. Flow
exports need a current generation timestamp; a static ICS read verifies the selected
file, not the state of any live calendar server. The agent uses no provider, account
feed, background messaging, clipboard or external action.

## Local acceptance

Freeze a third confirmation and review before collecting signals from two other
confirmations on two distinct reviews. Compare the same inputs in a fresh profile,
after ordinary actions and a restart, and after Undo. Also test due before/equal,
different scope, a contrary choice, duplicate and stale source evidence, profile lock
and in-flight Forget. All proofs use work files and profiles created for the test.
