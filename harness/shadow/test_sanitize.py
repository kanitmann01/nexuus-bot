"""The fixture sanitizer: no raw string may survive, in a value or a key.

Run from the repository root::

    python -m unittest discover -s harness/shadow -p "test_*.py"
"""

from __future__ import annotations

import json
import unittest
from typing import Any

from run_shadow import SAFE_KEYS, sanitize


def assert_fully_sanitized(test: unittest.TestCase, value: Any) -> None:
    """Prove every leaf is a placeholder and every key is structural."""
    if isinstance(value, dict):
        for key, item in value.items():
            test.assertTrue(
                key in SAFE_KEYS or (key.startswith("<redacted-key:") and key.endswith(">")),
                f"raw dictionary key survived: {key!r}",
            )
            assert_fully_sanitized(test, item)
    elif isinstance(value, list):
        for item in value:
            assert_fully_sanitized(test, item)
    elif isinstance(value, str):
        test.assertTrue(value.startswith("<redacted"), f"raw string survived: {value!r}")
    elif isinstance(value, bool) or value is None:
        return
    elif isinstance(value, (int, float)):
        test.assertEqual(value, 0, "numbers are replaced, never kept")
    else:
        test.fail(f"unexpected value survived: {value!r}")


class SanitizeTest(unittest.TestCase):
    def test_a_personal_key_is_redacted_like_its_value(self) -> None:
        secret = "deadline: Acme renewal"
        data = {secret: {secret: [secret, 42], "threads": [secret]}}

        cleaned = sanitize(data)

        text = json.dumps(cleaned)
        self.assertNotIn(secret, text)
        self.assertNotIn("Acme", text)
        assert_fully_sanitized(self, cleaned)

    def test_structural_keys_survive(self) -> None:
        self.assertEqual(
            sanitize({"meta": {"threads": ["a"], "count": 3}}),
            {"meta": {"threads": ["<redacted:1>"], "count": 0}},
        )

    def test_unknown_meta_keys_become_stable_placeholders(self) -> None:
        key = "customer-email"
        value = "someone@example.com"
        self.assertEqual(
            sanitize({key: value}),
            {f"<redacted-key:{len(key)}>": f"<redacted:{len(value)}>"},
        )


if __name__ == "__main__":
    unittest.main()
