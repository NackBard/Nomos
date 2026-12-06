"""Byte-identical incremental cache verification for nomos-python (Stage 23.3, D-071)."""
import os
import re
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from nomos_python.cache import analyze_with_cache, parse_changed_list  # noqa: E402
from nomos_python.config import Config  # noqa: E402
from nomos_python.facts import analyze, manifest  # noqa: E402
from nomos_python.project import Project  # noqa: E402


def _write_files(root: str, files: dict) -> None:
    for rel, content in files.items():
        full = os.path.join(root, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8", newline="\n") as f:
            f.write(content)


def _clean_run(root: str, config=None, selected=None) -> tuple:
    fd, sarif = tempfile.mkstemp(prefix="nomos-py-clean-", suffix=".sarif")
    os.close(fd)
    try:
        cfg = config or Config({})
        include, exclude = cfg.scope()
        p = Project(root)
        p.load(include, exclude)
        facts, partial = analyze(p, root, sarif, selected, cfg)
        with open(sarif, encoding="utf-8") as f:
            sarif_text = f.read()
        return facts, sarif_text, partial
    finally:
        if os.path.exists(sarif):
            os.remove(sarif)


def _cached_run(root: str, cache_dir: str, changed=(), config=None, selected=None) -> tuple:
    fd, sarif = tempfile.mkstemp(prefix="nomos-py-cached-", suffix=".sarif")
    os.close(fd)
    try:
        cfg = config or Config({})
        facts, partial = analyze_with_cache(root, sarif, selected, cfg, cache_dir, set(changed))
        with open(sarif, encoding="utf-8") as f:
            sarif_text = f.read()
        return facts, sarif_text, partial
    finally:
        if os.path.exists(sarif):
            os.remove(sarif)


def _norm_sarif_path(text: str) -> str:
    return re.sub(r'"sarifFile": "[^"]*"', '"sarifFile": "<SARIF>"', text)


class IncrementalCacheTest(unittest.TestCase):
    def assert_byte_identical(self, actual: tuple, expected: tuple, label: str) -> None:
        self.assertEqual(actual[2], expected[2], f"{label}: partial mismatch")
        self.assertEqual(_norm_sarif_path(actual[0]), _norm_sarif_path(expected[0]), f"{label}: facts differ")
        self.assertEqual(actual[1], expected[1], f"{label}: sarif differs")

    def test_manifest_declares_incremental_1_3_0(self) -> None:
        m = manifest()
        self.assertEqual(m["schemaVersion"], "1.3.0")
        self.assertIs(m["capabilities"]["incremental"], True)

    def test_parse_changed_list_supports_inline_and_at_file(self) -> None:
        tmp = tempfile.mkdtemp(prefix="nomos-py-list-")
        try:
            self.assertEqual(sorted(parse_changed_list("a.py, ./pkg\\b.py ")), ["a.py", "pkg/b.py"])
            list_file = os.path.join(tmp, "changed.txt")
            with open(list_file, "w", encoding="utf-8") as f:
                f.write("x/y.py\n\n./z.py\n")
            self.assertEqual(sorted(parse_changed_list(f"@{list_file}")), ["x/y.py", "z.py"])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_incremental_matches_clean_across_edits_dependencies_protocols_clones_and_fallbacks(self) -> None:
        tmp = tempfile.mkdtemp(prefix="nomos-py-inc-")
        root = os.path.join(tmp, "proj")
        cache_dir = os.path.join(tmp, "cache")
        try:
            _write_files(root, {
                "core/__init__.py": "",
                "core/base.py": (
                    "from typing import Protocol\n\n"
                    "class Greeter(Protocol):\n"
                    "    def greet(self, name: str) -> str: ...\n\n"
                    "def helper(x: int) -> int:\n"
                    "    return x + 1\n"
                ),
                "core/service.py": (
                    "from core.base import helper\n\n"
                    "class Service:\n"
                    "    def greet(self, name: str) -> str:\n"
                    "        return f'{name}:{helper(1)}'\n"
                ),
                "leaf/__init__.py": "",
                "leaf/a.py": (
                    "from core.service import Service\n\n"
                    "def run_a(s: Service) -> str:\n"
                    "    out = ''\n"
                    "    for i in range(3):\n"
                    "        out = s.greet(str(i))\n"
                    "    return out\n"
                ),
                "leaf/b.py": "def pure_b(n: int) -> int:\n    return n * 2\n",
                "leaf/c.py": "def pure_c(n: int) -> int:\n    return n * 3\n",
                "leaf/d.py": "def pure_d(n: int) -> int:\n    return n * 4\n",
            })

            # 1. Cold cache
            self.assert_byte_identical(_cached_run(root, cache_dir), _clean_run(root), "cold cache")

            # 2. Warm hit (no changes)
            self.assert_byte_identical(_cached_run(root, cache_dir), _clean_run(root), "warm hit")

            # 3. Leaf edit with --changed
            _write_files(root, {
                "leaf/b.py": (
                    "def pure_b(n: int) -> int:\n"
                    "    if n > 0:\n"
                    "        if n > 1:\n"
                    "            if n > 2:\n"
                    "                if n > 3:\n"
                    "                    return n\n"
                    "    return n * 2\n"
                ),
            })
            self.assert_byte_identical(_cached_run(root, cache_dir, ["leaf/b.py"]), _clean_run(root), "leaf edit")

            # 4. External edit without --changed
            _write_files(root, {"leaf/c.py": "def pure_c(n: int) -> int:\n    return n + 100\n"})
            self.assert_byte_identical(_cached_run(root, cache_dir, []), _clean_run(root), "external edit")

            # 5. Dependency edit invalidating reverse closure
            _write_files(root, {
                "core/base.py": (
                    "from typing import Protocol\n\n"
                    "class Greeter(Protocol):\n"
                    "    def greet(self, name: str) -> str: ...\n\n"
                    "def helper(x: int) -> int:\n"
                    "    s = 0\n"
                    "    for i in range(x):\n"
                    "        for j in range(x):\n"
                    "            s += i + j\n"
                    "    return s\n"
                ),
            })
            self.assert_byte_identical(_cached_run(root, cache_dir, ["core/base.py"]), _clean_run(root), "dependency edit")

            # 6. Protocol change affecting `satisfies`
            _write_files(root, {
                "core/base.py": (
                    "from typing import Protocol\n\n"
                    "class Greeter(Protocol):\n"
                    "    def greet(self, name: str) -> str: ...\n"
                    "    def bye(self) -> None: ...\n\n"
                    "def helper(x: int) -> int:\n"
                    "    return x + 1\n"
                ),
            })
            self.assert_byte_identical(_cached_run(root, cache_dir, ["core/base.py"]), _clean_run(root), "protocol change")

            # 7. File addition and deletion
            _write_files(root, {"leaf/e.py": "def pure_e(n: int) -> int:\n    return n * 5\n"})
            self.assert_byte_identical(_cached_run(root, cache_dir, ["leaf/e.py"]), _clean_run(root), "file addition")
            os.remove(os.path.join(root, "leaf/e.py"))
            self.assert_byte_identical(_cached_run(root, cache_dir, ["leaf/e.py"]), _clean_run(root), "file deletion")

            # 8. Cross-file MNT003 duplicate tokens
            body = "\n".join(f"    v{i} = (a + {i}) * (b - {i})" for i in range(30)) + "\n    return v0 + v29\n"
            _write_files(root, {"leaf/b.py": f"def f1(a: int, b: int) -> int:\n{body}"})
            self.assert_byte_identical(_cached_run(root, cache_dir, ["leaf/b.py"]), _clean_run(root), "seed clone")
            _write_files(root, {"leaf/c.py": f"def f2(x: int, y: int) -> int:\n{body.replace('a', 'x').replace('b', 'y')}"})
            self.assert_byte_identical(_cached_run(root, cache_dir, ["leaf/c.py"]), _clean_run(root), "MNT003 cross-file clone")

            # 9. Selected rules change & corrupted cache fallback
            subset = {"CC001", "MNT001"}
            self.assert_byte_identical(_cached_run(root, cache_dir, [], selected=subset), _clean_run(root, selected=subset), "selected rules change")
            for name in os.listdir(cache_dir):
                with open(os.path.join(cache_dir, name), "w", encoding="utf-8") as f:
                    f.write("{corrupt json")
            self.assert_byte_identical(_cached_run(root, cache_dir), _clean_run(root), "corrupted cache fallback")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
