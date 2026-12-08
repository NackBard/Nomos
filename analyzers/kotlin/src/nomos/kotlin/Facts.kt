package nomos.kotlin

import java.nio.file.Files
import java.nio.file.Path

/** The manifest, facts and SARIF of one run. */
object Facts {
    const val NAME = "nomos-kotlin"
    const val VERSION = "0.1.0"
    const val FACTS_VERSION = "1.3.0"
    const val MANIFEST_VERSION = "1.3.0"

    fun rulesById(): Map<String, Map<String, Any?>> = Config.specRules().associateBy { it["id"] as String }

    fun sortedParadigms(rule: Map<String, Any?>): List<String> = Config.strings(rule["paradigms"]).sorted()

    fun manifest(): Map<String, Any?> {
        val byId = rulesById()
        val rules = Rules.SUPPORTED.map { id ->
            val r = byId.getValue(id)
            Json.of("id" to id, "category" to r["category"], "paradigms" to sortedParadigms(r), "title" to r["title"])
        }
        return Json.of(
            "name" to NAME, "language" to Config.LANGUAGE, "version" to VERSION, "schemaVersion" to MANIFEST_VERSION,
            "paradigms" to listOf("concurrency", "functional", "oop", "structural"),
            "files" to listOf("**/*.kt"),
            // No type checker runs: names are resolved over the project's declarations (D-059).
            "capabilities" to Json.of("semantic" to false, "supportedRules" to Rules.SUPPORTED, "partialAnalysis" to false, "sarif" to true, "incremental" to true),
            "rules" to rules)
    }

    private fun notApplicable(paradigm: String) = when (paradigm) {
        "oop" -> "OOP rule not applicable: module has no classes"
        "functional" -> "Functional rule not applicable: module shows no functional style"
        "structural" -> "Structural rule not applicable: module has no free functions or branching"
        "concurrency" -> "Concurrency rule not applicable: module shows no concurrency primitives"
        else -> "Rule for paradigm '$paradigm' not applicable: no evidence of it in the module"
    }

    private fun level(severity: String) = when (severity) {
        "critical" -> "error"
        "info" -> "note"
        else -> "warning"
    }

    private fun weight(config: Config, category: String): Double = (config.categoryWeights[category] as? Number)?.toDouble() ?: 1.0

    private fun score(config: Config, loc: Int, findings: List<Finding>, categories: List<String>): LinkedHashMap<String, Any?> {
        val totalWeight = categories.sumOf { weight(config, it) }
        val kloc = maxOf(loc / 1000.0, config.minKloc)
        var total = 0.0
        val result = ArrayList<Any?>()
        for (category in categories) {
            var penalty = 0.0
            var own = 0
            for (f in findings) {
                if (f.category != category) continue
                own++
                penalty += (config.severityPenalties[f.severity] ?: 0.0) * (config.confidenceFactors[f.confidence] ?: 0.0)
            }
            val value = 100 * Math.exp(-penalty / kloc / config.decayPerKloc)
            val share = if (totalWeight > 0) weight(config, category) / totalWeight else 0.0
            total += value * share
            result.add(Json.of("category" to category, "score" to Text.round(value, 1), "weight" to Text.round(share, 3), "penalty" to Text.round(penalty, 2), "findingCount" to own))
        }
        return Json.of("score" to total, "categories" to result,
            "explanation" to listOf("Weighted mean over ${categories.size} categories, normalized by ${String.format(java.util.Locale.ROOT, "%.3f", kloc)} KLOC."))
    }

    class Result(val facts: String, val partial: Boolean)

    class ExtractedState {
        val files = LinkedHashMap<String, LinkedHashMap<String, Any?>>()
        val modules = LinkedHashMap<String, LinkedHashMap<String, Any?>>()
    }

    private fun skip(rule: String, module: String?, reason: String, message: String): Map<String, Any?> {
        val s = Json.of("ruleId" to rule)
        if (module != null) s["module"] = module
        s["reason"] = reason
        s["message"] = message
        return s
    }

    private fun placeFromJson(m: Map<String, Any?>): Place = Place(
        m["file"] as String,
        (m["startLine"] as Number).toInt(),
        (m["startColumn"] as Number).toInt(),
        (m["endLine"] as Number).toInt(),
        (m["endColumn"] as Number).toInt(),
    )

    private fun edgeToJson(e: Edge): Map<String, Any?> = Json.of(
        "from" to e.from, "to" to e.to, "kind" to e.kind, "external" to e.external, "stdlib" to e.stdlib, "toType" to e.toType, "place" to e.place.json(),
    )

    private fun edgeFromJson(m: Map<String, Any?>): Edge = Edge(
        m["from"] as String, m["to"] as String, m["kind"] as String,
        m["external"] == true, m["stdlib"] == true, m["toType"] == true,
        placeFromJson(Json.obj(m["place"])),
    )

    private fun findingToJson(f: Finding): Map<String, Any?> {
        val m = Json.of(
            "rule" to f.rule, "severity" to f.severity, "confidence" to f.confidence, "category" to f.category,
            "place" to f.place.json(), "message" to f.message, "explanation" to f.explanation, "module" to f.module, "entity" to f.entity,
            "messageText" to Json.of("template" to f.messageText.template, "args" to f.messageText.args),
            "explanationText" to Json.of("template" to f.explanationText.template, "args" to f.explanationText.args),
        )
        if (f.measured != null) m["measured"] = f.measured
        return m
    }

    private fun findingFromJson(m: Map<String, Any?>): Finding {
        val mt = Json.obj(m["messageText"])
        val et = Json.obj(m["explanationText"])
        val measured = if (m["measured"] is Map<*, *>) Json.obj(m["measured"]) else null
        return Finding(
            m["rule"] as String, m["severity"] as String, m["confidence"] as String, m["category"] as String,
            placeFromJson(Json.obj(m["place"])), m["message"] as String, m["explanation"] as String,
            m["module"] as String, m["entity"] as String,
            Text(mt["template"] as String, Config.strings(mt["args"])),
            Text(et["template"] as String, Config.strings(et["args"])),
            measured,
        )
    }

    /** Extracts serializable per-file and per-module state plus local (non-global) findings for incremental caching (D-071). */
    fun extractCachedState(p: Project, selected: Set<String>?, config: Config, onlyModules: Set<String>? = null): ExtractedState {
        val edges = Graphing.collect(p)
        val graphs = Graphing.build(p, edges)
        val estimates = Estimate.all(p)
        val run = Run(p, config, edges, graphs, estimates, onlyModules)
        val pure = Paradigms.pure(p)
        val enabled = config.enabledParadigms()

        val evidence = HashMap<String, List<Map<String, Any?>>>()
        val shown = HashMap<String, List<String>>()
        for (m in p.modules) {
            if (onlyModules != null && m.id !in onlyModules) continue
            evidence[m.id] = Paradigms.evidence(p, m, pure)
            shown[m.id] = Paradigms.active(evidence.getValue(m.id))
            run.active[m.id] = shown.getValue(m.id).filter { it in enabled }.toSortedSet()
        }

        val rules = Config.specRules()
        val supported = Rules.SUPPORTED.toSortedSet()
        val outside = config.outsidePractices()
        for (rule in rules) {
            val id = rule["id"] as String
            if (id !in supported || id in Rules.GLOBAL_RULES) continue
            val explicit = config.rule(id)["enabled"]
            val byConfig = explicit == false || (selected != null && id !in selected)
            val practiceMessage = if (outside != null && explicit == null) outside[id] else null
            val paradigms = Config.strings(rule["paradigms"])
            val anyEnabled = paradigms.isEmpty() || paradigms.any { it in enabled }
            if (byConfig || practiceMessage != null || !anyEnabled) continue
            run.rule = rule
            run.ran[id] = rule
            Rules.DETECTORS.getValue(id)(run)
        }

        val edgesByMod = HashMap<String, MutableList<Map<String, Any?>>>()
        for (e in edges) {
            val modId = if (e.kind == "import") e.from else graphs.moduleOf[e.from]?.id
            if (modId == null || (onlyModules != null && modId !in onlyModules)) continue
            edgesByMod.getOrPut(modId) { ArrayList() }.add(edgeToJson(e))
        }

        val modByFile = p.files.associate { it.path to it.module.id }
        val findingsByMod = HashMap<String, MutableList<Map<String, Any?>>>()
        for (f in run.findings) {
            val modId = f.module.ifEmpty { modByFile[f.place.file] ?: "" }
            if (modId.isEmpty() || (onlyModules != null && modId !in onlyModules)) continue
            findingsByMod.getOrPut(modId) { ArrayList() }.add(findingToJson(f))
        }

        val out = ExtractedState()
        for (f in p.files) {
            if (onlyModules != null && f.module.id !in onlyModules) continue
            out.files[f.path] = Json.of(
                "path" to f.path, "lines" to f.lines, "loc" to f.loc, "module" to f.module.id, "broken" to f.broken,
                "directives" to f.directives.toJson(), "normalizedTokens" to Rules.normalizeFileTokens(f),
            )
        }

        for (m in p.modules) {
            if (onlyModules != null && m.id !in onlyModules) continue
            val typeMeta = ArrayList<Map<String, Any?>>()
            val modTypes = ArrayList<Map<String, Any?>>()
            for (t in m.types) {
                typeMeta.add(Json.of("id" to t.id, "name" to t.name, "isAbstract" to t.isAbstract, "place" to t.place.json()))
                val metrics = Json.of("lines" to t.place.lines(), "memberCount" to Rules.memberCount(t), "methodCount" to Rules.methodCount(t), "blastRadius" to 0)
                if (t.isClassLike()) {
                    metrics["dit"] = Metrics.dit(t)
                    metrics["cbo"] = run.cbo(t)
                    metrics["lcom4"] = Metrics.lcom4(p, t)
                    metrics["wmc"] = Metrics.wmc(t)
                    metrics["atfd"] = Metrics.atfd(p, t)
                    metrics["tcc"] = Metrics.tcc(p, t)
                }
                val entry = Json.of("id" to t.id, "name" to t.name, "module" to t.module.id, "kind" to t.kind, "isAbstract" to t.isAbstract, "location" to t.place.json())
                if (t.typeParameters.isNotEmpty()) entry["typeParameters"] = t.typeParameters.toList()
                val members = Structure.members(p, t)
                if (members.isNotEmpty()) entry["members"] = members
                entry["metrics"] = metrics
                modTypes.add(entry)
            }

            val freeFnMeta = m.functions.map { f -> Json.of("id" to f.id, "name" to f.name, "place" to f.place.json()) }
            val modFunctions = ArrayList<Map<String, Any?>>()
            for (f in p.moduleFunctions(m)) {
                val metrics = linkedMapOf<String, Any?>(
                    "cyclomatic" to Metrics.cyclomatic(f), "maxNesting" to Metrics.maxNesting(f), "parameterCount" to Metrics.parameterCount(f), "lines" to f.place.lines(),
                    "hofOrder" to Metrics.hofOrder(p, f), "lambdaNesting" to Metrics.lambdaNesting(f), "typeTests" to Metrics.testedTypes(p, f).size, "blastRadius" to 0,
                )
                for (key in listOf("timeDegree", "timeLogFactor", "timeExponential", "spaceDegree", "allocationDepth", "foreignMembers", "ownMembers", "halsteadVolume",
                    "maintainabilityIndex")) metrics[key] = null
                if (f.hasBody) {
                    Metrics.halsteadVolume(f)?.let { volume ->
                        metrics["halsteadVolume"] = Text.round(volume, 4)
                        metrics["maintainabilityIndex"] = Metrics.maintainabilityIndex(f)?.let { Text.round(it, 4) }
                    }
                    estimates[f.id]?.let { growth ->
                        metrics["timeExponential"] = if (growth.exponential) 1 else 0
                        if (!growth.exponential) {
                            metrics["timeDegree"] = growth.degree
                            metrics["timeLogFactor"] = growth.log
                        }
                        metrics["spaceDegree"] = Metrics.spaceDegree(p, f, Estimate.selfCalls(p, f).size)
                        metrics["allocationDepth"] = Metrics.allocationDepth(p, f)
                    }
                }
                if (f.isInstanceMethod()) {
                    metrics["foreignMembers"] = Metrics.mostUsedForeign(p, f).second.size
                    metrics["ownMembers"] = Metrics.memberUse(p, f).own.size
                }
                val entry = Json.of("id" to f.id, "name" to f.name, "module" to f.module.id)
                f.owner?.let { entry["type"] = it.id }
                entry["kind"] = f.kind
                entry["visibility"] = f.visibility
                entry["location"] = f.place.json()
                entry["parameters"] = Structure.parameters(f)
                Structure.returnTypeName(f)?.let { entry["returnTypeName"] = it }
                if (f.isStatic) entry["isStatic"] = true
                if (f.isAbstract) entry["isAbstract"] = true
                entry["metrics"] = metrics
                modFunctions.add(entry)
            }

            out.modules[m.id] = Json.of(
                "id" to m.id, "files" to m.files.map { it.path }, "typeMeta" to typeMeta, "freeFnMeta" to freeFnMeta,
                "types" to modTypes, "functions" to modFunctions, "edges" to (edgesByMod[m.id] ?: emptyList<Any?>()),
                "evidence" to evidence[m.id], "activeParadigms" to shown[m.id], "localFindings" to (findingsByMod[m.id] ?: emptyList<Any?>()),
            )
        }
        return out
    }

    /** Shared deterministic assembly for both clean and incremental runs (D-071). */
    fun assembleResult(
        root: Path,
        orderedFiles: List<Map<String, Any?>>,
        orderedModules: List<Map<String, Any?>>,
        notes: List<Map<String, Any?>>,
        sarifFile: String?,
        selected: Set<String>?,
        config: Config,
    ): Result {
        val synth = Project(root)
        val byFile = HashMap<String, SourceFile>()
        for (cf in orderedFiles) {
            val sf = SourceFile(cf["path"] as String, "")
            sf.lines = (cf["lines"] as Number).toInt()
            sf.loc = (cf["loc"] as Number).toInt()
            sf.broken = cf["broken"] == true
            sf.directives = Directives.fromJson(Json.obj(cf["directives"]))
            sf.normalizedTokens = Json.array(cf["normalizedTokens"]).map { Json.array(it) }
            synth.files.add(sf)
            byFile[sf.path] = sf
        }

        val allEdges = ArrayList<Edge>()
        for (cm in orderedModules) {
            val m = Module(cm["id"] as String)
            for (rel in Config.strings(cm["files"])) {
                byFile[rel]?.let { sf ->
                    sf.module = m
                    m.files.add(sf)
                }
            }
            val fallbackFile = m.files.firstOrNull() ?: SourceFile("", "")
            for (item in Json.array(cm["typeMeta"])) {
                val tm = Json.obj(item)
                val pl = placeFromJson(Json.obj(tm["place"]))
                val t = TypeUnit(tm["id"] as String, tm["name"] as String, m, byFile[pl.file] ?: fallbackFile)
                t.isAbstract = tm["isAbstract"] == true
                t.place = pl
                m.types.add(t)
                synth.types[t.id] = t
            }
            for (item in Json.array(cm["freeFnMeta"])) {
                val fm = Json.obj(item)
                val pl = placeFromJson(Json.obj(fm["place"]))
                val fn = Fn(fm["name"] as String, null, m, byFile[pl.file] ?: fallbackFile)
                fn.id = fm["id"] as String
                fn.place = pl
                m.functions.add(fn)
                synth.functions[fn.id] = fn
            }
            synth.modules.add(m)
            synth.byId[m.id] = m
            for (eObj in Json.array(cm["edges"])) allEdges.add(edgeFromJson(Json.obj(eObj)))
        }

        val graphs = Graphing.build(synth, allEdges)
        val run = Run(synth, config, allEdges, graphs, emptyMap())
        val enabled = config.enabledParadigms()
        val report = Json.obj(config.rule("MNT004")["threshold"])["report"]
        if (report is String && report.isNotEmpty()) {
            run.coverage = try {
                Coverage.load(root.resolve(report))
            } catch (e: java.io.IOException) {
                null
            }
        }

        val evidenceByMod = HashMap<String, Any?>()
        val shown = HashMap<String, List<String>>()
        for (cm in orderedModules) {
            val id = cm["id"] as String
            evidenceByMod[id] = cm["evidence"]
            val own = Config.strings(cm["activeParadigms"])
            shown[id] = own
            run.active[id] = own.filter { it in enabled }.toSortedSet()
            for (fObj in Json.array(cm["localFindings"])) run.findings.add(findingFromJson(Json.obj(fObj)))
        }

        val rules = Config.specRules()
        val supported = Rules.SUPPORTED.toSortedSet()
        val outside = config.outsidePractices()
        val skips = ArrayList<Map<String, Any?>>()
        val categories = sortedSetOf<String>()
        val inputs = mapOf("layer-config" to config.layers.isNotEmpty(), "coverage-report" to (run.coverage != null))
        for (rule in rules) {
            val id = rule["id"] as String
            if (id !in supported) {
                if ('.' !in id) skips.add(skip(id, null, "not-supported", if (id == "STR001") "Kotlin has no goto" else "Rule is not implemented for Kotlin"))
                continue
            }
            val explicit = config.rule(id)["enabled"]
            val byConfig = explicit == false || (selected != null && id !in selected)
            val practiceMessage = if (outside != null && explicit == null) outside[id] else null
            val paradigms = Config.strings(rule["paradigms"])
            val anyEnabled = paradigms.isEmpty() || paradigms.any { it in enabled }
            when {
                !anyEnabled -> skips.add(skip(id, null, "disabled-by-config",
                    "Rule needs paradigm ${paradigms.sorted().joinToString(" or ")}, which is off for this language; 'paradigms' in nomos.json selects them"))
                byConfig -> skips.add(skip(id, null, "disabled-by-config", "Rule is off by nomos.json or by --rules"))
                practiceMessage != null -> skips.add(skip(id, null, "disabled-by-config", practiceMessage))
            }
            if (byConfig || practiceMessage != null || !anyEnabled) continue
            run.rule = rule
            run.ran[id] = rule
            categories.add(rule["category"] as String)
            if (id in Rules.GLOBAL_RULES) Rules.DETECTORS.getValue(id)(run)
            for (needed in Config.strings(rule["requires"])) {
                if (inputs[needed] != true) skips.add(skip(id, null, "missing-input", "Rule not applied: no $needed in the configuration"))
            }
        }
        for (rule in rules) {
            val id = rule["id"] as String
            val paradigms = Config.strings(rule["paradigms"])
            if (id !in supported || paradigms.isEmpty()) continue
            val ran = run.ran.containsKey(id)
            for (m in synth.modules) {
                val own = shown.getValue(m.id)
                val applies = paradigms.any { it in own }
                val active = paradigms.any { it in own && it in enabled }
                if (!applies) skips.add(skip(id, m.id, "paradigm-not-detected", notApplicable(paradigms[0])))
                else if (ran && !active) skips.add(skip(id, m.id, "disabled-by-config", "Rule not applied: every paradigm the module shows for it is off for this language"))
            }
        }
        skips.sortWith(compareBy<Map<String, Any?>>({ it["ruleId"] as String }, { it["module"] as String? ?: "" }, { it["reason"] as String }))

        val ordered = Rules.sort(run.findings)
        val findings = ordered.filter { f -> byFile[f.place.file]?.directives?.covers(f.rule, f.place.startLine) != true }
        val suppressed = ordered.size - findings.size
        for (f in findings) if (f.module.isEmpty()) byFile[f.place.file]?.let { f.module = it.module.id }
        val categoryList = categories.toList()

        val diagnostics = ArrayList<Any?>(notes)
        var partial = false
        val files = ArrayList<Any?>()
        for (f in synth.files) {
            val entry = Json.of("path" to f.path, "lines" to f.lines, "loc" to f.loc)
            run.coverage?.percent(f.path)?.let { entry["coverage"] = it }
            entry["module"] = f.module.id
            entry["parsed"] = !f.broken
            if (f.broken) {
                partial = true
                diagnostics.add(Json.of("level" to "warning", "message" to "Syntax errors: the declarations of this file may be incomplete in the facts.", "file" to f.path,
                    "code" to "syntax-error"))
            }
            files.add(entry)
        }
        if (suppressed > 0) diagnostics.add(Json.of("level" to "info", "message" to "$suppressed finding(s) suppressed by directives.", "code" to "suppressed"))
        if (synth.files.isEmpty()) {
            diagnostics.add(Json.of("level" to "info", "message" to "No Kotlin files under the root outside build, dependency and hidden folders.", "code" to "no-files"))
        }

        var total = 0.0
        var totalLoc = 0
        val modules = ArrayList<Any?>()
        for (m in synth.modules) {
            val loc = m.loc()
            val own = findings.filter { it.module == m.id }
            val health = score(config, loc, own, categoryList)
            val value = health["score"] as Double
            total += value * loc
            totalLoc += loc
            health["score"] = Text.round(value, 1)
            modules.add(Json.of("id" to m.id, "name" to m.id, "files" to m.files.map { it.path }, "loc" to loc, "metrics" to run.martin(m),
                "paradigmEvidence" to evidenceByMod[m.id], "activeParadigms" to shown[m.id], "health" to health))
        }
        val projectScore = if (totalLoc > 0) total / totalLoc else 100.0
        val projectCategories = categoryList.map { c ->
            (score(config, maxOf(totalLoc, 1), findings.filter { it.category == c }, listOf(c))["categories"] as List<*>)[0]
        }

        val types = orderedModules.flatMap { cm -> Json.array(cm["types"]).map { Json.obj(it) } }
            .sortedBy { it["id"] as String }
            .map { entry ->
                val copy = LinkedHashMap(entry)
                val metrics = LinkedHashMap(Json.obj(entry["metrics"]))
                metrics["blastRadius"] = graphs.radius[entry["id"] as String] ?: 0
                copy["metrics"] = metrics
                copy
            }

        val functions = orderedModules.flatMap { cm -> Json.array(cm["functions"]).map { Json.obj(it) } }
            .sortedBy { it["id"] as String }
            .map { entry ->
                val copy = LinkedHashMap(entry)
                val metrics = LinkedHashMap(Json.obj(entry["metrics"]))
                val unit = (entry["type"] as? String) ?: (entry["id"] as String)
                metrics["blastRadius"] = graphs.radius[unit] ?: 0
                copy["metrics"] = metrics
                copy
            }

        val merged = sortedMapOf<String, LinkedHashMap<String, Any?>>()
        for (e in allEdges) {
            val key = "${e.from}\u0000${e.to}\u0000${e.kind}\u0000runtime"
            val known = merged[key]
            if (known != null) known["count"] = (known["count"] as Number).toInt() + 1
            else merged[key] = Json.of("from" to e.from, "to" to e.to, "kind" to e.kind, "phase" to "runtime", "external" to e.external, "stdlib" to e.stdlib,
                "count" to 1, "location" to e.place.json())
        }
        val cycles = Graphing.components(graphs.units).map { Json.of("level" to "type", "members" to it) } +
            Graphing.components(graphs.modules).map { Json.of("level" to "module", "members" to it) }

        val document = Json.of(
            "schemaVersion" to FACTS_VERSION,
            "analyzer" to Json.of("name" to NAME, "version" to VERSION, "language" to Config.LANGUAGE, "semantic" to false),
            "files" to files, "modules" to modules, "types" to types, "functions" to functions, "dependencies" to merged.values.toList(), "cycles" to cycles,
            "health" to Json.of("score" to Text.round(projectScore, 1), "categories" to projectCategories,
                "explanation" to listOf("Mean of ${modules.size} module score(s), weighted by lines of code ($totalLoc total).")),
            "skippedRules" to skips,
            "diagnostics" to diagnostics)
        if (sarifFile != null) {
            Files.writeString(Path.of(sarifFile), sarif(findings), Charsets.UTF_8)
            document["checks"] = Json.of("sarifFile" to sarifFile, "resultCount" to findings.size)
        }
        return Result(Json.write(document), partial)
    }

    fun analyze(p: Project, sarifFile: String?, selected: Set<String>?, config: Config): Result {
        val extracted = extractCachedState(p, selected, config)
        val orderedFiles = p.files.map { extracted.files.getValue(it.path) }
        val orderedModules = p.modules.map { extracted.modules.getValue(it.id) }
        return assembleResult(p.root, orderedFiles, orderedModules, p.notes, sarifFile, selected, config)
    }

    private fun keyOf(rule: Map<String, Any?>?, template: String): String? {
        if (rule == null) return null
        return Json.obj(rule["messages"]).filter { (_, m) -> Json.obj(m)["text"] == template }.keys.minOrNull()
    }

    private fun sarif(findings: List<Finding>): String {
        val byId = rulesById()
        val ids = Rules.SUPPORTED.sorted()
        val index = ids.withIndex().associate { it.value to it.index }
        val rules = ids.map { id ->
            val rule = byId.getValue(id)
            val entry = Json.of("id" to id, "name" to rule["title"], "shortDescription" to Json.of("text" to rule["description"]),
                "fullDescription" to Json.of("text" to rule["rationale"]), "defaultConfiguration" to Json.of("level" to level(rule["severity"] as String)),
                "properties" to Json.of("category" to rule["category"], "paradigms" to sortedParadigms(rule)))
            val messages = Json.obj(rule["messages"])
            if (messages.isNotEmpty()) entry["messageStrings"] = LinkedHashMap(messages.toSortedMap().mapValues { (_, m) -> Json.of("text" to Json.obj(m)["text"]) })
            entry
        }
        val results = findings.map { f ->
            val rule = byId[f.rule]
            val properties = Json.of("severity" to f.severity, "confidence" to f.confidence, "explanation" to f.explanation)
            if (f.module.isNotEmpty()) properties["module"] = f.module
            if (f.entity.isNotEmpty()) properties["entity"] = f.entity
            if (f.measured != null) properties["measured"] = f.measured
            keyOf(rule, f.explanationText.template)?.let { properties["explanationMessage"] = Json.of("id" to it, "arguments" to f.explanationText.args) }
            val message = Json.of("text" to f.message)
            keyOf(rule, f.messageText.template)?.let {
                message["id"] = it
                message["arguments"] = f.messageText.args
            }
            Json.of("ruleId" to f.rule, "ruleIndex" to index[f.rule], "level" to level(f.severity), "message" to message,
                "locations" to listOf(Json.of("physicalLocation" to Json.of("artifactLocation" to Json.of("uri" to f.place.file),
                    "region" to Json.of("startLine" to f.place.startLine, "startColumn" to f.place.startColumn, "endLine" to f.place.endLine, "endColumn" to f.place.endColumn)))),
                "partialFingerprints" to Json.of("nomos/v1" to Rules.fingerprint(f)),
                "properties" to properties)
        }
        val document = Json.of("\$schema" to "https://json.schemastore.org/sarif-2.1.0.json", "version" to "2.1.0",
            "runs" to listOf(Json.of("tool" to Json.of("driver" to Json.of("name" to NAME, "version" to VERSION, "semanticVersion" to VERSION, "rules" to rules)), "results" to results)))
        return Json.write(document)
    }
}
