package analyzer

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
)

const cacheFormatVersion = 1

type cachedDirectives struct {
	File  []string         `json:"file"`
	Lines map[int][]string `json:"lines"`
}

type cachedFile struct {
	Path        string           `json:"path"`
	Dir         string           `json:"dir"`
	Lines       int              `json:"lines"`
	Loc         int              `json:"loc"`
	Module      string           `json:"module,omitempty"`
	Broken      bool             `json:"broken"`
	Directives  cachedDirectives `json:"directives"`
	CloneTokens []cloneToken     `json:"cloneTokens"`
	FileHash    string           `json:"fileHash,omitempty"`
	MtimeNs     int64            `json:"mtimeNs,omitempty"`
	Size        int64            `json:"size,omitempty"`
}

type cachedTypeMeta struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Kind  string `json:"kind"`
	Place Place  `json:"place"`
}

type cachedFnMeta struct {
	ID    string `json:"id"`
	Place Place  `json:"place"`
}

type cachedModule struct {
	ID               string           `json:"id"`
	Name             string           `json:"name"`
	Dir              string           `json:"dir"`
	Files            []string         `json:"files"`
	HasInterface     bool             `json:"hasInterface"`
	InterfaceHash    string           `json:"interfaceHash,omitempty"`
	HasStruct        bool             `json:"hasStruct"`
	TypeMeta         []cachedTypeMeta `json:"typeMeta"`
	FreeFnMeta       []cachedFnMeta   `json:"freeFnMeta"`
	Types            []factsType      `json:"types"`
	Functions        []factsFunction  `json:"functions"`
	Edges            []Edge           `json:"edges"`
	Evidence         []Evidence       `json:"evidence"`
	ActiveParadigms  []string         `json:"activeParadigms"`
	LocalFindings    []Finding        `json:"localFindings"`
	BrokenFileErrors []string         `json:"-"`
}

type cacheState struct {
	FormatVersion     int                     `json:"formatVersion"`
	AnalyzerVersion   string                  `json:"analyzerVersion"`
	ConfigFingerprint string                  `json:"configFingerprint"`
	Semantic          bool                    `json:"semantic"`
	Files             map[string]cachedFile   `json:"files"`
	Modules           map[string]cachedModule `json:"modules"`
}

// ParseChangedList parses `--changed`: either `@path/to/list.txt` or a comma-separated list of relative paths.
func ParseChangedList(value string) map[string]bool {
	result := map[string]bool{}
	if value == "" {
		return result
	}
	var items []string
	if strings.HasPrefix(value, "@") {
		if data, err := os.ReadFile(value[1:]); err == nil {
			items = strings.Split(string(data), "\n")
		}
	} else {
		items = strings.Split(value, ",")
	}
	for _, raw := range items {
		clean := strings.TrimSpace(strings.ReplaceAll(raw, `\`, "/"))
		clean = strings.TrimPrefix(clean, "./")
		if clean != "" {
			result[clean] = true
		}
	}
	return result
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func cacheFilePath(cacheDir, root string) string {
	abs, err := filepath.Abs(root)
	if err != nil {
		abs = root
	}
	return filepath.Join(cacheDir, fmt.Sprintf("go-v%d-%s.json", cacheFormatVersion, sha256Hex([]byte(abs))[:16]))
}

func computeConfigFingerprint(root string, options Options, goMods []string) string {
	h := sha256.New()
	fmt.Fprintf(h, "v=%d\x00av=%s\x00", cacheFormatVersion, Version)
	selected := []string{}
	if options.Selected != nil {
		for k, v := range options.Selected {
			if v {
				selected = append(selected, k)
			}
		}
		sort.Strings(selected)
	}
	cfgBytes, _ := json.Marshal(map[string]any{
		"config":   options.Config,
		"selected": selected,
		"hasSel":   options.Selected != nil,
	})
	h.Write(cfgBytes)
	for _, rel := range goMods {
		h.Write([]byte("\x00gomod:" + rel + "="))
		if data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(rel))); err == nil {
			h.Write([]byte(sha256Hex(data)))
		} else {
			h.Write([]byte("missing"))
		}
	}
	if report, ok := options.Config.Rules["MNT004"].Threshold["report"].(string); ok && report != "" {
		h.Write([]byte("\x00cov:"))
		if data, err := os.ReadFile(filepath.Join(root, report)); err == nil {
			h.Write([]byte(sha256Hex(data)))
		} else {
			h.Write([]byte("missing"))
		}
	}
	return hex.EncodeToString(h.Sum(nil))
}

func loadCacheState(file string) *cacheState {
	data, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	var state cacheState
	if err := json.Unmarshal(data, &state); err != nil {
		return nil
	}
	if state.FormatVersion != cacheFormatVersion || state.AnalyzerVersion != Version || state.ConfigFingerprint == "" || state.Files == nil || state.Modules == nil {
		return nil
	}
	return &state
}

func saveCacheState(file string, state *cacheState) {
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return
	}
	data, err := json.Marshal(state)
	if err != nil {
		return
	}
	tmp := fmt.Sprintf("%s.%d.tmp", file, os.Getpid())
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return
	}
	_ = os.Rename(tmp, file)
}

func interfaceInfo(m *Module) (bool, string) {
	h := sha256.New()
	has := false
	for _, t := range m.Types {
		if t.Kind != "interface" {
			continue
		}
		has = true
		fmt.Fprintf(h, "%s:", t.ID)
		for _, method := range t.Methods {
			fmt.Fprintf(h, "%s,", method.Name)
		}
		h.Write([]byte{0})
	}
	if !has {
		return false, ""
	}
	return true, hex.EncodeToString(h.Sum(nil))
}

func extractCachedState(p *Project, options Options, onlyModules map[string]bool) (map[string]cachedFile, map[string]cachedModule) {
	config := options.Config
	r := &run{p: p, config: config, ran: map[string]SpecRule{}, active: map[string]map[string]bool{}, onlyModules: onlyModules}
	r.edges = p.Edges()
	r.graphs = p.Build(r.edges)
	r.estimate = p.TimeEstimates()
	pure := p.PureFunctions()
	enabled := config.EnabledParadigms()

	evidence := map[string][]Evidence{}
	shown := map[string][]string{}
	for _, m := range p.Modules {
		if onlyModules != nil && !onlyModules[m.ID] {
			continue
		}
		evidence[m.ID] = p.CollectEvidence(m, pure)
		shown[m.ID] = ActiveParadigms(evidence[m.ID])
		r.active[m.ID] = map[string]bool{}
		for _, paradigm := range shown[m.ID] {
			r.active[m.ID][paradigm] = enabled[paradigm]
		}
	}

	rules := SpecRules()
	supported := set(Supported...)
	outsidePractices := config.OutsidePractices()
	for _, rule := range rules {
		if !supported[rule.ID] || globalRules[rule.ID] {
			continue
		}
		explicit := config.Rules[rule.ID].Enabled
		byConfig := explicit != nil && !*explicit || (options.Selected != nil && !options.Selected[rule.ID])
		_, outside := outsidePractices[rule.ID]
		outside = outside && explicit == nil
		anyEnabled := len(rule.Paradigms) == 0
		for _, paradigm := range rule.Paradigms {
			anyEnabled = anyEnabled || enabled[paradigm]
		}
		if byConfig || outside || !anyEnabled {
			continue
		}
		r.rule = rule
		r.ran[rule.ID] = rule
		detectors[rule.ID](r)
	}

	edgesByMod := map[string][]Edge{}
	for _, e := range r.edges {
		modID := ""
		if e.Kind == "import" {
			modID = e.From
		} else if mod := r.graphs.ModuleOf[e.From]; mod != nil {
			modID = mod.ID
		}
		if modID == "" || (onlyModules != nil && !onlyModules[modID]) {
			continue
		}
		edgesByMod[modID] = append(edgesByMod[modID], e)
	}

	fileMod := map[string]string{}
	for _, f := range p.Files {
		if f.Module != nil {
			fileMod[f.Path] = f.Module.ID
		}
	}
	findingsByMod := map[string][]Finding{}
	for _, f := range r.findings {
		modID := f.Module
		if modID == "" {
			modID = fileMod[f.Place.File]
		}
		if onlyModules != nil && !onlyModules[modID] {
			continue
		}
		findingsByMod[modID] = append(findingsByMod[modID], f)
	}

	filesOut := map[string]cachedFile{}
	for _, f := range p.Files {
		modID := ""
		if f.Module != nil {
			modID = f.Module.ID
		}
		if onlyModules != nil && modID != "" && !onlyModules[modID] {
			continue
		}
		linesCopy := map[int][]string{}
		if f.Directives != nil {
			for k, v := range f.Directives.lines {
				linesCopy[k] = append([]string{}, v...)
			}
		}
		var fileDirs []string
		if f.Directives != nil {
			fileDirs = append([]string{}, f.Directives.file...)
		}
		filesOut[f.Path] = cachedFile{
			Path:        f.Path,
			Dir:         path.Dir(f.Path),
			Lines:       f.Lines,
			Loc:         f.Loc,
			Module:      modID,
			Broken:      f.Broken,
			Directives:  cachedDirectives{File: fileDirs, Lines: linesCopy},
			CloneTokens: normalized(f),
		}
	}

	allTypes := r.factsTypes()
	typesByMod := map[string][]factsType{}
	for _, t := range allTypes {
		if onlyModules != nil && !onlyModules[t.Module] {
			continue
		}
		typesByMod[t.Module] = append(typesByMod[t.Module], t)
	}
	allFns := r.factsFunctions()
	fnsByMod := map[string][]factsFunction{}
	for _, f := range allFns {
		if onlyModules != nil && !onlyModules[f.Module] {
			continue
		}
		fnsByMod[f.Module] = append(fnsByMod[f.Module], f)
	}

	modsOut := map[string]cachedModule{}
	for _, m := range p.Modules {
		if onlyModules != nil && !onlyModules[m.ID] {
			continue
		}
		names := make([]string, 0, len(m.Files))
		for _, f := range m.Files {
			names = append(names, f.Path)
		}
		sort.Strings(names)
		typeMeta := make([]cachedTypeMeta, 0, len(m.Types))
		hasStruct := false
		for _, t := range m.Types {
			typeMeta = append(typeMeta, cachedTypeMeta{ID: t.ID, Name: t.Name, Kind: t.Kind, Place: t.Place})
			if t.Kind == "struct" {
				hasStruct = true
			}
		}
		fnMeta := make([]cachedFnMeta, 0, len(m.Functions))
		for _, f := range m.Functions {
			fnMeta = append(fnMeta, cachedFnMeta{ID: f.ID, Place: f.Place})
		}
		hasIface, ifaceHash := interfaceInfo(m)
		modsOut[m.ID] = cachedModule{
			ID:              m.ID,
			Name:            m.Name,
			Dir:             m.Dir,
			Files:           names,
			HasInterface:    hasIface,
			InterfaceHash:   ifaceHash,
			HasStruct:       hasStruct,
			TypeMeta:        typeMeta,
			FreeFnMeta:      fnMeta,
			Types:           typesByMod[m.ID],
			Functions:       fnsByMod[m.ID],
			Edges:           edgesByMod[m.ID],
			Evidence:        nonNil(evidence[m.ID]),
			ActiveParadigms: nonNilStrings(shown[m.ID]),
			LocalFindings:   findingsByMod[m.ID],
		}
	}
	return filesOut, modsOut
}

func assembleResult(orderedFiles []cachedFile, orderedModules []cachedModule, semantic bool, options Options) (*Result, error) {
	config := options.Config
	synth := &Project{
		Root:      options.Root,
		Types:     map[string]*Type{},
		Functions: map[string]*Function{},
		Semantic:  semantic,
	}
	fileByPath := map[string]*File{}
	for _, cf := range orderedFiles {
		dir := &directives{file: append([]string{}, cf.Directives.File...), lines: map[int][]string{}}
		for k, v := range cf.Directives.Lines {
			dir.lines[k] = append([]string{}, v...)
		}
		f := &File{
			Path:        cf.Path,
			Lines:       cf.Lines,
			Loc:         cf.Loc,
			CloneTokens: cf.CloneTokens,
			Directives:  dir,
			Broken:      cf.Broken,
		}
		synth.Files = append(synth.Files, f)
		fileByPath[cf.Path] = f
	}

	allEdges := []Edge{}
	for _, cm := range orderedModules {
		m := &Module{ID: cm.ID, Name: cm.Name, Dir: cm.Dir}
		for _, p := range cm.Files {
			if f := fileByPath[p]; f != nil {
				f.Module = m
				m.Files = append(m.Files, f)
			}
		}
		for _, tm := range cm.TypeMeta {
			t := &Type{ID: tm.ID, Name: tm.Name, Module: m, Kind: tm.Kind, Place: tm.Place}
			m.Types = append(m.Types, t)
			synth.Types[t.ID] = t
		}
		for _, fm := range cm.FreeFnMeta {
			fn := &Function{ID: fm.ID, Module: m, Place: fm.Place}
			m.Functions = append(m.Functions, fn)
			synth.Functions[fn.ID] = fn
		}
		synth.Modules = append(synth.Modules, m)
		allEdges = append(allEdges, cm.Edges...)
	}

	r := &run{p: synth, config: config, ran: map[string]SpecRule{}, active: map[string]map[string]bool{}}
	r.edges = allEdges
	r.graphs = synth.Build(allEdges)
	enabled := config.EnabledParadigms()
	if report, ok := config.Rules["MNT004"].Threshold["report"].(string); ok && report != "" {
		if coverage, err := LoadCoverage(filepath.Join(options.Root, report)); err == nil {
			r.coverage = coverage
		}
	}

	shown := map[string][]string{}
	evidence := map[string][]Evidence{}
	for _, cm := range orderedModules {
		evidence[cm.ID] = cm.Evidence
		shown[cm.ID] = cm.ActiveParadigms
		r.active[cm.ID] = map[string]bool{}
		for _, paradigm := range cm.ActiveParadigms {
			r.active[cm.ID][paradigm] = enabled[paradigm]
		}
		r.findings = append(r.findings, cm.LocalFindings...)
	}

	rules := SpecRules()
	supported := set(Supported...)
	outsidePractices := config.OutsidePractices()
	skips := []skipped{}
	categories := map[string]bool{}
	inputs := map[string]bool{"layer-config": len(config.Layers) > 0, "coverage-report": r.coverage != nil}
	for _, rule := range rules {
		if !supported[rule.ID] {
			if !strings.Contains(rule.ID, ".") {
				skips = append(skips, skipped{rule.ID, "", "not-supported", "Rule is not implemented for Go"})
			}
			continue
		}
		explicit := config.Rules[rule.ID].Enabled
		byConfig := explicit != nil && !*explicit || (options.Selected != nil && !options.Selected[rule.ID])
		practiceMessage, outside := outsidePractices[rule.ID]
		outside = outside && explicit == nil
		off := byConfig || outside
		anyEnabled := len(rule.Paradigms) == 0
		for _, paradigm := range rule.Paradigms {
			anyEnabled = anyEnabled || enabled[paradigm]
		}
		if !anyEnabled {
			skips = append(skips, skipped{rule.ID, "", "disabled-by-config", "Rule needs paradigm " + strings.Join(sortedStrings(rule.Paradigms), " or ") + ", which is off for this language; 'paradigms' in nomos.json selects them"})
		} else if byConfig {
			skips = append(skips, skipped{rule.ID, "", "disabled-by-config", "Rule is off by nomos.json or by --rules"})
		} else if outside {
			skips = append(skips, skipped{rule.ID, "", "disabled-by-config", practiceMessage})
		}
		if off || !anyEnabled {
			continue
		}
		r.rule = rule
		r.ran[rule.ID] = rule
		categories[rule.Category] = true
		if globalRules[rule.ID] {
			detectors[rule.ID](r)
		}
		for _, input := range rule.Requires {
			if !inputs[input] {
				skips = append(skips, skipped{rule.ID, "", "missing-input", "Rule not applied: no " + input + " in the configuration"})
			}
		}
	}
	for _, rule := range rules {
		if !supported[rule.ID] || len(rule.Paradigms) == 0 {
			continue
		}
		_, ran := r.ran[rule.ID]
		for _, m := range synth.Modules {
			applies, isActive := false, false
			for _, paradigm := range rule.Paradigms {
				for _, own := range shown[m.ID] {
					if own == paradigm {
						applies = true
						isActive = isActive || enabled[paradigm]
					}
				}
			}
			if !applies {
				skips = append(skips, skipped{rule.ID, m.ID, "paradigm-not-detected", notApplicable(rule.Paradigms[0])})
			} else if ran && !isActive {
				skips = append(skips, skipped{rule.ID, m.ID, "disabled-by-config", "Rule not applied: every paradigm the module shows for it is off for this language"})
			}
		}
	}
	sort.SliceStable(skips, func(i, j int) bool {
		a, b := skips[i], skips[j]
		if a.RuleID != b.RuleID {
			return a.RuleID < b.RuleID
		}
		if a.Module != b.Module {
			return a.Module < b.Module
		}
		return a.Reason < b.Reason
	})

	byFile := map[string]*Module{}
	for _, f := range synth.Files {
		byFile[f.Path] = f.Module
	}
	findings, suppressed := synth.suppress(sortFindings(r.findings))
	for i := range findings {
		if findings[i].Module == "" && byFile[findings[i].Place.File] != nil {
			findings[i].Module = byFile[findings[i].Place.File].ID
		}
	}
	categoryList := sortedKeys(categories)

	files := []factsFile{}
	diagnostics := []diagnostic{}
	partial := false
	for _, f := range synth.Files {
		entry := factsFile{Path: f.Path, Lines: f.Lines, Loc: f.Loc, Parsed: !f.Broken}
		if f.Module != nil {
			entry.Module = f.Module.ID
		}
		if r.coverage != nil {
			entry.Coverage = r.coverage.Percent(f.Path)
		}
		files = append(files, entry)
		if f.Broken {
			partial = true
			diagnostics = append(diagnostics, diagnostic{"warning", "Syntax errors: declarations in this file may be missing from the facts.", f.Path, "syntax-error"})
		}
	}
	if suppressed > 0 {
		diagnostics = append(diagnostics, diagnostic{"info", fmt.Sprintf("%d finding(s) suppressed by directives.", suppressed), "", "suppressed"})
	}
	if !synth.Semantic {
		diagnostics = append(diagnostics, diagnostic{"warning", "The standard library could not be loaded: symbols are partly unresolved.", "", "no-stdlib"})
	}

	modules := []factsModule{}
	total, totalLoc := 0.0, 0
	for _, m := range synth.Modules {
		loc := 0
		names := []string{}
		for _, f := range m.Files {
			loc += f.Loc
			names = append(names, f.Path)
		}
		sort.Strings(names)
		own := []Finding{}
		for _, f := range findings {
			if f.Module == m.ID {
				own = append(own, f)
			}
		}
		score := r.score(loc, own, categoryList)
		total += score.Score * float64(loc)
		totalLoc += loc
		shownScore := score
		shownScore.Score = round(score.Score, 1)
		ca, ce, instability, abstractness, distance := r.martin(m)
		modules = append(modules, factsModule{m.ID, m.Name, names, loc,
			metrics{"ca": count(ca), "ce": count(ce), "instability": instability, "abstractness": abstractness, "distance": distance},
			nonNil(evidence[m.ID]), nonNilStrings(shown[m.ID]), &shownScore})
	}
	projectScore := 100.0
	if totalLoc > 0 {
		projectScore = total / float64(totalLoc)
	}
	projectCategories := []categoryScore{}
	for _, category := range categoryList {
		projectCategories = append(projectCategories, r.score(max(totalLoc, 1), findingsIn(findings, category), []string{category}).Categories[0])
	}
	project := health{round(projectScore, 1), projectCategories, []string{fmt.Sprintf("Mean of %d module score(s), weighted by lines of code (%d total).", len(modules), totalLoc)}}

	types := []factsType{}
	for _, cm := range orderedModules {
		for _, t := range cm.Types {
			mCopy := metrics{}
			for k, v := range t.Metrics {
				mCopy[k] = v
			}
			mCopy["blastRadius"] = count(r.graphs.Radius[t.ID])
			t.Metrics = mCopy
			types = append(types, t)
		}
	}
	sort.Slice(types, func(i, j int) bool { return types[i].ID < types[j].ID })

	functions := []factsFunction{}
	for _, cm := range orderedModules {
		for _, fn := range cm.Functions {
			mCopy := metrics{}
			for k, v := range fn.Metrics {
				mCopy[k] = v
			}
			unit := fn.Type
			if unit == "" {
				unit = fn.ID
			}
			mCopy["blastRadius"] = count(r.graphs.Radius[unit])
			fn.Metrics = mCopy
			functions = append(functions, fn)
		}
	}
	sort.Slice(functions, func(i, j int) bool { return functions[i].ID < functions[j].ID })

	document := map[string]any{
		"schemaVersion": factsVersion,
		"analyzer":      map[string]any{"name": Name, "version": Version, "language": Language, "semantic": synth.Semantic},
		"files":         files, "modules": modules,
		"types": types, "functions": functions,
		"dependencies": r.factsDependencies(), "cycles": r.factsCycles(),
		"health": project, "skippedRules": skips, "diagnostics": diagnostics,
	}
	if options.Sarif != "" {
		text, err := r.sarif(findings)
		if err != nil {
			return nil, err
		}
		if err := os.WriteFile(options.Sarif, text, 0o644); err != nil {
			return nil, err
		}
		document["checks"] = map[string]any{"sarifFile": options.Sarif, "resultCount": len(findings)}
	}
	text, err := encode(document)
	return &Result{text, findings, partial}, err
}

func fileMeta(full string) (hash string, mtimeNs int64, size int64, err error) {
	st, err := os.Stat(full)
	if err != nil {
		return "", 0, 0, err
	}
	data, err := os.ReadFile(full)
	if err != nil {
		return "", 0, 0, err
	}
	return sha256Hex(data), st.ModTime().UnixNano(), st.Size(), nil
}

func checkFileChanged(full string, prev *cachedFile, hinted bool) (changed bool, hash string, mtimeNs int64, size int64, metaUpdated bool, err error) {
	st, err := os.Stat(full)
	if err != nil {
		return true, "", 0, 0, false, err
	}
	mtimeNs = st.ModTime().UnixNano()
	size = st.Size()
	if prev != nil && !hinted && prev.MtimeNs == mtimeNs && prev.Size == size {
		return false, prev.FileHash, mtimeNs, size, false, nil
	}
	data, err := os.ReadFile(full)
	if err != nil {
		return true, "", mtimeNs, size, false, err
	}
	hash = sha256Hex(data)
	if prev != nil && prev.FileHash == hash {
		return false, hash, mtimeNs, size, prev.MtimeNs != mtimeNs || prev.Size != size, nil
	}
	return true, hash, mtimeNs, size, true, nil
}

func runFullAndCache(root string, rels []string, options Options, cacheFile, cfgFP string) (*Result, error) {
	project, err := LoadSubset(root, rels)
	if err != nil {
		return nil, err
	}
	filesMap, modsMap := extractCachedState(project, options, nil)
	orderedFiles := make([]cachedFile, 0, len(project.Files))
	for _, f := range project.Files {
		cf := filesMap[f.Path]
		if hash, mtimeNs, size, statErr := fileMeta(filepath.Join(root, filepath.FromSlash(f.Path))); statErr == nil {
			cf.FileHash, cf.MtimeNs, cf.Size = hash, mtimeNs, size
			filesMap[f.Path] = cf
		}
		orderedFiles = append(orderedFiles, cf)
	}
	orderedMods := make([]cachedModule, 0, len(project.Modules))
	for _, m := range project.Modules {
		orderedMods = append(orderedMods, modsMap[m.ID])
	}
	res, err := assembleResult(orderedFiles, orderedMods, project.Semantic, options)
	if err != nil {
		return nil, err
	}
	saveCacheState(cacheFile, &cacheState{
		FormatVersion: cacheFormatVersion, AnalyzerVersion: Version, ConfigFingerprint: cfgFP,
		Semantic: project.Semantic, Files: filesMap, Modules: modsMap,
	})
	return res, nil
}

// AnalyzeWithCache performs package-level incremental analysis with `--cache` and optional `--changed` (D-071).
func AnalyzeWithCache(root string, options Options, cacheDir string, changedHint map[string]bool) (*Result, bool, error) {
	include, exclude := options.Config.Scope()
	rels, goMods, err := Discover(root, include, exclude)
	if err != nil {
		return nil, false, err
	}
	if len(rels) == 0 {
		return nil, true, nil
	}
	cfgFP := computeConfigFingerprint(root, options, goMods)
	cacheFile := cacheFilePath(cacheDir, root)
	cached := loadCacheState(cacheFile)
	if cached == nil || cached.ConfigFingerprint != cfgFP {
		res, runErr := runFullAndCache(root, rels, options, cacheFile, cfgFP)
		return res, false, runErr
	}

	relSet := map[string]bool{}
	for _, rel := range rels {
		relSet[rel] = true
	}
	deletedRels := map[string]bool{}
	for rel := range cached.Files {
		if !relSet[rel] {
			deletedRels[rel] = true
		}
	}

	changedRels := map[string]bool{}
	type meta struct {
		hash    string
		mtimeNs int64
		size    int64
	}
	freshMeta := map[string]meta{}
	anyMetaUpdated := false
	for _, rel := range rels {
		var prevPtr *cachedFile
		if prev, ok := cached.Files[rel]; ok {
			p := prev
			prevPtr = &p
		}
		changed, hash, mtimeNs, size, metaUp, statErr := checkFileChanged(filepath.Join(root, filepath.FromSlash(rel)), prevPtr, changedHint[rel])
		if statErr != nil {
			res, runErr := runFullAndCache(root, rels, options, cacheFile, cfgFP)
			return res, false, runErr
		}
		freshMeta[rel] = meta{hash, mtimeNs, size}
		if metaUp {
			anyMetaUpdated = true
		}
		if changed || prevPtr == nil {
			changedRels[rel] = true
		}
	}

	// 1. Exact cache hit.
	if len(changedRels) == 0 && len(deletedRels) == 0 {
		orderedFiles := make([]cachedFile, 0, len(rels))
		for _, rel := range rels {
			cf := cached.Files[rel]
			if anyMetaUpdated {
				m := freshMeta[rel]
				cf.MtimeNs, cf.Size = m.mtimeNs, m.size
				cached.Files[rel] = cf
			}
			orderedFiles = append(orderedFiles, cf)
		}
		modIDs := sortedKeys(cached.Modules)
		orderedMods := make([]cachedModule, 0, len(modIDs))
		for _, id := range modIDs {
			orderedMods = append(orderedMods, cached.Modules[id])
		}
		if anyMetaUpdated {
			saveCacheState(cacheFile, cached)
		}
		res, err := assembleResult(orderedFiles, orderedMods, cached.Semantic, options)
		return res, false, err
	}

	// 2. Map directories to cached modules and build reverse/forward dependency graphs.
	modByDir := map[string]string{}
	modByUnit := map[string]string{}
	for id, m := range cached.Modules {
		modByDir[m.Dir] = id
		for _, t := range m.TypeMeta {
			modByUnit[t.ID] = id
		}
		for _, f := range m.FreeFnMeta {
			modByUnit[f.ID] = id
		}
	}
	reverseDeps := map[string]map[string]bool{}
	forwardDeps := map[string]map[string]bool{}
	for id, m := range cached.Modules {
		for _, e := range m.Edges {
			if e.External {
				continue
			}
			target := ""
			if e.Kind == "import" {
				target = e.To
			} else {
				target = modByUnit[e.To]
			}
			if target == "" || target == id {
				continue
			}
			if reverseDeps[target] == nil {
				reverseDeps[target] = map[string]bool{}
			}
			reverseDeps[target][id] = true
			if forwardDeps[id] == nil {
				forwardDeps[id] = map[string]bool{}
			}
			forwardDeps[id][target] = true
		}
	}

	dirtyDirs := map[string]bool{}
	dirtyMods := map[string]bool{}
	queue := []string{}
	for rel := range changedRels {
		d := path.Dir(rel)
		dirtyDirs[d] = true
		if id, ok := modByDir[d]; ok && !dirtyMods[id] {
			dirtyMods[id] = true
			queue = append(queue, id)
		}
	}
	for rel := range deletedRels {
		d := path.Dir(rel)
		dirtyDirs[d] = true
		if id, ok := modByDir[d]; ok {
			if cached.Modules[id].HasInterface {
				res, runErr := runFullAndCache(root, rels, options, cacheFile, cfgFP)
				return res, false, runErr
			}
			if !dirtyMods[id] {
				dirtyMods[id] = true
				queue = append(queue, id)
			}
		}
	}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		for dep := range reverseDeps[cur] {
			if !dirtyMods[dep] {
				dirtyMods[dep] = true
				dirtyDirs[cached.Modules[dep].Dir] = true
				queue = append(queue, dep)
			}
		}
	}

	if len(cached.Modules) > 4 && len(dirtyMods) >= int(math.Ceil(float64(len(cached.Modules))*0.75)) {
		res, runErr := runFullAndCache(root, rels, options, cacheFile, cfgFP)
		return res, false, runErr
	}

	// 3. Forward closure of dirty packages so go/types resolves every imported project package.
	loadDirs := map[string]bool{}
	for d := range dirtyDirs {
		loadDirs[d] = true
	}
	loadMods := map[string]bool{}
	fqueue := []string{}
	for id := range dirtyMods {
		loadMods[id] = true
		fqueue = append(fqueue, id)
	}
	for len(fqueue) > 0 {
		cur := fqueue[0]
		fqueue = fqueue[1:]
		for dep := range forwardDeps[cur] {
			if !loadMods[dep] {
				loadMods[dep] = true
				loadDirs[cached.Modules[dep].Dir] = true
				fqueue = append(fqueue, dep)
			}
		}
	}

	collectSubset := func(dirs map[string]bool) []string {
		out := []string{}
		for _, rel := range rels {
			if dirs[path.Dir(rel)] {
				out = append(out, rel)
			}
		}
		return out
	}

	subsetRels := collectSubset(loadDirs)
	freshFiles := map[string]cachedFile{}
	freshMods := map[string]cachedModule{}
	semantic := cached.Semantic
	if len(subsetRels) > 0 {
		sub, loadErr := LoadSubset(root, subsetRels)
		if loadErr != nil {
			return nil, false, loadErr
		}
		// Lazy interface loading for `satisfies` only when a dirty package actually defines a struct.
		needsIfaces := false
		for _, m := range sub.Modules {
			if dirtyDirs[m.Dir] {
				for _, t := range m.Types {
					if t.Kind == "struct" {
						needsIfaces = true
						break
					}
				}
			}
		}
		if needsIfaces {
			added := false
			for _, m := range cached.Modules {
				if m.HasInterface && !loadDirs[m.Dir] {
					loadDirs[m.Dir] = true
					added = true
				}
			}
			if added {
				subsetRels = collectSubset(loadDirs)
				sub, loadErr = LoadSubset(root, subsetRels)
				if loadErr != nil {
					return nil, false, loadErr
				}
			}
		}
		semantic = semantic && sub.Semantic
		subDirtyModIDs := map[string]bool{}
		for _, m := range sub.Modules {
			if dirtyDirs[m.Dir] {
				subDirtyModIDs[m.ID] = true
			}
		}
		freshFiles, freshMods = extractCachedState(sub, options, subDirtyModIDs)

		// Safety checks: new import to an unloaded cached package or interface change affecting untouched structs -> full fallback.
		hasUntouchedStruct := false
		for id, m := range cached.Modules {
			if !dirtyMods[id] && m.HasStruct {
				hasUntouchedStruct = true
				break
			}
		}
		for id, m := range freshMods {
			for _, e := range m.Edges {
				if e.Kind == "import" && e.External {
					if _, exists := cached.Modules[e.To]; exists && !loadMods[e.To] {
						res, runErr := runFullAndCache(root, rels, options, cacheFile, cfgFP)
						return res, false, runErr
					}
				}
			}
			prev, hadPrev := cached.Modules[id]
			ifaceChanged := (!hadPrev && m.HasInterface) || (hadPrev && (prev.HasInterface != m.HasInterface || prev.InterfaceHash != m.InterfaceHash))
			if ifaceChanged && hasUntouchedStruct {
				res, runErr := runFullAndCache(root, rels, options, cacheFile, cfgFP)
				return res, false, runErr
			}
		}
	}

	// 4. Merge fresh and cached files/modules and run shared global assembly.
	nextFiles := map[string]cachedFile{}
	orderedFiles := make([]cachedFile, 0, len(rels))
	for _, rel := range rels {
		m := freshMeta[rel]
		var cf cachedFile
		if fresh, ok := freshFiles[rel]; ok && dirtyDirs[path.Dir(rel)] {
			cf = fresh
			cf.FileHash, cf.MtimeNs, cf.Size = m.hash, m.mtimeNs, m.size
		} else if old, ok := cached.Files[rel]; ok && !dirtyDirs[path.Dir(rel)] {
			cf = old
			cf.MtimeNs, cf.Size = m.mtimeNs, m.size
		} else {
			res, runErr := runFullAndCache(root, rels, options, cacheFile, cfgFP)
			return res, false, runErr
		}
		nextFiles[rel] = cf
		orderedFiles = append(orderedFiles, cf)
	}

	nextMods := map[string]cachedModule{}
	for id, m := range cached.Modules {
		if !dirtyMods[id] && !dirtyDirs[m.Dir] {
			nextMods[id] = m
		}
	}
	for id, m := range freshMods {
		nextMods[id] = m
	}
	modIDs := sortedKeys(nextMods)
	orderedMods := make([]cachedModule, 0, len(modIDs))
	for _, id := range modIDs {
		orderedMods = append(orderedMods, nextMods[id])
	}

	res, err := assembleResult(orderedFiles, orderedMods, semantic, options)
	if err != nil {
		return nil, false, err
	}
	saveCacheState(cacheFile, &cacheState{
		FormatVersion: cacheFormatVersion, AnalyzerVersion: Version, ConfigFingerprint: cfgFP,
		Semantic: semantic, Files: nextFiles, Modules: nextMods,
	})
	return res, false, nil
}
