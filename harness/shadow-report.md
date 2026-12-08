# Shadow run report

- Date: 2026-12-08T12:48:04+00:00
- Machine: win32, Python 3.14.5, Node v24.16.0
- Source data: `~/.agent-desk` (copied; originals opened read-only)
- Oracle: `agent-desk` (legacy Python app)
- Bounded read: newest 5 row(s) per store, in a stable order
- Cases: 12 inbox.card-to-json 5, inbox.list 1, keys.mask-key 1, meta.get 5

## Data snapshot

The read stores were copied with SQLite's backup API, sources opened read-only.
The copy carries a marker, so the oracle refuses to open anything else.

| Store | Bytes | Rows | Bounded |
|---|---:|---:|---:|
| `inbox.sqlite3` | 32768 | 19 | 5 |
| `keys.sqlite3` | 24576 | 1 | 1 |
| `settings.sqlite3` | 12288 | 6 | 5 |

3 of 16 top-level store(s) copied and read; the rest were never opened.

## Python oracle

```bash
python "harness\python\run_oracle.py" --oracle-repo "$ORACLE" --corpus $WORK\corpus --out $WORK\golden --data-dir $SNAPSHOT
```

exit 0; 12 case(s) ok, 0 error outcome(s)

## TypeScript runner

```bash
node "node_modules/vitest/vitest.mjs" run harness/shadow/shadow.test.ts --reporter=dot
```

exit 0; 6 pass, 0 accepted, 6 skipped, 0 fail

Skipped (target not ported to TypeScript): `inbox.card-to-json` 5, `keys.mask-key` 1

## Diffs

None: every executed case matched its golden.

## Problems

None.

## Notes

- Secrets are not shadowed: the data folder holds only masked key hints; the key material lives in the OS keychain and was not copied.
- The legacy-only targets (`inbox.card-to-json`, `keys.mask-key`) are reported as skipped on the TS side until those stores are ported; they still prove the oracle runs real rows.
- `inbox.list` and `meta.get` are the shared shadow contract: the oracle reads the copied legacy stores, the TS runner reads the same rows imported into `inbox_items` and `meta`.
- The committed fixture is a sanitized shape reference; the real rows stayed in the temporary work folder.
