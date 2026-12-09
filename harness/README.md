# Seam A harness: shared corpus, canonical JSON, Python oracle runner

This folder is one half of the differential harness between the legacy Python
app (the oracle) and the TypeScript port. The corpus and the serializer are
shared; the Python runner executes the corpus against the old code and commits
the results as goldens. A TypeScript runner (ticket #29) replays the same
corpus and diffs its output against these files, so CI needs only the goldens,
never the oracle repository.

## Layout

```
harness/
  corpus/*.jsonl        the cases, one JSON object per line
  golden/<case-id>.json one canonical outcome per case, committed
  known-diffs.jsonl     accepted divergences, each with an owner and expiry
  python/canonical.py   the Python serializer (stdlib only)
  python/run_oracle.py  the oracle runner that writes the goldens
  ts/                   the TypeScript runner, diff report and their tests
```

The TypeScript serializer lives in `src/shared/canonical-json.ts`.

## Shadow run on a real data folder

`harness/shadow/run_shadow.py` proves the harness on real rows instead of
fixtures. It copies a legacy data folder through SQLite's backup API (the
originals are opened read-only), generates bounded corpus cases from the copied
rows, runs the oracle to write goldens, then runs the TypeScript side through
Vitest against the same corpus and snapshot. It writes
`harness/shadow-report.md` and a sanitized fixture under
`harness/shadow/fixtures/`; neither contains real values, and the fixture is a
shape reference rather than a replayable input.

```bash
python harness/shadow/run_shadow.py \
  --data-dir "C:/Users/you/.agent-desk" \
  --oracle-repo "D:/projects/agent-desk"
```

The shadow run is manual, never part of the CI gate: without a data folder the
`harness/shadow/shadow.test.ts` suite is skipped. `inbox.list` and `meta.get`
are the shared shadow contract, answered by the legacy stores on the oracle
side and by `inbox_items` / `meta` through the real TypeScript ports on the
other.

## Canonical JSON, version 1

The same input must produce the same bytes from both languages. The rules:

1. **Objects** are rendered with their keys sorted by Unicode code point (not
   UTF-16 code unit), each entry on its own line. A property whose value is
   `undefined` is omitted. An empty object is `{}`.
2. **Arrays** keep their order, one item per line. `undefined` becomes `null`.
   An empty array is `[]`.
3. **`undefined`** at the top level becomes `null`.
4. **Dates** (`Date` in TS, `date`/`datetime` in Python) become their epoch
   milliseconds as an integer. Naive Python datetimes are UTC; sub-millisecond
   precision is truncated. An invalid `Date` is rejected.
5. **Big integers** (`bigint` in TS, `int` in Python) keep every digit. They are
   never routed through a double.
6. **Numbers** use the shortest round-trip digits, then one fixed layout. Let
   `d.ddd × 10^e` be the normalized value. If `-6 <= e < 21` the number is
   written plainly (`0.1`, `123.45`, `100000000000000000000`); otherwise it is
   written as `d.ddde±X` with an explicit exponent sign and no zero padding
   (`1e+21`, `1.23e-7`). Negative zero is `0`. `NaN` and `±Infinity` are
   rejected: canonical JSON is always valid JSON.
7. **Strings** escape only what JSON requires: `"` and `\`, the short control
   escapes `\b \t \n \f \r`, `\u00xx` for other control characters, and lone
   surrogates (which cannot be encoded as UTF-8) as `\uxxxx`. Every other code
   point, including astral characters, is emitted as-is.
8. **Cycles** are rejected.

Indentation is two spaces, `": "` separates a key from its value, there is no
trailing newline in the serializer's output (a golden file adds exactly one),
and the top-level container's closing bracket is not indented.

Within the JSON value domain, non-finite numbers, invalid dates and cycles
are the rejected values; they carry the stable codes `non-finite-number`,
`invalid-date` and `cycle`. The Python serializer additionally rejects
non-string object keys (`non-string-key`) and types outside the domain
(`unsupported-type`); the TypeScript types make those unrepresentable.

## Corpus format

Each line of a `corpus/*.jsonl` file is one case:

```json
{"id":"serializer-key-order","target":"canonicalize","input":{"z":1,"a":2}}
```

- `id` is unique across the corpus and matches `[a-z0-9][a-z0-9-]*`; it names
  the golden file.
- `target` selects what the runner calls (see below).
- `input` is decoded (below) and passed to the target.
- `clock` (optional) is the fixed epoch-seconds clock for store targets,
  default `1735689600.0` (2025-01-01T00:00:00Z).
- `now` (optional) is the "current" epoch seconds passed to time-aware reads,
  defaulting to `clock`.

### Value tags

Plain JSON maps directly to the runtime value. Three constructs JSON cannot
carry exactly use a tagged object instead:

```json
{"$type":"int","value":"9007199254740993"}
{"$type":"float","value":"0.1"}
{"$type":"date","value":"2026-01-02T03:04:05.678Z"}
{"$type":"undefined"}
```

`int` decodes to a Python `int` / TS `bigint` (exact digits), `float` to a
Python `float` / TS `number` (from its shortest text), `date` to an aware Python
`datetime` / TS `Date`, and `undefined` to the JS absence value. A tagged object
is recognized only when it has exactly the keys shown, so a real object can
never be mistaken for one.

### Targets

| Target | Oracle call | Result |
|---|---|---|
| `canonicalize` | nothing; the decoded input itself | the value, then canonicalized |
| `inbox.card-to-json` | `Card(**input).to_json(now)` | the API payload dict |
| `inbox.add` | `InboxStore(:memory:, clock).add(**input)` | the card as a dict |
| `inbox.add-twice` | the same add twice | the duplicate-id error |
| `keys.mask-key` | `mask_key(input)` | the masked hint |
| `keys.add` | `KeysStore(:memory:, clock).add(**input)` | the connection as a dict |
| `keys.set-default` | add `connections`, then `set_default(id)` | every connection as a dict |
| `keys.update` | add `add`, then `update(**update)` | the updated connection as a dict |
| `settings.get` | `SettingsStore(:memory:).get(key)` | the effective value |
| `settings.set-get` | `SettingsStore(:memory:).set(key, value)` then `get(key)` | the effective value |
| `settings.saved` | optional `set`, then `saved(key)` | the stored text or `null` |
| `calendar.get-checks` | `calendar_store.get_checks(eventId)` | the checked positions as a string-keyed object |
| `calendar.set-get-checks` | `set_check` for each `[idx, checked]`, then `get_checks` | the checked positions as a string-keyed object |
| `calendar.cached-breakdown` | `cached_breakdown(cacheKey)` | the decoded payload or `null` |
| `calendar.save-cached-breakdown` | `save_breakdown` for each payload, then `cached_breakdown` | the last decoded payload |
| `calendar.get-flag` | `get_flag(key)` | the stored text or `null` |
| `calendar.set-get-flag` | `set_flag` for each value, then `get_flag` | the last stored text |
| `calendar.get-path` | `get_calendar_path()` | the chosen file or `null` |
| `calendar.set-get-path` | `set_calendar_path(path)`, then `get_calendar_path()` | the chosen file |
| `calendar.clear-path` | set a path and another flag, then `clear_calendar_path()` | `{path, other}` after the clear |

Store cases use a fresh in-memory SQLite database and the fixed clock, and
`inbox.add` cases pass an explicit `card_id`, so nothing random can leak into a
golden.

## Golden format

One file per case, `<id>.json`, holding the canonical form of the outcome:

```json
{"case":"serializer-key-order","status":"ok","value":{...}}
{"case":"serializer-non-finite-nan","status":"error","error":"non-finite-number"}
```

`error` is the canonical error code when the value was rejected, or the Python
exception's class name when the oracle raised. Nothing else is recorded: the
exception message is the oracle's own wording and would turn a harmless phrase
change into a false diff. The TS runner compares the code, never a message.

## Running the oracle

The oracle repository is not needed in CI and is not committed here.

```bash
# no built-in default: name the checkout, here only as an example
python harness/python/run_oracle.py --oracle-repo "D:/20-projects/Personal Agents/agent-desk"

# or through the environment
NEXUUS_ORACLE_REPO="D:/20-projects/Personal Agents/agent-desk" python harness/python/run_oracle.py

# verify committed goldens without writing anything: exits 1 on a differing
# or orphan golden (one with no matching corpus case)
python harness/python/run_oracle.py --oracle-repo "..." --check
```

The runner pins `TZ=UTC` before calling the oracle because the legacy
`Card.to_json` formats `createdIso` in local time; UTC keeps the goldens
reproducible on every machine. The TypeScript side must match that choice, and
a mismatch is exactly what the diff is for.

The runner needs only the Python standard library plus the legacy source on
`PYTHONPATH` (it inserts `<oracle-repo>/src` itself).

## Running the TypeScript side

CI has no oracle checkout, so the TypeScript runner replays the corpus against
the TypeScript port and diffs each outcome with the committed goldens:

```bash
pnpm harness:diff
```

The runner canonicalizes with `src/shared/canonical-json.ts`, compares the exact
text, and on a difference prints the smallest differing paths with their
expected and actual values. A case is only executed when its target is wired in
`harness/ts/runner.ts`; until a store is ported its cases are reported as
`SKIP`, never as a pass. The summary always states the counts, and the command
exits non-zero on an unexpected diff, an expired known-diff entry, a missing or
orphan golden, or a malformed corpus line.

`known-diffs.jsonl` is the escape hatch for a divergence the team accepts on
purpose. One object per line, keyed by case id:

```json
{"case":"inbox-add-basic","owner":"@kanit","expires":"2026-03-01","reason":"port pending","fingerprint":"<sha256>"}
```

`owner`, `expires`, `reason` and `fingerprint` are all required. The fingerprint
is the SHA-256 of the canonical actual outcome text, so an entry accepts exactly
that divergence: if the case changes again, even under the same id, the run
fails. A failing case prints its fingerprint, ready to paste into a new entry.
An entry is accepted through its `expires` date and is an error the day after.
A diff that is not listed is an error; an entry that is unused (the case passes
or is skipped) is a warning so it gets removed. The CI `check` job runs
`pnpm harness:diff`, so the gate blocks a merge.
