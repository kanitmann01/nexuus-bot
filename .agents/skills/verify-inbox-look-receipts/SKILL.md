---
name: verify-inbox-look-receipts
description: Check that Inbox acknowledgement cannot consume unseen suggestions. Use after edits to the count, receipts, quiet-hour scheduling, or their migrations.
---

# Verify Inbox look receipts

Acknowledging a displayed count must never consume a suggestion absent from that count. Otherwise new suggestions can stop being announced even though the cards still exist.

On Node 24, install locked dependencies with `corepack pnpm install --frozen-lockfile --ignore-scripts`. Run:

```sh
corepack pnpm exec vitest run --config src/main/inbox/vitest.inbox-look-receipts.config.mts
```

`src/main/inbox/inbox-look-receipts.model.test.ts` drives the real Inbox service and SQLite with synthetic suggestions and a fixed clock. It checks 16 schedules: a first read is followed by a new arrival, a second read, and its acknowledgement; the first acknowledgement may occur at any of four positions. The windows may be the same or different, and the arrival is either in the same millisecond or 100 ms later. Successful receipts are then replayed. A separate schedule discards two unpresented reads. Read a failing test name from left to right and compare the count after each step with the cards actually covered by a valid receipt.

This is not a proof about all schedules, the UI paint, native IPC, or write failures. Separate Inbox, SQLite upgrade, and renderer tests cover close and reopen, lock reset, rollback, bounded overflow, and passing the receipt from the render that survived.

## Reproduce historical failures

In a separate checkout of one of the revisions below, copy only the model and its config from current code. Install and run as above. The model uses the old parameterless acknowledgement for a numeric result; the past caller had no receipt.

- `5806fa9f59603fbd17fd40bd013414418bcb500e`: discard two reads. The second observes zero instead of one. The read itself consumed the count.
- `5531998fd08be412ef31753b6fa7d1736d7c3296`: read A, add B, acknowledge the displayed count for A. The next count is zero instead of one, at the same or a later millisecond. The ack used its own clock, not displayed membership.

A setup or import failure is not a reproduction. The scratch variant that marks all current rows must fail even when both cards are still present; the stale-receipt and duplicate-receipt guards must fail individually when removed.

## Keep the model aligned

The first check replayed base `a74883f5d7c84ac4c957924434d3bc7f3dce89d8` and the fix in the same pull request as this skill. The verified receipt implementation blob is `94d85c99f2131e7eee6ac5eeccb01af5ba5707cc`, and the model blob is `98e81cecf5c23b45fed4318e266e9b7f2f82c6be`.

- `src/main/inbox/inbox-card-service.ts`: `list`, `acknowledgeLooked`, and `retireLookReceipts`.
- `src/main/inbox/inbox-look-receipts.ts`: `unreadInboxCardIds` and `createInboxLookReceipts`.
- `src/main/database/migrations/0017_inbox_displayed_receipt.sql`: adds per-card seen state while retaining the prior watermark boundary.

If read or acknowledgement semantics change, match each transition to the real service and replay both sides before recording the new checked commit and model blob. Preserve the two historical counterexamples.
