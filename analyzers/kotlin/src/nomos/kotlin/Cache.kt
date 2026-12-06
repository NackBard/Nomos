package nomos.kotlin

import java.io.IOException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import kotlin.math.ceil

/** Incremental package/file cache for nomos-kotlin (Stage 23.3, D-071). */
object Cache {
    private const val FORMAT_VERSION = 1

    fun parseChangedList(value: String?): Set<String> {
        val result = HashSet<String>()
        if (value.isNullOrEmpty()) return result
        val items = if (value.startsWith("@")) {
            val file = Path.of(value.substring(1))
            if (Files.isRegularFile(file)) Files.readAllLines(file, Charsets.UTF_8) else emptyList()
        } else {
            value.split(",")
        }
        for (raw in items) {
            val clean = raw.trim().replace('\\', '/').removePrefix("./")
            if (clean.isNotEmpty()) result.add(clean)
        }
        return result
    }

    private fun sha256(data: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }

    private fun cacheFilePath(cacheDir: Path, root: Path): Path {
        val rootHash = sha256(root.toAbsolutePath().normalize().toString().toByteArray(Charsets.UTF_8)).substring(0, 16)
        return cacheDir.resolve("kt-v$FORMAT_VERSION-$rootHash.json")
    }

    private fun configFingerprint(root: Path, config: Config, selected: Set<String>?): String {
        val payload = Json.of(
            "format" to FORMAT_VERSION,
            "version" to Facts.VERSION,
            "scope" to listOf(config.scope().first, config.scope().second),
            "rules" to config.ruleSettings,
            "practices" to config.practiceIds,
            "paradigms" to config.paradigms,
            "layers" to config.layers,
            "scoring" to Json.of(
                "categoryWeights" to config.categoryWeights,
                "severityPenalties" to config.severityPenalties,
                "confidenceFactors" to config.confidenceFactors,
                "decayPerKloc" to config.decayPerKloc,
                "minKloc" to config.minKloc,
            ),
            "selected" to selected?.sorted(),
        )
        val sb = StringBuilder(Json.write(payload))
        val report = Json.obj(config.rule("MNT004")["threshold"])["report"]
        if (report is String && report.isNotEmpty()) {
            val full = root.resolve(report)
            sb.append("\u0000cov:")
            sb.append(try {
                if (Files.isRegularFile(full)) sha256(Files.readAllBytes(full)) else "missing"
            } catch (_: IOException) {
                "missing"
            })
        }
        return sha256(sb.toString().toByteArray(Charsets.UTF_8))
    }

    private fun loadCache(file: Path): Map<String, Any?>? {
        if (!Files.isRegularFile(file)) return null
        return try {
            val parsed = Json.obj(Json.parse(Files.readString(file, Charsets.UTF_8)))
            val fv = parsed["formatVersion"] as? Number
            if (fv == null || fv.toInt() != FORMAT_VERSION) return null
            if (parsed["analyzerVersion"] != Facts.VERSION) return null
            if (parsed["configFingerprint"] !is String) return null
            if (parsed["files"] !is Map<*, *> || parsed["modules"] !is Map<*, *>) return null
            parsed
        } catch (_: Exception) {
            null
        }
    }

    private fun saveCache(file: Path, state: Map<String, Any?>) {
        try {
            file.parent?.let { Files.createDirectories(it) }
            val tmp = file.resolveSibling("${file.fileName}.${ProcessHandle.current().pid()}.tmp")
            Files.writeString(tmp, Json.write(state), Charsets.UTF_8)
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: IOException) {
            // Best-effort cache persistence.
        }
    }

    private data class FileMeta(val changed: Boolean, val hash: String, val mtimeNs: Long, val size: Long, val metaUpdated: Boolean)

    private fun checkFileChanged(full: Path, prev: Map<String, Any?>?, hinted: Boolean): FileMeta {
        val inst = Files.getLastModifiedTime(full).toInstant()
        val mtimeNs = inst.epochSecond * 1_000_000_000L + inst.nano
        val size = Files.size(full)
        if (prev != null && !hinted && (prev["mtimeNs"] as? Number)?.toLong() == mtimeNs && (prev["size"] as? Number)?.toLong() == size && prev["fileHash"] is String) {
            return FileMeta(false, prev["fileHash"] as String, mtimeNs, size, false)
        }
        val hash = sha256(Files.readAllBytes(full))
        if (prev != null && hash == prev["fileHash"]) {
            val up = (prev["mtimeNs"] as? Number)?.toLong() != mtimeNs || (prev["size"] as? Number)?.toLong() != size
            return FileMeta(false, hash, mtimeNs, size, up)
        }
        return FileMeta(true, hash, mtimeNs, size, true)
    }

    private fun runFullAndCache(
        root: Path,
        discovered: List<Path>,
        sarifFile: String?,
        selected: Set<String>?,
        config: Config,
        cacheFile: Path,
        cfgFP: String,
    ): Facts.Result {
        val project = Project(root)
        project.loadFiles(discovered)
        val extracted = Facts.extractCachedState(project, selected, config)
        val orderedFiles = ArrayList<Map<String, Any?>>()
        val fileEntries = LinkedHashMap<String, Any?>()
        for (full in discovered) {
            val rel = project.relative(full)
            val cf = extracted.files[rel] ?: continue
            val fm = checkFileChanged(full, null, true)
            val stored = LinkedHashMap(cf)
            stored["fileHash"] = fm.hash
            stored["mtimeNs"] = fm.mtimeNs
            stored["size"] = fm.size
            fileEntries[rel] = stored
            orderedFiles.add(stored)
        }
        val orderedModules = project.modules.map { extracted.modules.getValue(it.id) }
        val result = Facts.assembleResult(root, orderedFiles, orderedModules, project.notes, sarifFile, selected, config)
        saveCache(cacheFile, Json.of(
            "formatVersion" to FORMAT_VERSION, "analyzerVersion" to Facts.VERSION, "configFingerprint" to cfgFP,
            "files" to fileEntries, "modules" to extracted.modules,
        ))
        return result
    }

    fun analyzeWithCache(
        root: Path,
        sarifFile: String?,
        selected: Set<String>?,
        config: Config,
        cacheDir: Path,
        changedHint: Set<String>,
    ): Facts.Result {
        val (include, exclude) = config.scope()
        val probe = Project(root)
        val discovered = probe.discover(include, exclude)
        val byRel = LinkedHashMap<String, Path>()
        val rels = ArrayList<String>()
        for (full in discovered) {
            val rel = probe.relative(full)
            byRel[rel] = full
            rels.add(rel)
        }
        val cfgFP = configFingerprint(root, config, selected)
        val cacheFile = cacheFilePath(cacheDir, root)
        val cached = loadCache(cacheFile)
        if (cached == null || cached["configFingerprint"] != cfgFP) {
            return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP)
        }

        val oldFiles = Json.obj(cached["files"])
        val oldModules = Json.obj(cached["modules"])
        val deletedRels = oldFiles.keys.filter { it !in byRel }.toSet()
        val changedRels = HashSet<String>()
        val newRels = HashSet<String>()
        val freshMeta = HashMap<String, FileMeta>()
        var anyMetaUpdated = false
        for (rel in rels) {
            val prev = if (rel in oldFiles) Json.obj(oldFiles[rel]) else null
            val fm = checkFileChanged(byRel.getValue(rel), prev, rel in changedHint)
            freshMeta[rel] = fm
            if (fm.metaUpdated) anyMetaUpdated = true
            if (prev == null) {
                newRels.add(rel)
                changedRels.add(rel)
            } else if (fm.changed) {
                changedRels.add(rel)
            }
        }

        // 1. Exact cache hit.
        if (changedRels.isEmpty() && deletedRels.isEmpty()) {
            val orderedFiles = rels.map { rel ->
                val cf = LinkedHashMap(Json.obj(oldFiles[rel]))
                if (anyMetaUpdated) {
                    val fm = freshMeta.getValue(rel)
                    cf["mtimeNs"] = fm.mtimeNs
                    cf["size"] = fm.size
                }
                cf
            }
            val orderedModules = oldModules.keys.sorted().map { Json.obj(oldModules[it]) }
            if (anyMetaUpdated) {
                val updatedFiles = LinkedHashMap<String, Any?>()
                orderedFiles.forEach { updatedFiles[it["path"] as String] = it }
                saveCache(cacheFile, Json.of(
                    "formatVersion" to FORMAT_VERSION, "analyzerVersion" to Facts.VERSION, "configFingerprint" to cfgFP,
                    "files" to updatedFiles, "modules" to oldModules,
                ))
            }
            return Facts.assembleResult(root, orderedFiles, orderedModules, emptyList(), sarifFile, selected, config)
        }

        // New files or edits in (global) package fall back cleanly.
        if (newRels.isNotEmpty() || (changedRels + deletedRels).any { Json.obj(oldFiles[it])["module"] == Project.GLOBAL }) {
            return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP)
        }

        // 2. Reverse & forward dependency graphs from cached edges.
        val modByUnit = HashMap<String, String>()
        for ((modId, mObj) in oldModules) {
            val m = Json.obj(mObj)
            for (tm in Json.array(m["typeMeta"])) modByUnit[Json.obj(tm)["id"] as String] = modId
            for (fm in Json.array(m["freeFnMeta"])) modByUnit[Json.obj(fm)["id"] as String] = modId
        }
        val reverseDeps = HashMap<String, MutableSet<String>>()
        val forwardDeps = HashMap<String, MutableSet<String>>()
        for ((modId, mObj) in oldModules) {
            for (eObj in Json.array(Json.obj(mObj)["edges"])) {
                val e = Json.obj(eObj)
                if (e["external"] == true) continue
                val target = if (e["kind"] == "import") e["to"] as? String else modByUnit[e["to"] as? String]
                if (target != null && target != modId) {
                    reverseDeps.getOrPut(target) { HashSet() }.add(modId)
                    forwardDeps.getOrPut(modId) { HashSet() }.add(target)
                }
            }
        }

        val dirtyMods = HashSet<String>()
        val queue = ArrayDeque<String>()
        for (rel in changedRels + deletedRels) {
            val mod = Json.obj(oldFiles[rel])["module"] as? String
            if (mod != null && dirtyMods.add(mod)) queue.add(mod)
        }
        while (queue.isNotEmpty()) {
            val cur = queue.removeFirst()
            for (dep in reverseDeps[cur] ?: emptySet<String>()) {
                if (dirtyMods.add(dep)) queue.add(dep)
            }
        }
        if (oldModules.size > 4 && dirtyMods.size >= ceil(oldModules.size * 0.75).toInt()) {
            return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP)
        }

        // 3. Forward closure of dirtyMods so Resolver sees all referenced declarations.
        val loadMods = HashSet<String>(dirtyMods)
        val fqueue = ArrayDeque<String>(dirtyMods)
        while (fqueue.isNotEmpty()) {
            val cur = fqueue.removeFirst()
            for (dep in forwardDeps[cur] ?: emptySet<String>()) {
                if (loadMods.add(dep)) fqueue.add(dep)
            }
        }

        val subsetPaths = ArrayList<Path>()
        val dirtyFiles = HashSet<String>()
        for (rel in rels) {
            val mod = Json.obj(oldFiles[rel])["module"] as? String
            if (mod in loadMods) subsetPaths.add(byRel.getValue(rel))
            if (mod in dirtyMods) dirtyFiles.add(rel)
        }

        var fresh = Facts.ExtractedState()
        if (subsetPaths.isNotEmpty()) {
            val sub = Project(root)
            sub.loadFiles(subsetPaths)
            for (sf in sub.files) {
                if (sf.path in dirtyFiles && sf.module.id !in dirtyMods) {
                    return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP)
                }
            }
            fresh = Facts.extractCachedState(sub, selected, config, dirtyMods)
            val untouchedMods = oldModules.keys - loadMods
            for (m in fresh.modules.values) {
                for (eObj in Json.array(m["edges"])) {
                    val e = Json.obj(eObj)
                    if (e["external"] == true) {
                        val to = e["to"] as? String
                        val targetMod = if (e["kind"] == "import") to else modByUnit[to]
                        if (targetMod != null && targetMod in untouchedMods) {
                            return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP)
                        }
                    }
                }
            }
        }

        // 4. Merge and assemble.
        val nextFiles = LinkedHashMap<String, Any?>()
        val orderedFiles = ArrayList<Map<String, Any?>>()
        for (rel in rels) {
            val fm = freshMeta.getValue(rel)
            val entry: LinkedHashMap<String, Any?> = when {
                rel in fresh.files -> LinkedHashMap(fresh.files.getValue(rel)).apply {
                    this["fileHash"] = fm.hash
                    this["mtimeNs"] = fm.mtimeNs
                    this["size"] = fm.size
                }
                rel in oldFiles && rel !in dirtyFiles -> LinkedHashMap(Json.obj(oldFiles[rel])).apply {
                    this["mtimeNs"] = fm.mtimeNs
                    this["size"] = fm.size
                }
                else -> return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP)
            }
            nextFiles[rel] = entry
            orderedFiles.add(entry)
        }

        val nextModules = sortedMapOf<String, Any?>()
        for ((id, m) in oldModules) if (id !in dirtyMods) nextModules[id] = m
        nextModules.putAll(fresh.modules)
        val orderedModules = nextModules.values.map { Json.obj(it) }

        val result = Facts.assembleResult(root, orderedFiles, orderedModules, emptyList(), sarifFile, selected, config)
        saveCache(cacheFile, Json.of(
            "formatVersion" to FORMAT_VERSION, "analyzerVersion" to Facts.VERSION, "configFingerprint" to cfgFP,
            "files" to nextFiles, "modules" to LinkedHashMap(nextModules),
        ))
        return result
    }
}
