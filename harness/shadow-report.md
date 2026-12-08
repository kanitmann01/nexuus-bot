# Shadow run report

- Date: 2026-12-08T12:28:34+00:00
- Machine: win32, Python 3.14.5, Node v24.16.0
- Source data: `~/.agent-desk` (copied; originals opened read-only)
- Oracle: `D:/20-projects/Personal Agents/agent-desk` (legacy Python app)
- Bounded read: first 5 row(s) per store, in a stable order
- Cases: 12 inbox.card-to-json 5, inbox.list 1, keys.mask-key 1, meta.get 5

## Data snapshot

Every top-level `*.sqlite3` store was copied with SQLite's backup API.
Only the three stores below were read.

| Store | Bytes | Rows | Bounded | SHA-256 (16) |
|---|---:|---:|---:|---|
| `inbox.sqlite3` | 32768 | 19 | 5 | `5f71bf803f1fdd58` |
| `keys.sqlite3` | 24576 | 1 | 1 | `c4fbadc8cfccb680` |
| `settings.sqlite3` | 12288 | 6 | 5 | `787854f7f3210c04` |

16 store(s) copied; the other 13 were not read by this run.

## Python oracle

```bash
C:\Python314\python.exe "D:\20-projects\Personal Agents\nexuus-bot-wt\30-shadow-run\harness\python\run_oracle.py" --oracle-repo "D:\20-projects\Personal Agents\agent-desk" --corpus $WORK\corpus --out $WORK\golden --data-dir $WORK\snapshot
```

exit 0; 12 case(s) ok, 0 error outcome(s)

## TypeScript runner

```bash
node "D:\20-projects\Personal Agents\nexuus-bot-wt\30-shadow-run\node_modules\vitest\vitest.mjs" run harness/shadow/shadow.test.ts --reporter=dot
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
- The committed fixture is sanitized (shape only); the real rows stayed in the temporary work folder.
