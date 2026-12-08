"""The manifest, facts and SARIF of one run."""
from __future__ import annotations

import hashlib
import json
import math
import os
from types import SimpleNamespace

from .config import Config, spec_rules
from .coverage import Coverage
from .estimate import self_calls, time_estimates
from .graph import Edge, build_graphs, build_graphs_from_summary, collect_edges, components
from .metrics import (
    allocation_depth, atfd, cyclomatic, dit, halstead_volume, hof_order, is_instance_method, lambda_nesting, lcom4, line_span, maintainability_index,
    max_nesting, member_use, most_used_foreign, parameter_count, round_to, space_degree, tcc, tested_types, wmc,
)
from .paradigms import active_paradigms, collect_evidence, pure_functions
from .project import Place
from .rules import DETECTORS, GLOBAL_RULES, SUPPORTED, Finding, Run, fingerprint, member_count, normalize_file_tokens, sort_findings
from .structure import members, parameters, return_type_name, satisfies
from .suppress import Directives
from .text import Text

NAME = "nomos-python"
VERSION = "0.1.0"
FACTS_VERSION = "1.3.0"
MANIFEST_VERSION = "1.3.0"
LANGUAGE = "python"


def manifest() -> dict:
    by_id = {r["id"]: r for r in spec_rules()}
    return {
        "name": NAME,
        "language": LANGUAGE,
        "version": VERSION,
        "schemaVersion": MANIFEST_VERSION,
        "paradigms": ["concurrency", "functional", "oop", "structural"],
        "files": ["**/*.py"],
        "capabilities": {"semantic": False, "supportedRules": SUPPORTED, "partialAnalysis": False, "sarif": True, "incremental": True},
        "rules": [{"id": i, "category": by_id[i]["category"], "paradigms": sorted(by_id[i]["paradigms"]), "title": by_id[i]["title"]} for i in SUPPORTED],
    }


def _not_applicable(paradigm: str) -> str:
    return {
        "oop": "OOP rule not applicable: module has no classes",
        "functional": "Functional rule not applicable: module shows no functional style",
        "structural": "Structural rule not applicable: module has no free functions or branching",
        "concurrency": "Concurrency rule not applicable: module shows no concurrency primitives",
    }.get(paradigm, f"Rule for paradigm '{paradigm}' not applicable: no evidence of it in the module")


def _level(severity: str) -> str:
    return "error" if severity == "critical" else "note" if severity == "info" else "warning"


def _score(config: Config, loc: int, findings: list, categories: list) -> dict:
    weight = lambda c: config.category_weights.get(c, 1)  # noqa: E731
    total_weight = sum(weight(c) for c in categories)
    kloc = max(loc / 1000, config.min_kloc)
    total = 0.0
    result = []
    for category in categories:
        penalty = 0.0
        own = 0
        for f in findings:
            if f.category != category:
                continue
            own += 1
            penalty += config.severity_penalties.get(f.severity, 0) * config.confidence_factors.get(f.confidence, 0)
        value = 100 * math.exp(-penalty / kloc / config.decay_per_kloc)
        share = weight(category) / total_weight if total_weight > 0 else 0
        total += value * share
        result.append({"category": category, "score": round_to(value, 1), "weight": round_to(share, 3), "penalty": round_to(penalty, 2), "findingCount": own})
    return {"score": total, "categories": result, "explanation": [f"Weighted mean over {len(categories)} categories, normalized by {kloc:.3f} KLOC."]}


def _number(value):
    """Integers stay integers in JSON; whole floats are written as integers, like JavaScript writes them."""
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def _clean(value):
    if isinstance(value, dict):
        return {k: _clean(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_clean(v) for v in value]
    if isinstance(value, float):
        return _number(value)
    return value


def _serialize_edge(e: Edge) -> dict:
    return {
        "source": e.source, "to": e.to, "kind": e.kind, "external": e.external, "stdlib": e.stdlib,
        "to_type": e.to_type, "type_only": e.type_only, "place": e.place.as_dict(),
    }


def _deserialize_edge(d: dict) -> Edge:
    pl = d["place"]
    return Edge(
        d["source"], d["to"], d["kind"], d["external"], d["stdlib"], d["to_type"], d["type_only"],
        Place(pl["file"], pl["startLine"], pl["startColumn"], pl["endLine"], pl["endColumn"]),
    )


def _serialize_finding(f: Finding) -> dict:
    return {
        "rule": f.rule, "severity": f.severity, "confidence": f.confidence, "category": f.category,
        "place": f.place.as_dict(), "message": f.message, "explanation": f.explanation,
        "module": f.module, "entity": f.entity, "measured": f.measured,
        "message_text": {"template": f.message_text.template, "args": list(f.message_text.args)},
        "explanation_text": {"template": f.explanation_text.template, "args": list(f.explanation_text.args)},
    }


def _deserialize_finding(d: dict) -> Finding:
    pl = d["place"]
    mt = d["message_text"]
    et = d["explanation_text"]
    return Finding(
        d["rule"], d["severity"], d["confidence"], d["category"],
        Place(pl["file"], pl["startLine"], pl["startColumn"], pl["endLine"], pl["endColumn"]),
        d["message"], d["explanation"], d["module"], d["entity"],
        Text(mt["template"], tuple(mt["args"])),
        Text(et["template"], tuple(et["args"])),
        d.get("measured"),
    )


def _protocol_info(m) -> tuple:
    protocols = [t for t in m.types if t.kind == "protocol" and not t.type_parameters]
    if not protocols:
        return False, ""
    h = hashlib.sha256()
    for t in protocols:
        wanted = sorted({x.name for x in t.members} | {x.name for x in t.methods})
        h.update(f"{t.id}:{'|'.join(wanted)}\0".encode("utf-8"))
    return True, h.hexdigest()


def extract_cached_modules(p, selected, config: Config, only_module_ids=None) -> list:
    """Extracts serializable per-module data and local (non-global) findings for incremental caching (D-071)."""
    edges = collect_edges(p)
    graphs = build_graphs(p, edges)
    estimates = time_estimates(p)
    run = Run(p, config, edges, graphs, estimates, only_modules=only_module_ids)
    pure = pure_functions(p)
    enabled = config.enabled_paradigms()

    evidence, shown = {}, {}
    for m in p.modules:
        if only_module_ids is not None and m.id not in only_module_ids:
            continue
        evidence[m.id] = collect_evidence(p, m, pure)
        shown[m.id] = active_paradigms(evidence[m.id])
        run.active[m.id] = {x for x in shown[m.id] if x in enabled}

    rules = spec_rules()
    supported = set(SUPPORTED)
    outside = config.outside_practices()
    for rule in rules:
        rid = rule["id"]
        if rid not in supported or rid in GLOBAL_RULES:
            continue
        explicit = (config.rules.get(rid) or {}).get("enabled")
        by_config = explicit is False or (selected is not None and rid not in selected)
        practice_message = outside.get(rid) if outside is not None and explicit is None else None
        any_enabled = not rule["paradigms"] or any(x in enabled for x in rule["paradigms"])
        if by_config or practice_message or not any_enabled:
            continue
        run.rule = rule
        run.ran[rid] = rule
        DETECTORS[rid](run)

    edges_by_module: dict = {}
    for e in edges:
        mod_id = e.source if e.kind == "import" else (graphs.module_of[e.source].id if e.source in graphs.module_of else None)
        if not mod_id:
            continue
        if only_module_ids is not None and mod_id not in only_module_ids:
            continue
        edges_by_module.setdefault(mod_id, []).append(_serialize_edge(e))

    findings_by_file: dict = {}
    for f in run.findings:
        findings_by_file.setdefault(f.place.file, []).append(_serialize_finding(f))

    all_types = p.all_types()
    result = []
    for m in p.modules:
        if only_module_ids is not None and m.id not in only_module_ids:
            continue
        has_proto, proto_hash = _protocol_info(m)
        mod_types = []
        for t in m.types:
            metrics = {"lines": line_span(t.place), "memberCount": member_count(t),
                       "methodCount": len([x for x in t.methods if x.kind in ("method", "constructor")]), "blastRadius": 0}
            if t.kind == "class":
                metrics.update({"dit": dit(p, t), "cbo": run.cbo(t), "lcom4": lcom4(p, t), "wmc": wmc(t), "atfd": atfd(p, t), "tcc": tcc(p, t)})
            entry = {"id": t.id, "name": t.name, "module": t.module.id, "kind": t.kind, "isAbstract": t.is_abstract, "location": t.place.as_dict()}
            if t.type_parameters:
                entry["typeParameters"] = t.type_parameters
            own_members = members(p, t)
            if own_members:
                entry["members"] = own_members
            implicit = satisfies(p, t, all_types)
            if implicit:
                entry["satisfies"] = implicit
            entry["metrics"] = metrics
            mod_types.append(entry)

        mod_functions = []
        all_mod_fns = list(m.functions) + [method for t in m.types for method in t.methods]
        for f in all_mod_fns:
            metrics = {
                "cyclomatic": cyclomatic(f), "maxNesting": max_nesting(f), "parameterCount": parameter_count(f), "lines": line_span(f.place),
                "hofOrder": hof_order(p, f), "lambdaNesting": lambda_nesting(f), "typeTests": len(tested_types(p, f)), "blastRadius": 0,
                "timeDegree": None, "timeLogFactor": None, "timeExponential": None, "spaceDegree": None, "allocationDepth": None, "foreignMembers": None,
                "ownMembers": None, "halsteadVolume": None, "maintainabilityIndex": None,
            }
            volume = halstead_volume(f)
            if volume is not None:
                metrics["halsteadVolume"] = round_to(volume, 4)
                metrics["maintainabilityIndex"] = round_to(maintainability_index(f), 4)
            growth = estimates.get(f.id)
            if growth is not None:
                metrics["timeExponential"] = 1 if growth.exponential else 0
                if not growth.exponential:
                    metrics["timeDegree"] = growth.degree
                    metrics["timeLogFactor"] = growth.log
                metrics["spaceDegree"] = space_degree(p, f, len(self_calls(p, f)))
                metrics["allocationDepth"] = allocation_depth(p, f)
            if is_instance_method(f):
                metrics["foreignMembers"] = len(most_used_foreign(p, f)[1])
                metrics["ownMembers"] = len(member_use(p, f)[0])
            entry = {"id": f.id, "name": f.name, "module": f.module.id}
            if f.owner:
                entry["type"] = f.owner.id
            entry["kind"] = f.kind
            entry["visibility"] = f.visibility
            entry["location"] = f.place.as_dict()
            entry["parameters"] = parameters(f)
            ret = return_type_name(f)
            if ret:
                entry["returnTypeName"] = ret
            if f.is_static:
                entry["isStatic"] = True
            if f.is_abstract:
                entry["isAbstract"] = True
            entry["metrics"] = metrics
            mod_functions.append(entry)

        result.append({
            "path": m.file.path,
            "id": m.id,
            "name": m.name,
            "lines": m.file.lines,
            "loc": m.file.loc,
            "broken": m.file.broken,
            "directives": m.file.directives.to_json(),
            "normalized_tokens": [[text, line] for text, line in normalize_file_tokens(m.file)],
            "has_protocol": has_proto,
            "protocol_hash": proto_hash,
            "has_class_without_type_params": any(t.kind == "class" and not t.type_parameters for t in m.types),
            "type_meta": [{"id": t.id, "name": t.name, "isAbstract": t.is_abstract, "place": t.place.as_dict()} for t in m.types],
            "free_fn_meta": [{"id": f.id, "place": f.place.as_dict()} for f in m.functions],
            "types": mod_types,
            "functions": mod_functions,
            "edges": edges_by_module.get(m.id, []),
            "evidence": evidence[m.id],
            "active_paradigms": shown[m.id],
            "local_findings": findings_by_file.get(m.file.path, []),
        })
    return result


def assemble_result(ordered_modules: list, notes: list, root: str, sarif_file, selected, config: Config) -> tuple:
    """Builds final deterministic facts & SARIF from complete ordered cached modules (shared by clean and incremental runs)."""
    enabled = config.enabled_paradigms()
    coverage = None
    report = ((config.rules.get("MNT004") or {}).get("threshold") or {}).get("report")
    if isinstance(report, str) and report:
        try:
            coverage = Coverage.load(os.path.join(root, report))
        except OSError:
            coverage = None

    all_edges = [_deserialize_edge(e) for m in ordered_modules for e in m["edges"]]
    synth_modules = []
    synth_files = []
    synth_types = {}
    synth_functions = {}
    directives_by_file = {}
    module_id_by_file = {}
    for m in ordered_modules:
        file_obj = SimpleNamespace(
            path=m["path"], lines=m["lines"], loc=m["loc"],
            normalized_tokens=[(t[0], t[1]) for t in m["normalized_tokens"]],
        )
        mod_obj = SimpleNamespace(id=m["id"], name=m["name"], file=file_obj, types=[], functions=[])
        for tm in m["type_meta"]:
            pl = tm["place"]
            t_obj = SimpleNamespace(
                id=tm["id"], name=tm["name"], is_abstract=tm["isAbstract"],
                place=Place(pl["file"], pl["startLine"], pl["startColumn"], pl["endLine"], pl["endColumn"]),
                module=mod_obj,
            )
            mod_obj.types.append(t_obj)
            synth_types[tm["id"]] = t_obj
        for fm in m["free_fn_meta"]:
            pl = fm["place"]
            f_obj = SimpleNamespace(
                id=fm["id"],
                place=Place(pl["file"], pl["startLine"], pl["startColumn"], pl["endLine"], pl["endColumn"]),
                module=mod_obj,
            )
            mod_obj.functions.append(f_obj)
            synth_functions[fm["id"]] = f_obj
        synth_modules.append(mod_obj)
        synth_files.append(file_obj)
        directives_by_file[m["path"]] = Directives.from_json(m["directives"])
        module_id_by_file[m["path"]] = m["id"]

    synth_project = SimpleNamespace(
        modules=synth_modules,
        files=synth_files,
        types=synth_types,
        functions=synth_functions,
        all_types=lambda: [synth_types[k] for k in sorted(synth_types)],
    )
    summary = [(m.id, m, [u.id for u in m.types] + [f.id for f in m.functions]) for m in synth_modules]
    graphs = build_graphs_from_summary(summary, all_edges)

    run = Run(synth_project, config, all_edges, graphs, {})
    run.coverage = coverage
    for m in ordered_modules:
        run.active[m["id"]] = {x for x in m["active_paradigms"] if x in enabled}
        for fd in m["local_findings"]:
            run.findings.append(_deserialize_finding(fd))

    rules = spec_rules()
    supported = set(SUPPORTED)
    outside = config.outside_practices()
    skips = []
    categories = set()
    inputs = {"layer-config": bool(config.layers), "coverage-report": run.coverage is not None}
    for rule in rules:
        rid = rule["id"]
        if rid not in supported:
            if "." not in rid:
                skips.append({"ruleId": rid, "reason": "not-supported", "message": "Python has no goto" if rid == "STR001" else "Rule is not implemented for Python"})
            continue
        explicit = (config.rules.get(rid) or {}).get("enabled")
        by_config = explicit is False or (selected is not None and rid not in selected)
        practice_message = outside.get(rid) if outside is not None and explicit is None else None
        any_enabled = not rule["paradigms"] or any(x in enabled for x in rule["paradigms"])
        if not any_enabled:
            skips.append({"ruleId": rid, "reason": "disabled-by-config",
                          "message": f"Rule needs paradigm {' or '.join(sorted(rule['paradigms']))}, which is off for this language; 'paradigms' in nomos.json selects them"})
        elif by_config:
            skips.append({"ruleId": rid, "reason": "disabled-by-config", "message": "Rule is off by nomos.json or by --rules"})
        elif practice_message:
            skips.append({"ruleId": rid, "reason": "disabled-by-config", "message": practice_message})
        if by_config or practice_message or not any_enabled:
            continue
        run.rule = rule
        run.ran[rid] = rule
        categories.add(rule["category"])
        if rid in GLOBAL_RULES:
            DETECTORS[rid](run)
        for needed in rule.get("requires") or []:
            if not inputs.get(needed):
                skips.append({"ruleId": rid, "reason": "missing-input", "message": f"Rule not applied: no {needed} in the configuration"})
    for rule in rules:
        if rule["id"] not in supported or not rule["paradigms"]:
            continue
        ran = rule["id"] in run.ran
        for m in ordered_modules:
            own = m["active_paradigms"]
            applies = any(x in own for x in rule["paradigms"])
            active = any(x in own and x in enabled for x in rule["paradigms"])
            if not applies:
                skips.append({"ruleId": rule["id"], "module": m["id"], "reason": "paradigm-not-detected", "message": _not_applicable(rule["paradigms"][0])})
            elif ran and not active:
                skips.append({"ruleId": rule["id"], "module": m["id"], "reason": "disabled-by-config",
                              "message": "Rule not applied: every paradigm the module shows for it is off for this language"})
    skips.sort(key=lambda s: (s["ruleId"], s.get("module", ""), s["reason"]))

    ordered = sort_findings(run.findings)
    findings = [f for f in ordered if not (f.place.file in directives_by_file and directives_by_file[f.place.file].covers(f.rule, f.place.startLine))]
    suppressed = len(ordered) - len(findings)
    for f in findings:
        if not f.module and f.place.file in module_id_by_file:
            f.module = module_id_by_file[f.place.file]
    category_list = sorted(categories)

    diagnostics = list(notes)
    partial = False
    files = []
    for m in ordered_modules:
        entry = {"path": m["path"], "lines": m["lines"], "loc": m["loc"]}
        if run.coverage is not None:
            percent = run.coverage.percent(m["path"])
            if percent is not None:
                entry["coverage"] = percent
        entry["module"] = m["id"]
        entry["parsed"] = not m["broken"]
        if m["broken"]:
            partial = True
            diagnostics.append({"level": "warning", "message": "Syntax errors: declarations in this file may be missing from the facts.", "file": m["path"], "code": "syntax-error"})
        files.append(entry)
    if suppressed > 0:
        diagnostics.append({"level": "info", "message": f"{suppressed} finding(s) suppressed by directives.", "code": "suppressed"})
    if not ordered_modules:
        diagnostics.append({"level": "info", "message": "No Python files under the root outside dependency, build and virtual environment folders.", "code": "no-files"})

    total = 0.0
    total_loc = 0
    modules = []
    for idx, m in enumerate(ordered_modules):
        loc = m["loc"]
        own = [f for f in findings if f.module == m["id"]]
        health = _score(config, loc, own, category_list)
        total += health["score"] * loc
        total_loc += loc
        modules.append({
            "id": m["id"], "name": m["name"], "files": [m["path"]], "loc": loc, "metrics": run.martin(synth_modules[idx]),
            "paradigmEvidence": m["evidence"], "activeParadigms": m["active_paradigms"], "health": {**health, "score": round_to(health["score"], 1)},
        })
    project_score = total / total_loc if total_loc > 0 else 100
    project_categories = [_score(config, max(total_loc, 1), [f for f in findings if f.category == c], [c])["categories"][0] for c in category_list]

    types = []
    for entry in sorted((t for m in ordered_modules for t in m["types"]), key=lambda x: x["id"]):
        metrics = dict(entry["metrics"])
        metrics["blastRadius"] = graphs.radius.get(entry["id"], 0)
        types.append({**entry, "metrics": metrics})

    functions = []
    for entry in sorted((fn for m in ordered_modules for fn in m["functions"]), key=lambda x: x["id"]):
        unit = entry.get("type") or entry["id"]
        metrics = dict(entry["metrics"])
        metrics["blastRadius"] = graphs.radius.get(unit, 0)
        functions.append({**entry, "metrics": metrics})

    merged = {}
    for e in all_edges:
        phase = "type-only" if e.type_only else "runtime"
        key = (e.source, e.to, e.kind, phase)
        if key in merged:
            merged[key]["count"] += 1
        else:
            merged[key] = {"from": e.source, "to": e.to, "kind": e.kind, "phase": phase, "external": e.external, "stdlib": e.stdlib, "count": 1,
                           "location": e.place.as_dict()}
    dependencies = [merged[k] for k in sorted(merged, key=lambda k: "\0".join(k))]
    cycles = [{"level": "type", "members": c} for c in components(graphs.runtime_units)] + [{"level": "module", "members": c} for c in components(graphs.runtime_modules)]

    document = {
        "schemaVersion": FACTS_VERSION,
        "analyzer": {"name": NAME, "version": VERSION, "language": LANGUAGE, "semantic": False},
        "files": files, "modules": modules, "types": types, "functions": functions, "dependencies": dependencies, "cycles": cycles,
        "health": {"score": round_to(project_score, 1), "categories": project_categories,
                   "explanation": [f"Mean of {len(modules)} module score(s), weighted by lines of code ({total_loc} total)."]},
        "skippedRules": skips,
        "diagnostics": diagnostics,
    }
    if sarif_file:
        with open(sarif_file, "w", encoding="utf-8", newline="\n") as out:
            out.write(_sarif(findings))
        document["checks"] = {"sarifFile": sarif_file, "resultCount": len(findings)}
    return json.dumps(_clean(document), indent=2, ensure_ascii=False) + "\n", partial


def analyze(p, root: str, sarif_file, selected, config: Config) -> tuple:
    return assemble_result(extract_cached_modules(p, selected, config), list(p.notes), root, sarif_file, selected, config)


def _key_of(rule, template: str):
    keys = sorted(k for k, m in ((rule or {}).get("messages") or {}).items() if m["text"] == template)
    return keys[0] if keys else None


def _sarif(findings: list) -> str:
    by_id = {r["id"]: r for r in spec_rules()}
    ids = sorted(SUPPORTED)
    index = {rid: i for i, rid in enumerate(ids)}
    rules = []
    for rid in ids:
        rule = by_id[rid]
        entry = {"id": rid, "name": rule["title"], "shortDescription": {"text": rule["description"]}, "fullDescription": {"text": rule["rationale"]},
                 "defaultConfiguration": {"level": _level(rule["severity"])}, "properties": {"category": rule["category"], "paradigms": sorted(rule["paradigms"])}}
        if rule.get("messages"):
            entry["messageStrings"] = {k: {"text": rule["messages"][k]["text"]} for k in sorted(rule["messages"])}
        rules.append(entry)
    results = []
    for f in findings:
        rule = by_id.get(f.rule)
        properties = {"severity": f.severity, "confidence": f.confidence, "explanation": f.explanation}
        if f.module:
            properties["module"] = f.module
        if f.entity:
            properties["entity"] = f.entity
        if f.measured:
            properties["measured"] = f.measured
        explanation_key = _key_of(rule, f.explanation_text.template)
        if explanation_key:
            properties["explanationMessage"] = {"id": explanation_key, "arguments": list(f.explanation_text.args)}
        message = {"text": f.message}
        message_key = _key_of(rule, f.message_text.template)
        if message_key:
            message["id"] = message_key
            message["arguments"] = list(f.message_text.args)
        place = f.place
        results.append({
            "ruleId": f.rule, "ruleIndex": index[f.rule], "level": _level(f.severity), "message": message,
            "locations": [{"physicalLocation": {"artifactLocation": {"uri": place.file},
                                                "region": {"startLine": place.startLine, "startColumn": place.startColumn, "endLine": place.endLine, "endColumn": place.endColumn}}}],
            "partialFingerprints": {"nomos/v1": fingerprint(f)},
            "properties": properties,
        })
    document = {"$schema": "https://json.schemastore.org/sarif-2.1.0.json", "version": "2.1.0",
                "runs": [{"tool": {"driver": {"name": NAME, "version": VERSION, "semanticVersion": VERSION, "rules": rules}}, "results": results}]}
    return json.dumps(_clean(document), indent=2, ensure_ascii=False) + "\n"
