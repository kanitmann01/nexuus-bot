#!/usr/bin/env python3
"""Shadow run: prove the harness on a real data folder, not fixtures.

The legacy app's data folder is the source. This script:

1. copies the stores it reads through SQLite's backup API into a
   temporary snapshot, opening the originals read-only, so nothing can write
   to the real data, and marks the copy so the oracle refuses any other path;
2. reads a bounded number of rows per store from the snapshot and generates
   corpus cases (cards, key hints, settings) plus the store-level cases;
3. runs the Python oracle to write the goldens;
4. runs the TypeScript runner (through Vitest, which resolves the app's
   extensionless imports) against the same corpus, goldens and snapshot;
5. writes a report with counts and redacted diffs, and a sanitized corpus
   fixture that is a shape reference, not a replayable input.

Nothing from the real data is committed: the report redacts values, and the
fixture replaces every string, key and number with a placeholder. The work
directory is temporary and removed unless ``--keep`` is given.

Usage (from the repository root)::

    python harness/shadow/run_shadow.py \
        --data-dir "C:/Users/you/.agent-desk" \
        --oracle-repo "D:/projects/agent-desk"

``--oracle-repo`` may also come from ``NEXUUS_ORACLE_REPO``.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
HARNESS_ROOT = REPO_ROOT / "harness"
ORACLE_ENV = "NEXUUS_ORACLE_REPO"
DEFAULT_CLOCK = 1_735_689_600.0
CARD_KINDS = {
    "suggestion",
    "skill_proposal",
    "update_consent",
    "brief",
    "deck_offer",
    "feature_request",
    "mail_digest",
    "mail_follow_up",
    "memory_draft",
    "memory_reflection",
}

# The stores the shadow run reads. Nothing else is copied out of the folder.
READ_STORES = ("inbox.sqlite3", "keys.sqlite3", "settings.sqlite3")

# Written into the snapshot: the oracle runner refuses a data folder without
# it, so it can never be pointed at the real (read-write) data by mistake.
SNAPSHOT_MARKER = ".shadow-snapshot"

# Keys that are structure, not content. Anything else in a row object is
# treated as an opaque key and replaced, because agent and plugin metadata can
# put a personal string in a key as easily as in a value.
SAFE_KEYS = frozenset(
    {
        "id",
        "kind",
        "origin",
        "title",
        "body",
        "action_label",
        "status",
        "created_ts",
        "window_hours",
        "notified_ts",
        "dismissed_ts",
        "accepted_ts",
        "draft",
        "snoozed_until",
        "meta",
        "limit",
        "key",
        "value",
        "threads",
        "messageCount",
        "recommendation",
        "rule",
        "cites",
        "href",
        "dueTs",
        "sample",
        "score",
        "whySource",
        "ask",
        "ids",
        "count",
    }
)


# -- small helpers ----------------------------------------------------------


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        required=True,
        help="the real legacy data folder (read only; it is copied first)",
    )
    parser.add_argument(
        "--oracle-repo",
        type=Path,
        default=None,
        help=f"the legacy Python checkout (or set {ORACLE_ENV})",
    )
    parser.add_argument(
        "--limit", type=int, default=5, help="newest rows read per store (default 5)"
    )
    parser.add_argument(
        "--report",
        type=Path,
        default=HARNESS_ROOT / "shadow-report.md",
        help="report path (default harness/shadow-report.md)",
    )
    parser.add_argument(
        "--fixtures",
        type=Path,
        default=HARNESS_ROOT / "shadow" / "fixtures",
        help="sanitized fixture folder (default harness/shadow/fixtures)",
    )
    parser.add_argument("--keep", action="store_true", help="keep the temporary work folder")
    args = parser.parse_args(argv)
    if args.oracle_repo is None:
        from_env = os.environ.get(ORACLE_ENV)
        if from_env:
            args.oracle_repo = Path(from_env)
        else:
            parser.error(f"pass --oracle-repo or set {ORACLE_ENV}")
    if args.limit < 0:
        parser.error("--limit must not be negative")
    return args


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def detail(value: object) -> str:
    """One line of subprocess output, safe to put in a report."""
    return " ".join(str(value).split())


# -- the snapshot -----------------------------------------------------------


def copy_store(source: Path, target: Path) -> None:
    """Copy one SQLite store with the backup API, source read-only.

    A plain file copy can miss rows still in a WAL file; the backup API reads
    a consistent image. Opening the source with ``mode=ro`` guarantees the
    original is never written.
    """
    source_connection = sqlite3.connect(f"{source.as_uri()}?mode=ro", uri=True)
    target_connection = sqlite3.connect(target)
    try:
        source_connection.backup(target_connection)
    finally:
        target_connection.close()
        source_connection.close()


def take_snapshot(data_dir: Path, work: Path) -> tuple[Path, list[dict[str, Any]], int]:
    """Copy the stores the run reads into ``work/snapshot`` and describe them.

    Only ``READ_STORES`` are copied: the shadow run has no reason to touch a
    mailbox or a memory store. The originals are opened read-only, and the
    snapshot gets a marker the oracle runner requires.
    """
    if not data_dir.is_dir():
        raise SystemExit(f"data folder not found: {data_dir}")
    available = sorted(path.name for path in data_dir.glob("*.sqlite3"))
    snapshot = work / "snapshot"
    snapshot.mkdir()
    stores: list[dict[str, Any]] = []
    for name in READ_STORES:
        source = data_dir / name
        if not source.is_file():
            continue
        target = snapshot / name
        copy_store(source, target)
        stores.append({"name": name, "bytes": target.stat().st_size})
    if not stores:
        raise SystemExit(f"none of {', '.join(READ_STORES)} under {data_dir}")
    (snapshot / SNAPSHOT_MARKER).write_text(
        json.dumps({"created": utc_now()}), encoding="utf-8", newline="\n"
    )
    return snapshot, stores, len(available)


# -- reading rows -----------------------------------------------------------


def connect(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(path)
    connection.row_factory = sqlite3.Row
    return connection


def fetch(connection: sqlite3.Connection, sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    return [dict(row) for row in connection.execute(sql, params).fetchall()]


def read_bounded(
    snapshot: Path, name: str, order: str, limit: int
) -> tuple[list[dict[str, Any]], int]:
    """The newest ``limit`` rows in a stable order, plus the store's row count."""
    path = snapshot / name
    if not path.is_file():
        return [], 0
    connection = connect(path)
    try:
        table = "cards" if name == "inbox.sqlite3" else "connections" if name == "keys.sqlite3" else "settings"
        total = int(connection.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0])
        rows = fetch(connection, f'SELECT * FROM "{table}" ORDER BY {order} LIMIT ?', (limit,))
        return rows, total
    finally:
        connection.close()


# -- corpus generation ------------------------------------------------------


def meta_value(text: Any) -> Any:
    try:
        return json.loads(text or "{}")
    except (TypeError, json.JSONDecodeError):
        return {}


def inbox_cases(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = []
    for index, row in enumerate(rows):
        created = float(row.get("created_ts") or 0.0)
        window = row.get("window_hours")
        now = created + (float(window) if window is not None else 0.0) * 3600 + 1
        cases.append(
            {
                "id": f"shadow-inbox-card-{index:02d}",
                "target": "inbox.card-to-json",
                "clock": DEFAULT_CLOCK,
                "now": now,
                "input": {
                    "id": row.get("id"),
                    "kind": row.get("kind"),
                    "origin": row.get("origin"),
                    "title": row.get("title"),
                    "body": row.get("body") or "",
                    "action_label": row.get("action_label") or "",
                    "status": row.get("status"),
                    "created_ts": created,
                    "window_hours": window,
                    "notified_ts": row.get("notified_ts"),
                    "dismissed_ts": row.get("dismissed_ts"),
                    "accepted_ts": row.get("accepted_ts"),
                    "draft": row.get("draft") or "",
                    "snoozed_until": row.get("snoozed_until"),
                    "meta": meta_value(row.get("meta")),
                },
            }
        )
    # One store-level case: the TS port reads inbox_items while the oracle
    # projects the same cards out of the copied store.
    cases.append({"id": "shadow-inbox-list", "target": "inbox.list", "input": {"limit": len(rows)}})
    return cases


def keys_cases(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "id": f"shadow-keys-mask-{index:02d}",
            "target": "keys.mask-key",
            "input": row.get("masked_key") or "",
        }
        for index, row in enumerate(rows)
    ]


def settings_cases(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "id": f"shadow-meta-{index:02d}",
            "target": "meta.get",
            "input": {"key": row["key"]},
        }
        for index, row in enumerate(rows)
    ]


def write_corpus(corpus: Path, groups: dict[str, list[dict[str, Any]]]) -> None:
    corpus.mkdir(parents=True, exist_ok=True)
    for name, cases in groups.items():
        with (corpus / f"shadow-{name}.jsonl").open("w", encoding="utf-8", newline="\n") as handle:
            for case in cases:
                handle.write(json.dumps(case, ensure_ascii=False) + "\n")


# -- sanitization -----------------------------------------------------------


def sanitize(value: Any) -> Any:
    """Keep the shape, drop the content: no string, key or number survives.

    Values become ``<redacted:length>``; a dictionary key that is not a known
    structural name becomes ``<redacted-key:length>``. Length is kept so the
    reference still shows how much was there.
    """
    if isinstance(value, str):
        return f"<redacted:{len(value)}>"
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, (int, float)):
        return 0
    if isinstance(value, list):
        return [sanitize(item) for item in value]
    if isinstance(value, dict):
        sanitized: dict[str, Any] = {}
        for key, item in value.items():
            safe_key = key if key in SAFE_KEYS else f"<redacted-key:{len(key)}>"
            sanitized[safe_key] = sanitize(item)
        return sanitized
    return "<redacted>"


def write_fixtures(fixtures: Path, groups: dict[str, list[dict[str, Any]]], manifest: dict[str, Any]) -> None:
    fixtures.mkdir(parents=True, exist_ok=True)
    lines = []
    for name, cases in groups.items():
        for case in cases:
            lines.append(
                {
                    "id": case["id"],
                    "target": case["target"],
                    "input": sanitize(case.get("input")),
                }
            )
    (fixtures / "shadow-corpus.sanitized.jsonl").write_text(
        "".join(json.dumps(line, ensure_ascii=False) + "\n" for line in lines),
        encoding="utf-8",
        newline="\n",
    )
    (fixtures / "manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8", newline="\n"
    )


# -- running ---------------------------------------------------------------


def run(command: list[str], env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        cwd=REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )


def golden_counts(golden: Path) -> tuple[int, int, Counter[str]]:
    ok = 0
    errors = 0
    codes: Counter[str] = Counter()
    for path in sorted(golden.glob("*.json")):
        outcome = json.loads(path.read_text(encoding="utf-8"))
        if outcome.get("status") == "ok":
            ok += 1
        else:
            errors += 1
            codes[str(outcome.get("error"))] += 1
    return ok, errors, codes


REDACTED = re.compile(r"^-?\d+(\.\d+)?([eE][+-]?\d+)?$")


def redact_scalar(text: str) -> str:
    """Report a diff value without any personal content."""
    if text in {"missing", "true", "false", "null"}:
        return text
    if REDACTED.match(text):
        return "<redacted:number>"
    return "<redacted>"


def diff_lines(report: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    for case in report.get("cases", []):
        if case.get("status") not in {"fail", "accepted"}:
            continue
        lines.append(f"- `{case['id']}` ({case['status']})")
        for diff in case.get("diffs", []):
            expected = redact_scalar(str(diff.get("expected")))
            actual = redact_scalar(str(diff.get("actual")))
            lines.append(f"  - `{diff.get('path')}`: expected {expected}, got {actual}")
    return lines


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    work = Path(tempfile.mkdtemp(prefix="nexuus-shadow-"))
    try:
        snapshot, stores, available = take_snapshot(args.data_dir, work)
        corpus = work / "corpus"
        golden = work / "golden"
        known_diffs = work / "known-diffs.jsonl"
        known_diffs.write_text("", encoding="utf-8")
        ts_data = work / "ts-data"
        ts_result = work / "ts-report.json"

        inbox_rows, inbox_total = read_bounded(
            snapshot, "inbox.sqlite3", "created_ts DESC, id DESC", args.limit
        )
        keys_rows, keys_total = read_bounded(
            snapshot, "keys.sqlite3", "created_at DESC, id DESC", args.limit
        )
        settings_rows, settings_total = read_bounded(
            snapshot, "settings.sqlite3", "key ASC", args.limit
        )

        groups = {
            "inbox": inbox_cases(inbox_rows),
            "keys": keys_cases(keys_rows),
            "settings": settings_cases(settings_rows),
        }
        write_corpus(corpus, groups)
        all_cases = [case for cases in groups.values() for case in cases]
        by_target = Counter(case["target"] for case in all_cases)

        oracle_command = [
            sys.executable,
            str(HARNESS_ROOT / "python" / "run_oracle.py"),
            "--oracle-repo",
            str(args.oracle_repo),
            "--corpus",
            str(corpus),
            "--out",
            str(golden),
            "--data-dir",
            str(snapshot),
        ]
        oracle_run = run(oracle_command)
        if golden.is_dir():
            ok, errors, codes = golden_counts(golden)
        else:
            ok = errors = 0
            codes = Counter()

        environment = os.environ.copy()
        environment.update(
            {
                "NEXUUS_SHADOW_SNAPSHOT": str(snapshot),
                "NEXUUS_SHADOW_TS_DATA": str(ts_data),
                "NEXUUS_SHADOW_CORPUS": str(corpus),
                "NEXUUS_SHADOW_GOLDEN": str(golden),
                "NEXUUS_SHADOW_KNOWN_DIFFS": str(known_diffs),
                "NEXUUS_SHADOW_RESULT": str(ts_result),
                "NEXUUS_SHADOW_LIMIT": str(args.limit),
            }
        )
        ts_command = [
            "node",
            str(REPO_ROOT / "node_modules" / "vitest" / "vitest.mjs"),
            "run",
            "harness/shadow/shadow.test.ts",
            "--reporter=dot",
        ]
        ts_run = run(ts_command, environment)
        ts_report: dict[str, Any] = (
            json.loads(ts_result.read_text(encoding="utf-8")) if ts_result.is_file() else {}
        )

        report_lines = [
            "# Shadow run report",
            "",
            f"- Date: {utc_now()}",
            f"- Machine: {sys.platform}, Python {sys.version.split()[0]}, Node {node_version()}",
            f"- Source data: `{display_path(args.data_dir)}` (copied; originals opened read-only)",
            f"- Oracle: `{args.oracle_repo.name}` (legacy Python app)",
            f"- Bounded read: newest {args.limit} row(s) per store, in a stable order",
            f"- Cases: {len(all_cases)} "
            + ", ".join(f"{target} {count}" for target, count in sorted(by_target.items())),
            "",
            "## Data snapshot",
            "",
            "The read stores were copied with SQLite's backup API, sources opened read-only.",
            "The copy carries a marker, so the oracle refuses to open anything else.",
            "",
            "| Store | Bytes | Rows | Bounded |",
            "|---|---:|---:|---:|",
        ]
        bounded = {
            "inbox.sqlite3": (inbox_total, len(inbox_rows)),
            "keys.sqlite3": (keys_total, len(keys_rows)),
            "settings.sqlite3": (settings_total, len(settings_rows)),
        }
        for store in stores:
            rows, read = bounded.get(store["name"], (0, 0))
            report_lines.append(
                f"| `{store['name']}` | {store['bytes']} | {rows} | {read} |"
            )
        report_lines.append(
            f"\n{len(stores)} of {available} top-level store(s) copied and read; the rest were never opened."
        )

        report_lines += [
            "",
            "## Python oracle",
            "",
            "```bash",
            " ".join(quote(part) for part in oracle_command),
            "```",
            "",
            f"exit {oracle_run.returncode}; {ok} case(s) ok, {errors} error outcome(s)"
            + (
                " (" + ", ".join(f"{code} {count}" for code, count in sorted(codes.items())) + ")"
                if codes
                else ""
            ),
            "",
            "## TypeScript runner",
            "",
            "```bash",
            " ".join(quote(part) for part in ts_command),
            "```",
            "",
        ]
        if ts_report:
            counts = ts_report.get("counts", {})
            report_lines.append(
                f"exit {ts_run.returncode}; "
                f"{counts.get('pass', 0)} pass, {counts.get('accepted', 0)} accepted, "
                f"{counts.get('skipped', 0)} skipped, {counts.get('fail', 0)} fail"
            )
        else:
            report_lines.append(
                f"exit {ts_run.returncode}; no report was written "
                f"({detail(ts_run.stderr.splitlines()[-1] if ts_run.stderr else 'no output')})"
            )

        skipped = [
            case
            for case in ts_report.get("cases", [])
            if case.get("status") == "skipped"
        ]
        if skipped:
            skipped_targets = Counter(
                next(
                    (c["target"] for c in all_cases if c["id"] == case["id"]),
                    "unknown",
                )
                for case in skipped
            )
            report_lines += [
                "",
                "Skipped (target not ported to TypeScript): "
                + ", ".join(f"`{target}` {count}" for target, count in sorted(skipped_targets.items())),
            ]

        report_lines += ["", "## Diffs", ""]
        diffs = diff_lines(ts_report)
        report_lines += diffs if diffs else ["None: every executed case matched its golden."]

        problems = list(ts_report.get("problems", []))
        if oracle_run.returncode != 0:
            problems.append(f"oracle exited {oracle_run.returncode}")
        if ts_run.returncode != 0:
            problems.append(f"TypeScript runner exited {ts_run.returncode}")
        report_lines += ["", "## Problems", ""]
        report_lines += [f"- {problem}" for problem in problems] if problems else ["None."]

        report_lines += [
            "",
            "## Notes",
            "",
            "- Secrets are not shadowed: the data folder holds only masked key hints; "
            "the key material lives in the OS keychain and was not copied.",
            "- The legacy-only targets (`inbox.card-to-json`, `keys.mask-key`) are "
            "reported as skipped on the TS side until those stores are ported; they "
            "still prove the oracle runs real rows.",
            "- `inbox.list` and `meta.get` are the shared shadow contract: the oracle "
            "reads the copied legacy stores, the TS runner reads the same rows "
            "imported into `inbox_items` and `meta`.",
            "- The committed fixture is a sanitized shape reference; the real rows "
            "stayed in the temporary work folder.",
            "",
        ]
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(
            compact("\n".join(report_lines), work, snapshot, args.oracle_repo),
            encoding="utf-8",
            newline="\n",
        )

        manifest = {
            "generated": utc_now(),
            "fixture_kind": "shape-reference",
            "limit": args.limit,
            "stores_found": available,
            "stores_copied": len(stores),
            "stores": {
                store["name"]: {
                    "bytes": store["bytes"],
                    "rows": bounded.get(store["name"], (0, 0))[0],
                    "bounded": bounded.get(store["name"], (0, 0))[1],
                }
                for store in stores
            },
            "cases": {"total": len(all_cases), "by_target": dict(sorted(by_target.items()))},
            "sanitized": True,
        }
        write_fixtures(args.fixtures, groups, manifest)

        print(f"report: {args.report}")
        print(f"fixtures: {args.fixtures}")
        print(
            f"oracle: {ok} ok, {errors} error; TS: "
            f"{ts_report.get('counts', {}).get('pass', 0)} pass, "
            f"{ts_report.get('counts', {}).get('skipped', 0)} skipped, "
            f"{ts_report.get('counts', {}).get('fail', 0)} fail"
        )
        return 0 if oracle_run.returncode == 0 and ts_run.returncode == 0 and not problems else 1
    finally:
        if args.keep:
            print(f"warning: {work} holds a copy of real data; delete it when done")
        else:
            shutil.rmtree(work, ignore_errors=True)


def node_version() -> str:
    result = run(["node", "--version"])
    return detail(result.stdout) or "unknown"


def display_path(path: Path) -> str:
    """A path with the user's home replaced by `~`, so the report is shareable."""
    resolved = path.resolve()
    try:
        relative = resolved.relative_to(Path.home().resolve())
        return "~/" + relative.as_posix()
    except ValueError:
        return resolved.as_posix()


def compact(text: str, work: Path, snapshot: Path, oracle_repo: Path) -> str:
    """Replace machine-specific paths with placeholders the report can keep."""
    replacements = [
        (str(snapshot), "$SNAPSHOT"),
        (str(work), "$WORK"),
        (str(oracle_repo), "$ORACLE"),
        (oracle_repo.resolve().as_posix(), "$ORACLE"),
        (sys.executable, "python"),
        (
            str(REPO_ROOT / "node_modules" / "vitest" / "vitest.mjs"),
            "node_modules/vitest/vitest.mjs",
        ),
        (str(REPO_ROOT) + "\\", ""),
        (str(REPO_ROOT) + "/", ""),
    ]
    for old, new in replacements:
        text = text.replace(old, new)
    return text


def quote(text: str) -> str:
    return f'"{text}"' if " " in text else text


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
