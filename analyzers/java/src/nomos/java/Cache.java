package nomos.java;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import nomos.java.Facts.ExtractedState;
import nomos.java.Model.Module;
import nomos.java.Model.SourceFile;

/** Incremental package/file cache for nomos-java (Stage 23.3, D-071). */
final class Cache {
    private static final int FORMAT_VERSION = 1;

    private Cache() {
    }

    static Set<String> parseChangedList(String value) throws IOException {
        Set<String> result = new HashSet<>();
        if (value == null || value.isEmpty()) return result;
        List<String> items;
        if (value.startsWith("@")) {
            Path file = Path.of(value.substring(1));
            items = Files.isRegularFile(file) ? Files.readAllLines(file, StandardCharsets.UTF_8) : List.of();
        } else {
            items = List.of(value.split(","));
        }
        for (String raw : items) {
            String clean = raw.strip().replace('\\', '/');
            if (clean.startsWith("./")) clean = clean.substring(2);
            if (!clean.isEmpty()) result.add(clean);
        }
        return result;
    }

    private static String sha256(byte[] data) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static Path cacheFilePath(Path cacheDir, Path root) {
        String rootHash = sha256(root.toAbsolutePath().normalize().toString().getBytes(StandardCharsets.UTF_8)).substring(0, 16);
        return cacheDir.resolve("java-v" + FORMAT_VERSION + "-" + rootHash + ".json");
    }

    private static String configFingerprint(Path root, Config config, Set<String> selected) {
        Map<String, Object> payload = Json.obj(
            "format", FORMAT_VERSION,
            "version", Facts.VERSION,
            "scope", config.scope(),
            "rules", config.ruleSettings,
            "practices", config.practiceIds,
            "paradigms", config.paradigms,
            "layers", config.layers,
            "scoring", Json.obj(
                "categoryWeights", config.categoryWeights,
                "severityPenalties", config.severityPenalties,
                "confidenceFactors", config.confidenceFactors,
                "decayPerKloc", config.decayPerKloc,
                "minKloc", config.minKloc),
            "selected", selected == null ? null : new ArrayList<>(new TreeSet<>(selected)));
        StringBuilder sb = new StringBuilder(Json.write(payload));
        Object report = Json.object(config.rule("MNT004").get("threshold")).get("report");
        if (report instanceof String s && !s.isEmpty()) {
            Path full = root.resolve(s);
            sb.append("\0cov:");
            try {
                sb.append(Files.isRegularFile(full) ? sha256(Files.readAllBytes(full)) : "missing");
            } catch (IOException e) {
                sb.append("missing");
            }
        }
        return sha256(sb.toString().getBytes(StandardCharsets.UTF_8));
    }

    private static Map<String, Object> loadCache(Path file) {
        if (!Files.isRegularFile(file)) return null;
        try {
            Map<String, Object> parsed = Json.object(Json.parse(Files.readString(file, StandardCharsets.UTF_8)));
            Object fv = parsed.get("formatVersion");
            if (!(fv instanceof Number n) || n.intValue() != FORMAT_VERSION) return null;
            if (!Facts.VERSION.equals(parsed.get("analyzerVersion"))) return null;
            if (!(parsed.get("configFingerprint") instanceof String)) return null;
            if (!(parsed.get("files") instanceof Map<?, ?>) || !(parsed.get("modules") instanceof Map<?, ?>)) return null;
            return parsed;
        } catch (Exception e) {
            return null;
        }
    }

    private static void saveCache(Path file, Map<String, Object> state) {
        try {
            if (file.getParent() != null) Files.createDirectories(file.getParent());
            Path tmp = file.resolveSibling(file.getFileName().toString() + "." + ProcessHandle.current().pid() + ".tmp");
            Files.writeString(tmp, Json.write(state), StandardCharsets.UTF_8);
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException ignored) {
            // Cache persistence is best-effort.
        }
    }

    private record FileMeta(boolean changed, String hash, long mtimeNs, long size, boolean metaUpdated) {
    }

    private static FileMeta checkFileChanged(Path full, Map<String, Object> prev, boolean hinted) throws IOException {
        long mtimeNs = Files.getLastModifiedTime(full).toInstant().getEpochSecond() * 1_000_000_000L
            + Files.getLastModifiedTime(full).toInstant().getNano();
        long size = Files.size(full);
        if (prev != null && !hinted && prev.get("mtimeNs") instanceof Number m && prev.get("size") instanceof Number s
            && m.longValue() == mtimeNs && s.longValue() == size && prev.get("fileHash") instanceof String prevHash) {
            return new FileMeta(false, prevHash, mtimeNs, size, false);
        }
        String hash = sha256(Files.readAllBytes(full));
        if (prev != null && hash.equals(prev.get("fileHash"))) {
            boolean up = !(prev.get("mtimeNs") instanceof Number m && m.longValue() == mtimeNs && prev.get("size") instanceof Number s && s.longValue() == size);
            return new FileMeta(false, hash, mtimeNs, size, up);
        }
        return new FileMeta(true, hash, mtimeNs, size, true);
    }

    private static Facts.Result runFullAndCache(Path root, List<Path> discovered, String sarifFile, Set<String> selected, Config config, Path cacheFile, String cfgFP) throws IOException {
        Project project = new Project(root);
        project.loadFiles(discovered);
        ExtractedState extracted = Facts.extractCachedState(project, selected, config, null);
        List<Map<String, Object>> orderedFiles = new ArrayList<>();
        Map<String, Object> fileEntries = new LinkedHashMap<>();
        for (Path full : discovered) {
            String rel = project.relative(full);
            Map<String, Object> cf = extracted.files.get(rel);
            if (cf == null) continue;
            FileMeta fm = checkFileChanged(full, null, true);
            Map<String, Object> stored = new LinkedHashMap<>(cf);
            stored.put("fileHash", fm.hash());
            stored.put("mtimeNs", fm.mtimeNs());
            stored.put("size", fm.size());
            fileEntries.put(rel, stored);
            orderedFiles.add(stored);
        }
        List<Map<String, Object>> orderedModules = new ArrayList<>();
        for (Module m : project.modules) orderedModules.add(extracted.modules.get(m.id));
        Facts.Result result = Facts.assembleResult(root, orderedFiles, orderedModules, project.notes, sarifFile, selected, config);
        saveCache(cacheFile, Json.obj(
            "formatVersion", FORMAT_VERSION, "analyzerVersion", Facts.VERSION, "configFingerprint", cfgFP,
            "files", fileEntries, "modules", extracted.modules));
        return result;
    }

    static Facts.Result analyzeWithCache(Path root, String sarifFile, Set<String> selected, Config config, Path cacheDir, Set<String> changedHint) throws IOException {
        List<List<String>> scope = config.scope();
        Project probe = new Project(root);
        List<Path> discovered = probe.discover(scope.get(0), scope.get(1));
        Map<String, Path> byRel = new LinkedHashMap<>();
        List<String> rels = new ArrayList<>();
        for (Path full : discovered) {
            String rel = probe.relative(full);
            byRel.put(rel, full);
            rels.add(rel);
        }
        String cfgFP = configFingerprint(root, config, selected);
        Path cacheFile = cacheFilePath(cacheDir, root);
        Map<String, Object> cached = loadCache(cacheFile);
        if (cached == null || !cfgFP.equals(cached.get("configFingerprint"))) {
            return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP);
        }

        Map<String, Object> oldFiles = Json.object(cached.get("files"));
        Map<String, Object> oldModules = Json.object(cached.get("modules"));
        Set<String> deletedRels = new HashSet<>();
        for (String rel : oldFiles.keySet()) if (!byRel.containsKey(rel)) deletedRels.add(rel);

        Set<String> changedRels = new HashSet<>();
        Set<String> newRels = new HashSet<>();
        Map<String, FileMeta> freshMeta = new HashMap<>();
        boolean anyMetaUpdated = false;
        for (String rel : rels) {
            Map<String, Object> prev = oldFiles.containsKey(rel) ? Json.object(oldFiles.get(rel)) : null;
            FileMeta fm = checkFileChanged(byRel.get(rel), prev, changedHint.contains(rel));
            freshMeta.put(rel, fm);
            if (fm.metaUpdated()) anyMetaUpdated = true;
            if (prev == null) {
                newRels.add(rel);
                changedRels.add(rel);
            } else if (fm.changed()) {
                changedRels.add(rel);
            }
        }

        // 1. Exact cache hit: zero content or file-set changes.
        if (changedRels.isEmpty() && deletedRels.isEmpty()) {
            List<Map<String, Object>> orderedFiles = new ArrayList<>();
            for (String rel : rels) {
                Map<String, Object> cf = Json.object(oldFiles.get(rel));
                if (anyMetaUpdated) {
                    FileMeta fm = freshMeta.get(rel);
                    cf.put("mtimeNs", fm.mtimeNs());
                    cf.put("size", fm.size());
                }
                orderedFiles.add(cf);
            }
            List<Map<String, Object>> orderedModules = new ArrayList<>();
            for (String id : new TreeSet<>(oldModules.keySet())) orderedModules.add(Json.object(oldModules.get(id)));
            if (anyMetaUpdated) saveCache(cacheFile, cached);
            return Facts.assembleResult(root, orderedFiles, orderedModules, List.of(), sarifFile, selected, config);
        }

        // New files or edits in (global) package fall back cleanly.
        if (!newRels.isEmpty()) return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP);
        for (String rel : changedRels) {
            if (Project.GLOBAL.equals(Json.object(oldFiles.get(rel)).get("module"))) {
                return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP);
            }
        }
        for (String rel : deletedRels) {
            if (Project.GLOBAL.equals(Json.object(oldFiles.get(rel)).get("module"))) {
                return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP);
            }
        }

        // 2. Build reverse & forward module dependency graphs from cached edges.
        Map<String, String> modByUnit = new HashMap<>();
        for (Map.Entry<String, Object> entry : oldModules.entrySet()) {
            for (Object tm : Json.array(Json.object(entry.getValue()).get("typeMeta"))) {
                modByUnit.put((String) Json.object(tm).get("id"), entry.getKey());
            }
        }
        Map<String, Set<String>> reverseDeps = new HashMap<>();
        Map<String, Set<String>> forwardDeps = new HashMap<>();
        for (Map.Entry<String, Object> entry : oldModules.entrySet()) {
            String modId = entry.getKey();
            for (Object eObj : Json.array(Json.object(entry.getValue()).get("edges"))) {
                Map<String, Object> e = Json.object(eObj);
                if (Boolean.TRUE.equals(e.get("external"))) continue;
                String target = "import".equals(e.get("kind")) ? (String) e.get("to") : modByUnit.get((String) e.get("to"));
                if (target != null && !target.equals(modId)) {
                    reverseDeps.computeIfAbsent(target, k -> new HashSet<>()).add(modId);
                    forwardDeps.computeIfAbsent(modId, k -> new HashSet<>()).add(target);
                }
            }
        }

        Set<String> dirtyMods = new HashSet<>();
        Deque<String> queue = new ArrayDeque<>();
        for (String rel : changedRels) {
            String mod = (String) Json.object(oldFiles.get(rel)).get("module");
            if (mod != null && dirtyMods.add(mod)) queue.add(mod);
        }
        for (String rel : deletedRels) {
            String mod = (String) Json.object(oldFiles.get(rel)).get("module");
            if (mod != null && dirtyMods.add(mod)) queue.add(mod);
        }
        while (!queue.isEmpty()) {
            String cur = queue.poll();
            for (String dep : reverseDeps.getOrDefault(cur, Set.of())) {
                if (dirtyMods.add(dep)) queue.add(dep);
            }
        }
        if (oldModules.size() > 4 && dirtyMods.size() >= Math.ceil(oldModules.size() * 0.75)) {
            return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP);
        }

        // 3. Forward closure of dirtyMods so javac resolves every referenced project type.
        Set<String> loadMods = new HashSet<>(dirtyMods);
        Deque<String> fqueue = new ArrayDeque<>(dirtyMods);
        while (!fqueue.isEmpty()) {
            String cur = fqueue.poll();
            for (String dep : forwardDeps.getOrDefault(cur, Set.of())) {
                if (loadMods.add(dep)) fqueue.add(dep);
            }
        }

        List<Path> subsetPaths = new ArrayList<>();
        Set<String> dirtyFiles = new HashSet<>();
        for (String rel : rels) {
            String mod = (String) Json.object(oldFiles.get(rel)).get("module");
            if (loadMods.contains(mod)) subsetPaths.add(byRel.get(rel));
            if (dirtyMods.contains(mod)) dirtyFiles.add(rel);
        }

        ExtractedState fresh = new ExtractedState();
        if (!subsetPaths.isEmpty()) {
            Project sub = new Project(root);
            sub.loadFiles(subsetPaths);
            // Safety check: if any dirty file changed package or introduced an unresolved reference to an untouched package, fall back cleanly.
            for (SourceFile sf : sub.files) {
                if (dirtyFiles.contains(sf.path) && !dirtyMods.contains(sf.module.id)) {
                    return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP);
                }
            }
            fresh = Facts.extractCachedState(sub, selected, config, dirtyMods);
            Set<String> untouchedMods = new HashSet<>(oldModules.keySet());
            untouchedMods.removeAll(loadMods);
            for (Map<String, Object> m : fresh.modules.values()) {
                for (Object eObj : Json.array(m.get("edges"))) {
                    Map<String, Object> e = Json.object(eObj);
                    if (Boolean.TRUE.equals(e.get("external"))) {
                        String to = (String) e.get("to");
                        String targetMod = "import".equals(e.get("kind")) ? to : modByUnit.get(to);
                        if (targetMod != null && untouchedMods.contains(targetMod)) {
                            return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP);
                        }
                    }
                }
            }
        }

        // 4. Merge fresh and cached entries and run shared global assembly.
        Map<String, Object> nextFiles = new LinkedHashMap<>();
        List<Map<String, Object>> orderedFiles = new ArrayList<>();
        for (String rel : rels) {
            FileMeta fm = freshMeta.get(rel);
            Map<String, Object> entry;
            if (fresh.files.containsKey(rel)) {
                entry = new LinkedHashMap<>(fresh.files.get(rel));
                entry.put("fileHash", fm.hash());
                entry.put("mtimeNs", fm.mtimeNs());
                entry.put("size", fm.size());
            } else if (oldFiles.containsKey(rel) && !dirtyFiles.contains(rel)) {
                entry = new LinkedHashMap<>(Json.object(oldFiles.get(rel)));
                entry.put("mtimeNs", fm.mtimeNs());
                entry.put("size", fm.size());
            } else {
                return runFullAndCache(root, discovered, sarifFile, selected, config, cacheFile, cfgFP);
            }
            nextFiles.put(rel, entry);
            orderedFiles.add(entry);
        }

        Map<String, Object> nextModules = new TreeMap<>();
        for (Map.Entry<String, Object> e : oldModules.entrySet()) {
            if (!dirtyMods.contains(e.getKey())) nextModules.put(e.getKey(), e.getValue());
        }
        nextModules.putAll(fresh.modules);
        List<Map<String, Object>> orderedModules = new ArrayList<>();
        for (Object m : nextModules.values()) orderedModules.add(Json.object(m));

        Facts.Result result = Facts.assembleResult(root, orderedFiles, orderedModules, List.of(), sarifFile, selected, config);
        saveCache(cacheFile, Json.obj(
            "formatVersion", FORMAT_VERSION, "analyzerVersion", Facts.VERSION, "configFingerprint", cfgFP,
            "files", nextFiles, "modules", new LinkedHashMap<>(nextModules)));
        return result;
    }
}
