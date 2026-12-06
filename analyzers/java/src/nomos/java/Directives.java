package nomos.java;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The suppressions of one file (spec/suppressions.md). */
final class Directives {
    private static final Pattern DIRECTIVE = Pattern.compile("nomos-disable(-next-line|-line)?([ \\t,\\w.*]*)");
    private final List<String> file = new ArrayList<>();
    private final Map<Integer, List<String>> lines = new HashMap<>();

    /** Reads a comment spanning lines start to end. */
    void add(String comment, int start, int end) {
        Matcher m = DIRECTIVE.matcher(comment);
        if (!m.find()) return;
        List<String> ids = new ArrayList<>();
        for (String id : m.group(2).split("[ \\t,]+")) if (!id.isEmpty()) ids.add(id);
        if (ids.isEmpty()) ids.add("*");
        String form = m.group(1);
        if ("-line".equals(form)) lines.computeIfAbsent(start, k -> new ArrayList<>()).addAll(ids);
        else if ("-next-line".equals(form)) lines.computeIfAbsent(end + 1, k -> new ArrayList<>()).addAll(ids);
        else file.addAll(ids);
    }

    boolean covers(String rule, int line) {
        return matches(file, rule) || matches(lines.getOrDefault(line, List.of()), rule);
    }

    private static boolean matches(List<String> ids, String rule) {
        for (String id : ids) if (id.equals("*") || id.equalsIgnoreCase(rule)) return true;
        return false;
    }

    Map<String, Object> toJson() {
        List<Object> lineEntries = new ArrayList<>();
        List<Integer> keys = new ArrayList<>(lines.keySet());
        keys.sort(null);
        for (Integer k : keys) lineEntries.add(List.of(k, new ArrayList<>(lines.get(k))));
        return Json.obj("file", new ArrayList<>(file), "lines", lineEntries);
    }

    static Directives fromJson(Map<String, Object> data) {
        Directives d = new Directives();
        for (Object item : Json.array(data.get("file"))) if (item instanceof String s) d.file.add(s);
        for (Object entry : Json.array(data.get("lines"))) {
            List<Object> pair = Json.array(entry);
            if (pair.size() == 2 && pair.get(0) instanceof Number n) {
                List<String> ids = new ArrayList<>();
                for (Object id : Json.array(pair.get(1))) if (id instanceof String s) ids.add(s);
                d.lines.put(n.intValue(), ids);
            }
        }
        return d;
    }
}
