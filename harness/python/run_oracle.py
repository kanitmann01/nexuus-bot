"""Run the shared corpus against the legacy Python oracle and write goldens.

The legacy app is the oracle: this script imports its stores from the old
repository (``--oracle-repo`` or ``NEXUUS_ORACLE_REPO``), executes every corpus
case, canonicalizes the outcome with the Python serializer, and writes one
golden file per case under ``harness/golden``. The TypeScript runner (#29)
replays the same corpus and diffs its output against these files.

Usage (from the repository root)::

    python harness/python/run_oracle.py
    python harness/python/run_oracle.py --check   # verify, write nothing

The oracle repository is not needed in CI: only the goldens are.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import os
import re
import sqlite3
import sys
import time
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable

from canonical import UNDEFINED, CanonicalError, canonical_json

HARNESS_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CORPUS = HARNESS_ROOT / "corpus"
DEFAULT_GOLDEN = HARNESS_ROOT / "golden"
ORACLE_ENV = "NEXUUS_ORACLE_REPO"

# A fixed clock keeps every store timestamp reproducible: 2025-01-01T00:00:00Z.
DEFAULT_CLOCK = 1_735_689_600.0

CASE_ID = re.compile(r"^[a-z0-9][a-z0-9-]*$")
TAG = "$type"


def use_utc() -> None:
    """Pin the process timezone before the oracle formats any timestamp.

    The legacy ``Card.to_json`` builds ``createdIso`` with
    ``datetime.fromtimestamp`` (local time), so a golden captured in one
    timezone would not replay in another. UTC is the harness's choice; the
    TS side must match it, and a mismatch is exactly what the diff reports.
    """
    os.environ["TZ"] = "UTC"
    tzset = getattr(time, "tzset", None)
    if tzset is not None:
        tzset()


# -- corpus decoding --------------------------------------------------------


def decode_value(raw: Any) -> Any:
    """Turn a corpus JSON value into the runtime value it stands for.

    Plain JSON maps directly. Objects with a ``$type`` tag cover what JSON
    cannot carry exactly: integers beyond 2^53, floats that must keep their
    exact binary value, dates, and JavaScript's undefined. A real object can
    never collide with a tag because a tagged object is exactly
    ``{"$type": ...}`` (plus ``value`` where needed).
    """
    if isinstance(raw, dict):
        tag = raw.get(TAG)
        if tag == "undefined" and set(raw) == {TAG}:
            return UNDEFINED
        if tag == "int" and set(raw) == {TAG, "value"}:
            return int(raw["value"])
        if tag == "float" and set(raw) == {TAG, "value"}:
            return float(raw["value"])
        if tag == "date" and set(raw) == {TAG, "value"}:
            text = raw["value"].replace("Z", "+00:00")
            return datetime.fromisoformat(text)
        return {key: decode_value(value) for key, value in raw.items()}
    if isinstance(raw, list):
        return [decode_value(item) for item in raw]
    return raw


# -- the oracle -------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class Oracle:
    """The legacy names the corpus targets, imported from the old repo."""

    card: type
    inbox_store: type
    keys_store: type
    mask_key: Callable[[str], str]
    settings_store: type
    calendar_store: Any


def load_oracle(repo: Path) -> Oracle:
    """Put the legacy source on the path and import only what the corpus uses."""
    source = repo / "src"
    if not source.is_dir():
        raise SystemExit(f"oracle repo not found: {repo} (expected {source})")
    sys.path.insert(0, str(source))

    from nexuusbot.inbox.core import Card  # noqa: PLC0415 - path set above
    from nexuusbot.inbox.store import InboxStore  # noqa: PLC0415
    from nexuusbot.keys.store import KeysStore, mask_key  # noqa: PLC0415
    from nexuusbot.settings import SettingsStore  # noqa: PLC0415
    from nexuusbot.calendar import store as calendar_store  # noqa: PLC0415

    return Oracle(
        card=Card,
        inbox_store=InboxStore,
        keys_store=KeysStore,
        mask_key=mask_key,
        settings_store=SettingsStore,
        calendar_store=calendar_store,
    )


def _memory_connection() -> sqlite3.Connection:
    """A throwaway database: each store case starts from an empty store."""
    return sqlite3.connect(":memory:")


# The marker the shadow runner writes into a snapshot copy. Requiring it means
# --data-dir can never point the legacy store at the real, writable data folder.
SNAPSHOT_MARKER = ".shadow-snapshot"


def _snapshot_connection(data_dir: Path | None, name: str) -> sqlite3.Connection:
    """Open one store from the copied data folder, never the real one.

    The caller (the shadow runner) copies the data folder first and writes a
    marker; this refuses any folder without it, which is why the legacy store
    may migrate the copy.
    """
    if data_dir is None:
        raise CanonicalError("missing-data-dir", "this target needs --data-dir")
    if not (data_dir / SNAPSHOT_MARKER).is_file():
        raise CanonicalError(
            "not-a-snapshot", "--data-dir must be a copy made by the shadow runner"
        )
    path = data_dir / name
    if not path.is_file():
        raise CanonicalError("missing-store", f"no {name} in the data folder")
    return sqlite3.connect(path)


def _inbox_items(cards: list[Any]) -> list[dict[str, Any]]:
    """The port's inbox view of legacy cards, as ``InboxItem`` dicts.

    The mapping is the shadow run's shared contract: the TypeScript port
    reads ``inbox_items`` rows imported with exactly these rules, and this
    projection applies them to the legacy cards the oracle reads.
    """
    items = [
        {
            "id": card.id,
            "title": card.title,
            "body": card.body,
            "source": card.origin,
            # Truncated milliseconds, the same rule the TS import uses.
            "receivedAt": int(card.created_ts * 1000),
            "read": card.status != "waiting",
        }
        for card in cards
    ]
    items.sort(key=lambda item: (item["receivedAt"], item["id"]), reverse=True)
    return items


def _meta_get(data_dir: Path | None, key: str) -> str | None:
    """The raw stored setting, the legacy side of the TS ``meta`` store."""
    connection = _snapshot_connection(data_dir, "settings.sqlite3")
    try:
        row = connection.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return None if row is None else row[0]
    finally:
        connection.close()


def _checks_json(checks: dict[int, bool]) -> dict[str, bool]:
    """The store's int-keyed checks as the string-keyed mapping the bridge exposes."""
    return {str(idx): checked for idx, checked in checks.items()}


def run_target(oracle: Oracle, target: str, case: dict[str, Any], data_dir: Path | None = None) -> Any:
    """Execute one corpus case and return its raw (pre-canonicalization) result."""
    clock = float(case.get("clock", DEFAULT_CLOCK))
    payload = decode_value(case.get("input"))

    if target == "canonicalize":
        return payload

    if target == "inbox.list":
        connection = _snapshot_connection(data_dir, "inbox.sqlite3")
        try:
            store = oracle.inbox_store(connection, lambda: clock)
            items = _inbox_items(store.all_cards())
            # The same newest-N bound the TS store applies after its sort.
            limit = payload.get("limit") if isinstance(payload, dict) else None
            if isinstance(limit, int) and limit >= 0:
                items = items[:limit]
            return items
        finally:
            connection.close()

    if target == "meta.get":
        return _meta_get(data_dir, payload["key"])

    if target == "inbox.card-to-json":
        card = oracle.card(**payload)
        return card.to_json(float(case.get("now", clock)))

    if target == "inbox.add":
        connection = _memory_connection()
        try:
            store = oracle.inbox_store(connection, lambda: clock)
            return dataclasses.asdict(store.add(**payload))
        finally:
            connection.close()

    if target == "inbox.add-twice":
        connection = _memory_connection()
        try:
            store = oracle.inbox_store(connection, lambda: clock)
            store.add(**payload)
            store.add(**payload)  # the duplicate id raises before any write
            raise AssertionError("a duplicate card id was accepted")
        finally:
            connection.close()

    if target == "keys.mask-key":
        return oracle.mask_key(payload)

    if target == "keys.add":
        connection = _memory_connection()
        try:
            store = oracle.keys_store(connection, lambda: clock)
            return dataclasses.asdict(store.add(**payload))
        finally:
            connection.close()

    if target == "keys.set-default":
        connection = _memory_connection()
        try:
            store = oracle.keys_store(connection, lambda: clock)
            for item in payload["connections"]:
                store.add(**item)
            store.set_default(payload["default"])
            return [dataclasses.asdict(item) for item in store.all()]
        finally:
            connection.close()

    if target == "keys.update":
        connection = _memory_connection()
        try:
            store = oracle.keys_store(connection, lambda: clock)
            store.add(**payload["add"])
            return dataclasses.asdict(store.update(**payload["update"]))
        finally:
            connection.close()

    if target == "settings.get":
        connection = _memory_connection()
        try:
            store = oracle.settings_store(connection, lambda: clock)
            return store.get(payload["key"])
        finally:
            connection.close()

    if target in {
        "calendar.get-checks",
        "calendar.set-get-checks",
        "calendar.cached-breakdown",
        "calendar.save-cached-breakdown",
        "calendar.get-flag",
        "calendar.set-get-flag",
        "calendar.get-path",
        "calendar.set-get-path",
        "calendar.clear-path",
    }:
        connection = _memory_connection()
        try:
            store = oracle.calendar_store
            store.ensure_schema(connection)
            if target == "calendar.get-checks":
                return _checks_json(store.get_checks(connection, payload["eventId"]))
            if target == "calendar.set-get-checks":
                for idx, checked in payload["checks"]:
                    store.set_check(connection, payload["eventId"], idx, checked)
                return _checks_json(store.get_checks(connection, payload["eventId"]))
            if target == "calendar.cached-breakdown":
                return store.cached_breakdown(connection, payload["cacheKey"])
            if target == "calendar.save-cached-breakdown":
                for item in payload["payloads"]:
                    store.save_breakdown(connection, payload["cacheKey"], item)
                return store.cached_breakdown(connection, payload["cacheKey"])
            if target == "calendar.get-flag":
                return store.get_flag(connection, payload["key"])
            if target == "calendar.set-get-flag":
                for value in payload["values"]:
                    store.set_flag(connection, payload["key"], value)
                return store.get_flag(connection, payload["key"])
            if target == "calendar.get-path":
                return store.get_calendar_path(connection)
            if target == "calendar.set-get-path":
                store.set_calendar_path(connection, payload["path"])
                return store.get_calendar_path(connection)
            store.set_calendar_path(connection, payload["path"])
            store.set_flag(connection, payload["otherKey"], payload["otherValue"])
            store.clear_calendar_path(connection)
            return {
                "path": store.get_calendar_path(connection),
                "other": store.get_flag(connection, payload["otherKey"]),
            }
        finally:
            connection.close()

    if target in {"settings.set-get", "settings.saved"}:
        connection = _memory_connection()
        try:
            store = oracle.settings_store(connection, lambda: clock)
            if "value" in payload:
                store.set(payload["key"], payload["value"])
            if target == "settings.saved":
                return store.saved(payload["key"])
            return store.get(payload["key"])
        finally:
            connection.close()

    raise CanonicalError("unknown-target", f"no runner for target {target!r}")


# -- cases and golden files -------------------------------------------------


def load_corpus(folder: Path) -> list[dict[str, Any]]:
    """Read every ``*.jsonl`` case, sorted by file and line, ids unique."""
    cases: list[dict[str, Any]] = []
    seen: set[str] = set()
    for path in sorted(folder.glob("*.jsonl")):
        for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            try:
                case = json.loads(line)
            except json.JSONDecodeError as error:
                raise SystemExit(f"{path}:{line_number}: invalid JSON: {error}") from error
            case_id = case.get("id")
            target = case.get("target")
            if not isinstance(case_id, str) or not CASE_ID.match(case_id):
                raise SystemExit(f"{path}:{line_number}: id must match {CASE_ID.pattern}")
            if not isinstance(target, str) or not target:
                raise SystemExit(f"{path}:{line_number}: target is required")
            if case_id in seen:
                raise SystemExit(f"{path}:{line_number}: duplicate case id {case_id!r}")
            seen.add(case_id)
            cases.append(case)
    if not cases:
        raise SystemExit(f"no corpus cases under {folder}")
    return cases


def run_case(oracle: Oracle, case: dict[str, Any], data_dir: Path | None = None) -> dict[str, Any]:
    """One case as a canonicalizable outcome: a value or a stable error."""
    try:
        value = run_target(oracle, case["target"], case, data_dir)
        # A value the serializer rejects (NaN, a cycle, ...) is the case's result
        # too, so it is reported as a stable error rather than crashing the run.
        canonical_json(value)
    except CanonicalError as error:
        return {"case": case["id"], "status": "error", "error": error.code}
    except Exception as error:  # noqa: BLE001 - the oracle's error is the result
        # Only the class name is stable across languages and versions; the
        # message is the oracle's own wording and never enters a golden.
        return {"case": case["id"], "status": "error", "error": type(error).__name__}
    return {"case": case["id"], "status": "ok", "value": value}


def golden_text(outcome: dict[str, Any]) -> str:
    """One golden file: canonical JSON plus the file's final newline."""
    return canonical_json(outcome) + "\n"


def write_goldens(
    cases: list[dict[str, Any]],
    oracle: Oracle,
    out: Path,
    check: bool,
    data_dir: Path | None = None,
) -> int:
    """Write (or with ``check``, verify) every golden. Returns a failure count."""
    if not check:
        out.mkdir(parents=True, exist_ok=True)
    expected: set[str] = set()
    failures = 0
    written = 0

    for case in cases:
        text = golden_text(run_case(oracle, case, data_dir))
        name = f"{case['id']}.json"
        expected.add(name)
        path = out / name
        existing = path.read_bytes().decode("utf-8") if path.exists() else None

        if check:
            if existing != text:
                failures += 1
                print(f"differs: {path}", file=sys.stderr)
        elif existing != text:
            path.write_text(text, encoding="utf-8", newline="\n")
            written += 1

    if check:
        for path in sorted(out.glob("*.json")):
            if path.name not in expected:
                failures += 1
                print(f"orphan: {path} has no corpus case", file=sys.stderr)
    else:
        for path in out.glob("*.json"):
            if path.name not in expected:
                path.unlink()
                print(f"removed stale: {path}")

    if check:
        print(f"checked {len(cases)} golden files, {failures} problem(s)")
    else:
        print(f"wrote {written} golden files ({len(cases) - written} unchanged) from {len(cases)} cases")
    return failures


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument(
        "--oracle-repo",
        type=Path,
        default=None,
        help=f"path to the legacy Python repo (or set {ORACLE_ENV}); no default is assumed",
    )
    parser.add_argument("--corpus", type=Path, default=DEFAULT_CORPUS, help="corpus folder")
    parser.add_argument("--out", type=Path, default=DEFAULT_GOLDEN, help="golden output folder")
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="a COPY of a legacy data folder, for targets that read real stores",
    )
    parser.add_argument("--check", action="store_true", help="verify goldens instead of writing")
    args = parser.parse_args(argv)
    if args.oracle_repo is None:
        from_env = os.environ.get(ORACLE_ENV)
        if from_env:
            args.oracle_repo = Path(from_env)
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    if args.oracle_repo is None:
        print(
            f"error: pass --oracle-repo or set {ORACLE_ENV} to the legacy repo checkout",
            file=sys.stderr,
        )
        return 2
    use_utc()
    cases = load_corpus(args.corpus)
    oracle = load_oracle(args.oracle_repo)
    failures = write_goldens(cases, oracle, args.out, args.check, args.data_dir)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
