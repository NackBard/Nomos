package analyzer

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeGoFiles(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for rel, content := range files {
		full := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func runCleanGo(t *testing.T, root string, selected map[string]bool) (string, string, bool) {
	t.Helper()
	sarif := filepath.Join(t.TempDir(), "clean.sarif")
	cfg, _ := LoadConfig("")
	inc, exc := cfg.Scope()
	p, err := Load(root, inc, exc)
	if err != nil {
		t.Fatal(err)
	}
	res, err := Analyze(p, Options{Root: root, Sarif: sarif, Selected: selected, Config: cfg})
	if err != nil {
		t.Fatal(err)
	}
	sarifBytes, err := os.ReadFile(sarif)
	if err != nil {
		t.Fatal(err)
	}
	facts := strings.ReplaceAll(string(res.Facts), sarif, "<SARIF>")
	// Also normalize escaped backslashes on Windows inside JSON.
	escaped, _ := json.Marshal(sarif)
	facts = strings.ReplaceAll(facts, string(escaped), `"<SARIF>"`)
	return facts, string(sarifBytes), res.Partial
}

func runCachedGo(t *testing.T, root, cacheDir string, changed []string, selected map[string]bool) (string, string, bool) {
	t.Helper()
	sarif := filepath.Join(t.TempDir(), "cached.sarif")
	cfg, _ := LoadConfig("")
	hint := map[string]bool{}
	for _, c := range changed {
		hint[c] = true
	}
	res, empty, err := AnalyzeWithCache(root, Options{Root: root, Sarif: sarif, Selected: selected, Config: cfg}, cacheDir, hint)
	if err != nil || empty {
		t.Fatalf("cache run failed: empty=%v err=%v", empty, err)
	}
	sarifBytes, err := os.ReadFile(sarif)
	if err != nil {
		t.Fatal(err)
	}
	facts := strings.ReplaceAll(string(res.Facts), sarif, "<SARIF>")
	escaped, _ := json.Marshal(sarif)
	facts = strings.ReplaceAll(facts, string(escaped), `"<SARIF>"`)
	return facts, string(sarifBytes), res.Partial
}

func assertSameGo(t *testing.T, label, root, cacheDir string, changed []string, selected map[string]bool) {
	t.Helper()
	af, as, ap := runCachedGo(t, root, cacheDir, changed, selected)
	ef, es, ep := runCleanGo(t, root, selected)
	if ap != ep {
		t.Fatalf("%s: partial mismatch: got %v want %v", label, ap, ep)
	}
	if af != ef {
		t.Fatalf("%s: facts differ from clean run", label)
	}
	if as != es {
		t.Fatalf("%s: sarif differs from clean run", label)
	}
}

func TestManifestDeclaresIncremental(t *testing.T) {
	data, err := Manifest()
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	if m["schemaVersion"] != "1.3.0" {
		t.Fatalf("expected manifest 1.3.0, got %v", m["schemaVersion"])
	}
	caps := m["capabilities"].(map[string]any)
	if caps["incremental"] != true {
		t.Fatalf("expected capabilities.incremental=true, got %v", caps["incremental"])
	}
}

func TestIncrementalCacheMatchesCleanRuns(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "proj")
	cacheDir := filepath.Join(tmp, "cache")

	writeGoFiles(t, root, map[string]string{
		"go.mod": "module example.com/app\n\ngo 1.22\n",
		"core/base.go": "package core\n\ntype Greeter interface {\n\tGreet(name string) string\n}\n\nfunc Helper(x int) int { return x + 1 }\n",
		"svc/service.go": "package svc\n\nimport \"example.com/app/core\"\n\ntype Service struct{}\n\nfunc (Service) Greet(name string) string { return name }\nfunc Run(x int) int { return core.Helper(x) }\n",
		"leafa/a.go": "package leafa\n\nfunc WorkA(n int) int { return n * 2 }\n",
		"leafb/b.go": "package leafb\n\nfunc WorkB(n int) int { return n * 3 }\n",
		"leafc/c.go": "package leafc\n\nfunc WorkC(n int) int { return n * 4 }\n",
	})

	assertSameGo(t, "cold cache", root, cacheDir, nil, nil)
	assertSameGo(t, "warm hit", root, cacheDir, nil, nil)

	writeGoFiles(t, root, map[string]string{
		"leafa/a.go": "package leafa\n\nfunc WorkA(n int) int {\n\tif n > 0 {\n\t\tif n > 1 {\n\t\t\tif n > 2 {\n\t\t\t\tif n > 3 {\n\t\t\t\t\treturn n\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n\treturn n * 2\n}\n",
	})
	assertSameGo(t, "leaf edit", root, cacheDir, []string{"leafa/a.go"}, nil)

	writeGoFiles(t, root, map[string]string{
		"leafb/b.go": "package leafb\n\nfunc WorkB(n int) int { return n + 100 }\n",
	})
	assertSameGo(t, "external edit", root, cacheDir, nil, nil)

	writeGoFiles(t, root, map[string]string{
		"core/base.go": "package core\n\ntype Greeter interface {\n\tGreet(name string) string\n}\n\nfunc Helper(x int) int {\n\ts := 0\n\tfor i := 0; i < x; i++ {\n\t\tfor j := 0; j < x; j++ {\n\t\t\ts += i + j\n\t\t}\n\t}\n\treturn s\n}\n",
	})
	assertSameGo(t, "dependency edit", root, cacheDir, []string{"core/base.go"}, nil)

	writeGoFiles(t, root, map[string]string{
		"core/base.go": "package core\n\ntype Greeter interface {\n\tGreet(name string) string\n\tBye()\n}\n\nfunc Helper(x int) int { return x + 1 }\n",
	})
	assertSameGo(t, "interface change", root, cacheDir, []string{"core/base.go"}, nil)

	writeGoFiles(t, root, map[string]string{
		"leafd/d.go": "package leafd\n\nfunc WorkD(n int) int { return n * 5 }\n",
	})
	assertSameGo(t, "file addition", root, cacheDir, []string{"leafd/d.go"}, nil)
	if err := os.Remove(filepath.Join(root, "leafd", "d.go")); err != nil {
		t.Fatal(err)
	}
	assertSameGo(t, "file deletion", root, cacheDir, []string{"leafd/d.go"}, nil)

	subset := map[string]bool{"CC001": true, "MNT001": true}
	assertSameGo(t, "selected rules change", root, cacheDir, nil, subset)

	entries, _ := os.ReadDir(cacheDir)
	for _, e := range entries {
		_ = os.WriteFile(filepath.Join(cacheDir, e.Name()), []byte("{corrupt"), 0o644)
	}
	assertSameGo(t, "corrupted cache fallback", root, cacheDir, nil, nil)
}
