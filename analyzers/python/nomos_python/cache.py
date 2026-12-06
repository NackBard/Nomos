"""Incremental file/module cache for nomos-python (Stage 23.3, D-071).

Guarantees byte-identical facts and SARIF compared to a clean run, with transparent fallback on any doubt.
"""
from __future__ import annotations

import hashlib
import json
import math
import os

from .config import Config
from .facts import VERSION, assemble_result, extract_cached_modules
from .project import Project

CACHE_FORMAT_VERSION = 1


def parse_changed_list(value: str | None) -> set:
    """Parses `--changed`: either `@path/to/list.txt` (one relative path per line) or a comma-separated list."""
    result = set()
    if not value:
        return result
    if value.startswith("@"):
        list_file = value[1:]
        if not os.path.isfile(list_file):
            return result
        with open(list_file, encoding="utf-8") as f:
            items = f.read().splitlines()
    else:
        items = value.split(",")
    for raw in items:
        clean = raw.strip().replace("\\", "/")
        if clean.startswith("./"):
            clean = clean[2:]
        if clean:
            result.add(clean)
    return result


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path: str) -> str:
    with open(path, "rb") as f:
        return _sha256_bytes(f.read())


def _cache_file_path(cache_dir: str, root: str) -> str:
    root_hash = _sha256_bytes(os.path.abspath(root).encode("utf-8"))[:16]
    return os.path.join(cache_dir, f"py-v{CACHE_FORMAT_VERSION}-{root_hash}.json")


def _config_fingerprint(root: str, config: Config, selected) -> str:
    payload = {
        "format": CACHE_FORMAT_VERSION,
        "version": VERSION,
        "scope": list(config.scope()),
        "rules": config.rules,
        "practices": config.practices,
        "paradigms": config.paradigms,
        "layers": config.layers,
        "scoring": {
            "categoryWeights": config.category_weights,
            "severityPenalties": config.severity_penalties,
            "confidenceFactors": config.confidence_factors,
            "decayPerKloc": config.decay_per_kloc,
            "minKloc": config.min_kloc,
        },
        "selected": sorted(selected) if selected is not None else None,
    }
    h = hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8"))
    report = ((config.rules.get("MNT004") or {}).get("threshold") or {}).get("report")
    if isinstance(report, str) and report:
        full = os.path.join(root, report)
        h.update(b"\0cov:")
        try:
            h.update(_sha256_file(full).encode("utf-8"))
        except OSError:
            h.update(b"missing")
    return h.hexdigest()


def _load_cache(file_path: str):
    if not os.path.isfile(file_path):
        return None
    try:
        with open(file_path, encoding="utf-8") as f:
            parsed = json.load(f)
        if (
            not isinstance(parsed, dict)
            or parsed.get("formatVersion") != CACHE_FORMAT_VERSION
            or parsed.get("analyzerVersion") != VERSION
            or not isinstance(parsed.get("configFingerprint"), str)
            or not isinstance(parsed.get("entries"), dict)
        ):
            return None
        return parsed
    except (OSError, ValueError):
        return None


def _save_cache(file_path: str, state: dict) -> None:
    os.makedirs(os.path.dirname(file_path), exist_ok=True)
    tmp = f"{file_path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(state, f, ensure_ascii=False)
    os.replace(tmp, file_path)


def _file_stats_and_hash(full_path: str) -> tuple:
    st = os.stat(full_path)
    return _sha256_file(full_path), st.st_mtime_ns, st.st_size


def _check_file_changed(full_path: str, prev, hinted: bool) -> tuple:
    st = os.stat(full_path)
    if prev is not None and not hinted and prev.get("mtimeNs") == st.st_mtime_ns and prev.get("size") == st.st_size:
        return False, prev["fileHash"], st.st_mtime_ns, st.st_size, False
    file_hash = _sha256_file(full_path)
    if prev is not None and prev.get("fileHash") == file_hash:
        meta_updated = prev.get("mtimeNs") != st.st_mtime_ns or prev.get("size") != st.st_size
        return False, file_hash, st.st_mtime_ns, st.st_size, meta_updated
    return True, file_hash, st.st_mtime_ns, st.st_size, True


def _run_full_and_cache(root: str, sarif_file, selected, config: Config, cache_file: str, cfg_fp: str) -> tuple:
    include, exclude = config.scope()
    project = Project(root)
    discovered = project.discover(include, exclude)
    project.load(include, exclude)
    extracted = extract_cached_modules(project, selected, config)
    result = assemble_result(extracted, list(project.notes), root, sarif_file, selected, config)

    entries = {}
    for mod in extracted:
        item = discovered["by_rel"].get(mod["path"])
        if item is None:
            continue
        file_hash, mtime_ns, size = _file_stats_and_hash(item["full"])
        entries[mod["path"]] = {"fileHash": file_hash, "mtimeNs": mtime_ns, "size": size, "module": mod}
    try:
        _save_cache(cache_file, {"formatVersion": CACHE_FORMAT_VERSION, "analyzerVersion": VERSION, "configFingerprint": cfg_fp, "entries": entries})
    except OSError:
        pass
    return result


def analyze_with_cache(root: str, sarif_file, selected, config: Config, cache_dir: str, changed_hint: set) -> tuple:
    """Incremental analysis using `--cache` and optional `--changed` hint (D-071)."""
    include, exclude = config.scope()
    probe = Project(root)
    discovered = probe.discover(include, exclude)
    cfg_fp = _config_fingerprint(root, config, selected)
    cache_file = _cache_file_path(cache_dir, root)
    cached = _load_cache(cache_file)

    if cached is None or cached.get("configFingerprint") != cfg_fp:
        return _run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp)

    old_entries = cached["entries"]
    by_rel = discovered["by_rel"]
    deleted_rels = {rel for rel in old_entries if rel not in by_rel}
    changed_rels = set()
    fresh_meta = {}
    any_meta_updated = False

    for item in discovered["files"]:
        rel = item["rel"]
        prev = old_entries.get(rel)
        changed, file_hash, mtime_ns, size, meta_updated = _check_file_changed(item["full"], prev, rel in changed_hint)
        fresh_meta[rel] = (file_hash, mtime_ns, size)
        if meta_updated:
            any_meta_updated = True
        if changed or prev is None or prev["module"]["id"] != item["module_id"]:
            changed_rels.add(rel)

    # 1. Exact cache hit: zero content or file-set changes.
    if not changed_rels and not deleted_rels:
        ordered_modules = [old_entries[item["rel"]]["module"] for item in discovered["files"]]
        if any_meta_updated:
            for item in discovered["files"]:
                rel = item["rel"]
                _, mtime_ns, size = fresh_meta[rel]
                old_entries[rel]["mtimeNs"] = mtime_ns
                old_entries[rel]["size"] = size
            try:
                _save_cache(cache_file, cached)
            except OSError:
                pass
        return assemble_result(ordered_modules, [], root, sarif_file, selected, config)

    # 2. Fallback when a deleted file defined a protocol (affects `satisfies`).
    for rel in deleted_rels:
        if old_entries[rel]["module"].get("has_protocol"):
            return _run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp)

    # 3. Reverse-dependency BFS over cached edges.
    rel_by_mod = {}
    rel_by_unit = {}
    for rel, entry in old_entries.items():
        mod = entry["module"]
        rel_by_mod[mod["id"]] = rel
        for t in mod["type_meta"]:
            rel_by_unit[t["id"]] = rel
        for fn in mod["free_fn_meta"]:
            rel_by_unit[fn["id"]] = rel

    reverse_deps: dict = {}
    for rel, entry in old_entries.items():
        for e in entry["module"]["edges"]:
            if e["external"]:
                continue
            target_rel = rel_by_mod.get(e["to"]) if e["kind"] == "import" else rel_by_unit.get(e["to"])
            if target_rel and target_rel != rel:
                reverse_deps.setdefault(target_rel, set()).add(rel)

    dirty_rels = set(changed_rels)
    queue = list(changed_rels | deleted_rels)
    visited = set(queue)
    while queue:
        current = queue.pop(0)
        for dependent in reverse_deps.get(current, ()):
            if dependent in visited:
                continue
            visited.add(dependent)
            if dependent in by_rel:
                dirty_rels.add(dependent)
                queue.append(dependent)

    if len(discovered["files"]) > 4 and len(dirty_rels) >= math.ceil(len(discovered["files"]) * 0.75):
        return _run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp)

    # 4. Partial load & extraction for dirty_rels; only pull untouched protocol files when a dirty module actually has a class needing `satisfies`.
    fresh_by_rel = {}
    if dirty_rels:
        dirty_mod_ids = {by_rel[rel]["module_id"] for rel in dirty_rels}
        sub = Project(root)
        sub.load_subset(discovered, dirty_rels, set())
        needs_protocols = any(
            m.id in dirty_mod_ids and any(t.kind == "class" and not t.type_parameters for t in m.types)
            for m in sub.modules
        )
        if needs_protocols:
            loaded_rels = {f.path for f in sub.files}
            extra_protocol_rels = {
                rel for rel, entry in old_entries.items()
                if rel not in loaded_rels and rel in by_rel and entry["module"].get("has_protocol")
            }
            if extra_protocol_rels:
                sub = Project(root)
                sub.load_subset(discovered, dirty_rels, extra_protocol_rels)
        extracted = extract_cached_modules(sub, selected, config, only_module_ids=dirty_mod_ids)
        for mod in extracted:
            fresh_by_rel[mod["path"]] = mod

        # If any protocol changed or was added, untouched classes might change `satisfies` -> clean fallback.
        has_untouched_class = any(
            item["rel"] not in dirty_rels and old_entries.get(item["rel"], {}).get("module", {}).get("has_class_without_type_params")
            for item in discovered["files"]
        )
        for mod in extracted:
            prev_mod = old_entries.get(mod["path"], {}).get("module")
            proto_changed = (
                (prev_mod is None and mod["has_protocol"])
                or (prev_mod is not None and (prev_mod.get("has_protocol") != mod["has_protocol"] or prev_mod.get("protocol_hash") != mod["protocol_hash"]))
            )
            if proto_changed and has_untouched_class:
                return _run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp)

    # 5. Merge and run shared global assembly.
    next_entries = {}
    ordered_modules = []
    for item in discovered["files"]:
        rel = item["rel"]
        file_hash, mtime_ns, size = fresh_meta[rel]
        mod = fresh_by_rel.get(rel) or (old_entries[rel]["module"] if rel in old_entries else None)
        if mod is None:
            return _run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp)
        ordered_modules.append(mod)
        next_entries[rel] = {"fileHash": file_hash, "mtimeNs": mtime_ns, "size": size, "module": mod}

    result = assemble_result(ordered_modules, [], root, sarif_file, selected, config)
    try:
        _save_cache(cache_file, {"formatVersion": CACHE_FORMAT_VERSION, "analyzerVersion": VERSION, "configFingerprint": cfg_fp, "entries": next_entries})
    except OSError:
        pass
    return result
