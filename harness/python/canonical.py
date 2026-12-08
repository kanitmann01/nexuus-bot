"""The Python half of the canonical JSON serializer (see harness/README.md).

This is the reference the golden files are written with. It mirrors
``src/shared/canonical-json.ts`` rule for rule: sorted object keys, explicit
null handling, dates normalized to epoch milliseconds, stable number
formatting, and minimal string escaping. It is stdlib only on purpose, so the
harness runs on any Python the legacy oracle supports.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timezone
from typing import Any, Final


class CanonicalError(ValueError):
    """A value outside the canonical domain, with a stable machine code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class _Undefined:
    """The stand-in for JavaScript's undefined: one value, no payload."""

    __slots__ = ()

    def __repr__(self) -> str:  # pragma: no cover - debugging aid only
        return "undefined"


UNDEFINED: Final = _Undefined()

_EPOCH: Final = datetime(1970, 1, 1, tzinfo=timezone.utc)
_SHORT_ESCAPES: Final = {
    0x08: "\\b",
    0x09: "\\t",
    0x0A: "\\n",
    0x0C: "\\f",
    0x0D: "\\r",
}


def _hex4(code_point: int) -> str:
    """Four lowercase hex digits, the JSON \\u escape's payload."""
    return f"{code_point:04x}"


def _quote_string(value: str) -> str:
    """Escape a string the way canonical JSON wants it.

    Only the two mandatory escapes, the short control escapes, ``\\u00xx`` for
    the other controls, and lone surrogates (which cannot be encoded as UTF-8)
    are escaped. Astral characters stay as they are.
    """
    parts = ['"']
    for char in value:
        code_point = ord(char)
        if char == '"':
            parts.append('\\"')
        elif char == "\\":
            parts.append("\\\\")
        elif code_point < 0x20:
            parts.append(_SHORT_ESCAPES.get(code_point, f"\\u{_hex4(code_point)}"))
        elif 0xD800 <= code_point <= 0xDFFF:
            parts.append(f"\\u{_hex4(code_point)}")
        else:
            parts.append(char)
    parts.append('"')
    return "".join(parts)


def _format_float(value: float) -> str:
    """Format a finite float from its shortest round-trip repr.

    ``repr`` supplies the shortest digits (the same digits the JS engine
    supplies through ``String``); this function only re-lays them out under the
    canonical rule so both languages agree on exponent form.
    """
    if math.isnan(value) or math.isinf(value):
        raise CanonicalError("non-finite-number", f"{value!r} is not valid JSON")
    if value == 0:
        return "0"

    sign = "-" if value < 0 else ""
    text = repr(abs(value))
    mantissa, separator, exponent_text = text.partition("e")
    exponent = int(exponent_text) if separator else 0
    integer_part, _, fraction_part = mantissa.partition(".")
    combined = integer_part + fraction_part
    first_significant = next((i for i, char in enumerate(combined) if char != "0"), -1)
    if first_significant == -1:
        return "0"

    digits = combined[first_significant:].rstrip("0")
    length = len(digits)
    # Decimal exponent of the first significant digit (value ~= d.ddd * 10^e).
    e = len(integer_part) - first_significant - 1 + exponent

    if -6 <= e < 21:
        if e >= length - 1:
            return f"{sign}{digits}{'0' * (e - (length - 1))}"
        if e >= 0:
            return f"{sign}{digits[: e + 1]}.{digits[e + 1:]}"
        return f"{sign}0.{'0' * (-e - 1)}{digits}"

    coefficient = digits if length == 1 else f"{digits[0]}.{digits[1:]}"
    return f"{sign}{coefficient}e{'+' if e >= 0 else ''}{e}"


def _epoch_ms(value: datetime | date) -> int:
    """A date or datetime as integer epoch milliseconds (naive means UTC).

    Sub-millisecond precision is truncated, matching JavaScript's Date, which
    cannot represent anything finer.
    """
    if isinstance(value, datetime):
        moment = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
    else:
        moment = datetime(value.year, value.month, value.day, tzinfo=timezone.utc)
    delta = moment - _EPOCH
    return delta.days * 86_400_000 + delta.seconds * 1000 + delta.microseconds // 1000


def _encode(value: Any, depth: int, stack: set[int]) -> str:
    """One value at one nesting depth, with the ids of its open containers."""
    if value is None or value is UNDEFINED:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return _format_float(value)
    if isinstance(value, str):
        return _quote_string(value)
    if isinstance(value, (datetime, date)):
        return str(_epoch_ms(value))

    if isinstance(value, Mapping):
        if id(value) in stack:
            raise CanonicalError("cycle", "a cyclic value has no finite JSON form")
        stack.add(id(value))
        try:
            keys = list(value)
            if not all(isinstance(key, str) for key in keys):
                raise CanonicalError("non-string-key", "object keys must be strings")
            entries = []
            for key in sorted(keys):
                entry = value[key]
                if entry is UNDEFINED:
                    continue
                entries.append(f"{'  ' * (depth + 1)}{_quote_string(key)}: {_encode(entry, depth + 1, stack)}")
            if not entries:
                return "{}"
            return "{\n" + ",\n".join(entries) + f"\n{'  ' * depth}}}"
        finally:
            stack.remove(id(value))

    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        if id(value) in stack:
            raise CanonicalError("cycle", "a cyclic value has no finite JSON form")
        stack.add(id(value))
        try:
            if not value:
                return "[]"
            items = [f"{'  ' * (depth + 1)}{_encode(item, depth + 1, stack)}" for item in value]
            return "[\n" + ",\n".join(items) + f"\n{'  ' * depth}]"
        finally:
            stack.remove(id(value))

    raise CanonicalError("unsupported-type", f"cannot canonicalize {type(value).__name__}")


def canonical_json(value: Any) -> str:
    """Render one value as canonical JSON, without a trailing newline."""
    return _encode(value, 0, set())
