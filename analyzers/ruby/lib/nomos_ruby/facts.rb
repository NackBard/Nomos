# frozen_string_literal: true

require "json"
require "set"
require_relative "config"
require_relative "coverage"
require_relative "estimate"
require_relative "graph"
require_relative "metrics"
require_relative "paradigms"
require_relative "rules"
require_relative "structure"
require_relative "suppress"
require_relative "text"

# The manifest, facts and SARIF of one run.
module NomosRuby
  NAME = "nomos-ruby"
  VERSION = "0.1.0"
  FACTS_VERSION = "1.3.0"
  MANIFEST_VERSION = "1.3.0"
  LANGUAGE = "ruby"

  def self.manifest
    by_id = spec_rules.to_h { |r| [r["id"], r] }
    {
      "name" => NAME,
      "language" => LANGUAGE,
      "version" => VERSION,
      "schemaVersion" => MANIFEST_VERSION,
      "paradigms" => %w[concurrency functional oop structural],
      "files" => ["**/*.rb"],
      "capabilities" => { "semantic" => false, "supportedRules" => SUPPORTED, "partialAnalysis" => false, "sarif" => true, "incremental" => true },
      "rules" => SUPPORTED.map { |i| { "id" => i, "category" => by_id[i]["category"], "paradigms" => by_id[i]["paradigms"].sort, "title" => by_id[i]["title"] } }
    }
  end

  def self.not_applicable(paradigm)
    {
      "oop" => "OOP rule not applicable: module has no classes",
      "functional" => "Functional rule not applicable: module shows no functional style",
      "structural" => "Structural rule not applicable: module has no free functions or branching",
      "concurrency" => "Concurrency rule not applicable: module shows no concurrency primitives"
    }.fetch(paradigm) { "Rule for paradigm '#{paradigm}' not applicable: no evidence of it in the module" }
  end

  def self.level(severity)
    return "error" if severity == "critical"

    severity == "info" ? "note" : "warning"
  end

  def self.score(config, loc, findings, categories)
    weight = ->(c) { config.category_weights.fetch(c, 1) }
    total_weight = categories.sum { |c| weight.call(c) }
    kloc = [loc / 1000.0, config.min_kloc].max
    total = 0.0
    result = categories.map do |category|
      own = findings.select { |f| f.category == category }
      penalty = own.sum(0.0) { |f| config.severity_penalties.fetch(f.severity, 0) * config.confidence_factors.fetch(f.confidence, 0) }
      value = 100 * Math.exp(-penalty / kloc / config.decay_per_kloc)
      share = total_weight.positive? ? weight.call(category).to_f / total_weight : 0
      total += value * share
      { "category" => category, "score" => Texts.round_to(value, 1), "weight" => Texts.round_to(share, 3), "penalty" => Texts.round_to(penalty, 2), "findingCount" => own.size }
    end
    { "score" => total, "categories" => result, "explanation" => ["Weighted mean over #{categories.size} categories, normalized by #{format("%.3f", kloc)} KLOC."] }
  end

  # Whole floats are written as integers, like JavaScript writes them.
  def self.clean(value)
    case value
    when Hash then value.transform_values { |v| clean(v) }
    when Array then value.map { |v| clean(v) }
    when Float then value.finite? && value == value.floor ? value.to_i : value
    else value
    end
  end

  def self.json(document)
    # Empty arrays and objects as [] and {}: json 2.7 (Ruby 3.3) breaks them over lines, newer versions do not. A
    # string in JSON never holds a raw line break, so the pattern meets only the structure.
    JSON.pretty_generate(clean(document)).gsub(/\[\n\s*\n\s*\]/, "[]").gsub(/\{\n\s*\n\s*\}/, "{}") + "\n"
  end

  def self.serialize_edge(e)
    {
      "source" => e.source, "to" => e.to, "kind" => e.kind, "external" => e.external, "stdlib" => e.stdlib,
      "to_type" => e.to_type, "type_only" => e.type_only, "place" => e.place.to_h
    }
  end

  def self.deserialize_edge(d)
    pl = d["place"]
    Edge.new(
      d["source"], d["to"], d["kind"], d["external"], d["stdlib"], d["to_type"], d["type_only"],
      Place.new(pl["file"], pl["startLine"], pl["startColumn"], pl["endLine"], pl["endColumn"])
    )
  end

  def self.serialize_finding(f)
    {
      "rule" => f.rule, "severity" => f.severity, "confidence" => f.confidence, "category" => f.category,
      "place" => f.place.to_h, "message" => f.message, "explanation" => f.explanation,
      "module" => f.module, "entity" => f.entity, "measured" => f.measured,
      "message_text" => { "template" => f.message_text.template, "args" => f.message_text.args },
      "explanation_text" => { "template" => f.explanation_text.template, "args" => f.explanation_text.args }
    }
  end

  def self.deserialize_finding(d)
    pl = d["place"]
    mt = d["message_text"]
    et = d["explanation_text"]
    Finding.new(
      d["rule"], d["severity"], d["confidence"], d["category"],
      Place.new(pl["file"], pl["startLine"], pl["startColumn"], pl["endLine"], pl["endColumn"]),
      d["message"], d["explanation"], d["module"], d["entity"],
      Text.new(mt["template"], mt["args"]),
      Text.new(et["template"], et["args"]),
      d["measured"]
    )
  end

  # Extracts serializable per-file and per-module state plus local (non-global) findings for incremental caching (D-071).
  def self.extract_cached_state(p, selected, config, only_modules = nil)
    edges = collect_edges(p)
    graphs = build_graphs(p, edges)
    estimates = Estimates.time_estimates(p)
    run = Run.new(p, config, edges, graphs, estimates, only_modules)
    pure = Paradigms.pure_functions(p)
    enabled = config.enabled_paradigms

    modules = p.modules
    evidence = {}
    shown = {}
    modules.each do |ns|
      next if only_modules && !only_modules.include?(ns.id)

      evidence[ns.id] = Paradigms.collect_evidence(p, ns, pure)
      shown[ns.id] = Paradigms.active(evidence[ns.id])
      run.active[ns.id] = shown[ns.id].select { |x| enabled.include?(x) }
    end

    rules = spec_rules
    supported = SUPPORTED.to_set
    outside = config.outside_practices
    rules.each do |rule|
      rid = rule["id"]
      next unless supported.include?(rid) && !GLOBAL_RULES.include?(rid)

      explicit = (config.rules[rid] || {})["enabled"]
      by_config = explicit == false || (selected && !selected.include?(rid))
      practice_message = outside && explicit.nil? ? outside[rid] : nil
      any_enabled = rule["paradigms"].empty? || rule["paradigms"].any? { |x| enabled.include?(x) }
      next if by_config || practice_message || !any_enabled

      run.rule = rule
      run.ran[rid] = rule
      DETECTORS[rid].call(run)
    end

    edges_by_module = Hash.new { |h, k| h[k] = [] }
    edges.each do |e|
      mod_id = graphs.module_of[e.source]&.id
      next unless mod_id
      next if only_modules && !only_modules.include?(mod_id)

      edges_by_module[mod_id] << serialize_edge(e)
    end

    findings_by_module = Hash.new { |h, k| h[k] = [] }
    by_file_mod = p.files.to_h { |f| [f.path, f.module.id] }
    run.findings.each do |f|
      mod_id = (f.module && !f.module.empty?) ? f.module : by_file_mod[f.place.file]
      next unless mod_id
      next if only_modules && !only_modules.include?(mod_id)

      findings_by_module[mod_id] << serialize_finding(f)
    end

    cached_files = {}
    p.files.each do |f|
      next if only_modules && !only_modules.include?(f.module.id)

      cached_files[f.path] = {
        "path" => f.path, "lines" => f.lines, "loc" => f.loc, "module" => f.module.id, "broken" => f.broken,
        "directives" => f.directives.to_h, "normalized_tokens" => Detectors.normalize_file_tokens(f)
      }
    end

    cached_modules = {}
    modules.each do |ns|
      next if only_modules && !only_modules.include?(ns.id)

      mod_types = ns.types.map do |t|
        metrics = { "lines" => Metrics.line_span(t.place), "memberCount" => member_count(t),
                    "methodCount" => t.methods.count { |m| %w[method constructor].include?(m.kind) }, "blastRadius" => 0 }
        if t.kind == "class"
          metrics.merge!("dit" => Metrics.dit(p, t), "cbo" => run.cbo(t), "lcom4" => Metrics.lcom4(p, t), "wmc" => Metrics.wmc(t),
                         "atfd" => Metrics.atfd(p, t), "tcc" => Metrics.tcc(p, t))
        end
        entry = { "id" => t.id, "name" => t.name, "module" => t.namespace.id, "kind" => t.kind, "isAbstract" => t.is_abstract, "location" => t.place.to_h }
        own_members = Structure.members(p, t)
        entry["members"] = own_members if own_members
        entry["metrics"] = metrics
        entry
      end

      all_mod_fns = ns.functions + ns.types.flat_map(&:methods)
      mod_functions = all_mod_fns.map do |f|
        metrics = {
          "cyclomatic" => Metrics.cyclomatic(f), "maxNesting" => Metrics.max_nesting(f), "parameterCount" => Metrics.parameter_count(f),
          "lines" => Metrics.line_span(f.place), "hofOrder" => Metrics.hof_order(p, f), "lambdaNesting" => Metrics.lambda_nesting(f),
          "typeTests" => Metrics.tested_types(p, f).size, "blastRadius" => 0,
          "timeDegree" => nil, "timeLogFactor" => nil, "timeExponential" => nil, "spaceDegree" => nil, "allocationDepth" => nil,
          "foreignMembers" => nil, "ownMembers" => nil, "halsteadVolume" => nil, "maintainabilityIndex" => nil
        }
        volume = Metrics.halstead_volume(f)
        if volume
          metrics["halsteadVolume"] = Texts.round_to(volume, 4)
          metrics["maintainabilityIndex"] = Texts.round_to(Metrics.maintainability_index(f), 4)
        end
        growth = estimates[f.id]
        if growth
          metrics["timeExponential"] = growth.exponential ? 1 : 0
          unless growth.exponential
            metrics["timeDegree"] = growth.degree
            metrics["timeLogFactor"] = growth.log
          end
          metrics["spaceDegree"] = Metrics.space_degree(p, f, Estimates.self_calls(p, f).size)
          metrics["allocationDepth"] = Metrics.allocation_depth(p, f)
        end
        if Metrics.instance_method?(f)
          metrics["foreignMembers"] = Metrics.most_used_foreign(p, f)[1].size
          metrics["ownMembers"] = Metrics.member_use(p, f)[0].size
        end
        entry = { "id" => f.id, "name" => f.name, "module" => f.namespace.id }
        entry["type"] = f.owner.id if f.owner
        entry["kind"] = f.kind
        entry["visibility"] = f.visibility
        entry["location"] = f.place.to_h
        entry["parameters"] = Structure.parameters(f)
        ret = Structure.return_type_name(f)
        entry["returnTypeName"] = ret if ret
        entry["isStatic"] = true if f.is_static
        entry["isAbstract"] = true if f.is_abstract
        entry["metrics"] = metrics
        entry
      end

      cached_modules[ns.id] = {
        "id" => ns.id, "name" => ns.name, "files" => ns.files.map(&:path),
        "type_meta" => ns.types.map { |t| { "id" => t.id, "name" => t.name, "isAbstract" => t.is_abstract, "place" => t.place.to_h } },
        "free_fn_meta" => ns.functions.map { |f| { "id" => f.id, "place" => f.place.to_h } },
        "types" => mod_types, "functions" => mod_functions,
        "edges" => edges_by_module[ns.id],
        "evidence" => evidence[ns.id], "active_paradigms" => shown[ns.id],
        "local_findings" => findings_by_module[ns.id]
      }
    end
    [cached_files, cached_modules]
  end

  SynthFile = Struct.new(:path, :lines, :loc, :normalized_tokens, :module)
  SynthNs = Struct.new(:id, :name, :files, :types, :functions)
  SynthType = Struct.new(:id, :name, :is_abstract, :place, :namespace)
  SynthFn = Struct.new(:id, :place, :namespace)
  SynthProject = Struct.new(:modules, :files, :types, :functions) do
    def all_types
      types.keys.sort.map { |k| types[k] }
    end
  end

  # Shared deterministic assembly for both clean and incremental runs (D-071).
  def self.assemble_result(ordered_files, ordered_modules, notes, sarif_file, selected, config, root)
    enabled = config.enabled_paradigms
    coverage = nil
    report = (((config.rules["MNT004"] || {})["threshold"]) || {})["report"]
    if report.is_a?(String) && !report.empty?
      begin
        coverage = Coverage.load(File.join(root, report))
      rescue SystemCallError
        coverage = nil
      end
    end

    all_edges = ordered_modules.flat_map { |m| m["edges"].map { |e| deserialize_edge(e) } }
    synth_files_by_path = {}
    directives_by_file = {}
    ordered_files.each do |f|
      synth_files_by_path[f["path"]] = SynthFile.new(f["path"], f["lines"], f["loc"], f["normalized_tokens"], nil)
      directives_by_file[f["path"]] = Directives.from_h(f["directives"])
    end

    synth_modules = []
    synth_types = {}
    synth_functions = {}
    ordered_modules.each do |m|
      mod_files = m["files"].filter_map { |p| synth_files_by_path[p] }
      ns_obj = SynthNs.new(m["id"], m["name"], mod_files, [], [])
      mod_files.each { |sf| sf.module = ns_obj }
      m["type_meta"].each do |tm|
        pl = tm["place"]
        t_obj = SynthType.new(tm["id"], tm["name"], tm["isAbstract"], Place.new(pl["file"], pl["startLine"], pl["startColumn"], pl["endLine"], pl["endColumn"]), ns_obj)
        ns_obj.types << t_obj
        synth_types[tm["id"]] = t_obj
      end
      m["free_fn_meta"].each do |fm|
        pl = fm["place"]
        f_obj = SynthFn.new(fm["id"], Place.new(pl["file"], pl["startLine"], pl["startColumn"], pl["endLine"], pl["endColumn"]), ns_obj)
        ns_obj.functions << f_obj
        synth_functions[fm["id"]] = f_obj
      end
      synth_modules << ns_obj
    end

    synth_files = ordered_files.map { |f| synth_files_by_path[f["path"]] }
    synth_project = SynthProject.new(synth_modules, synth_files, synth_types, synth_functions)
    summary = synth_modules.map { |ns| [ns.id, ns, ns.types.map(&:id) + ns.functions.map(&:id)] }
    graphs = build_graphs_from_summary(summary, all_edges)

    run = Run.new(synth_project, config, all_edges, graphs, {})
    run.coverage = coverage
    ordered_modules.each do |m|
      run.active[m["id"]] = m["active_paradigms"].select { |x| enabled.include?(x) }
      m["local_findings"].each { |fd| run.findings << deserialize_finding(fd) }
    end

    rules = spec_rules
    supported = SUPPORTED.to_set
    outside = config.outside_practices
    skips = []
    categories = Set.new
    inputs = { "layer-config" => !config.layers.empty?, "coverage-report" => !run.coverage.nil? }
    rules.each do |rule|
      rid = rule["id"]
      unless supported.include?(rid)
        unless rid.include?(".")
          message = case rid
                    when "STR001" then "Ruby has no goto"
                    when "OOP001" then "Ruby has no public fields: instance variables are reached only through methods"
                    else "Rule is not implemented for Ruby"
                    end
          skips << { "ruleId" => rid, "reason" => "not-supported", "message" => message }
        end
        next
      end
      explicit = (config.rules[rid] || {})["enabled"]
      by_config = explicit == false || (selected && !selected.include?(rid))
      practice_message = outside && explicit.nil? ? outside[rid] : nil
      any_enabled = rule["paradigms"].empty? || rule["paradigms"].any? { |x| enabled.include?(x) }
      if !any_enabled
        skips << { "ruleId" => rid, "reason" => "disabled-by-config",
                   "message" => "Rule needs paradigm #{rule["paradigms"].sort.join(" or ")}, which is off for this language; 'paradigms' in nomos.json selects them" }
      elsif by_config
        skips << { "ruleId" => rid, "reason" => "disabled-by-config", "message" => "Rule is off by nomos.json or by --rules" }
      elsif practice_message
        skips << { "ruleId" => rid, "reason" => "disabled-by-config", "message" => practice_message }
      end
      next if by_config || practice_message || !any_enabled

      run.rule = rule
      run.ran[rid] = rule
      categories << rule["category"]
      DETECTORS[rid].call(run) if GLOBAL_RULES.include?(rid)
      (rule["requires"] || []).each do |needed|
        skips << { "ruleId" => rid, "reason" => "missing-input", "message" => "Rule not applied: no #{needed} in the configuration" } unless inputs[needed]
      end
    end
    rules.each do |rule|
      next unless supported.include?(rule["id"]) && !rule["paradigms"].empty?

      ran = run.ran.key?(rule["id"])
      ordered_modules.each do |m|
        own = m["active_paradigms"]
        applies = rule["paradigms"].any? { |x| own.include?(x) }
        active = rule["paradigms"].any? { |x| own.include?(x) && enabled.include?(x) }
        if !applies
          skips << { "ruleId" => rule["id"], "module" => m["id"], "reason" => "paradigm-not-detected", "message" => not_applicable(rule["paradigms"][0]) }
        elsif ran && !active
          skips << { "ruleId" => rule["id"], "module" => m["id"], "reason" => "disabled-by-config",
                     "message" => "Rule not applied: every paradigm the module shows for it is off for this language" }
        end
      end
    end
    skips.sort_by! { |s| [s["ruleId"], s.fetch("module", ""), s["reason"]] }

    ordered = sort_findings(run.findings)
    findings = ordered.reject { |f| (dir = directives_by_file[f.place.file]) && dir.covers?(f.rule, f.place.start_line) }
    suppressed = ordered.size - findings.size
    file_mod_by_path = ordered_files.to_h { |f| [f["path"], f["module"]] }
    findings.each { |f| f.module = file_mod_by_path[f.place.file] if (f.module.nil? || f.module.empty?) && file_mod_by_path[f.place.file] }
    category_list = categories.to_a.sort

    diagnostics = notes.dup
    partial = false
    files = ordered_files.map do |f|
      entry = { "path" => f["path"], "lines" => f["lines"], "loc" => f["loc"] }
      if run.coverage
        percent = run.coverage.percent(f["path"])
        entry["coverage"] = percent if percent
      end
      entry["module"] = f["module"]
      entry["parsed"] = !f["broken"]
      if f["broken"]
        partial = true
        diagnostics << { "level" => "warning", "message" => "Syntax errors: declarations in this file are missing from the facts.", "file" => f["path"], "code" => "syntax-error" }
      end
      entry
    end
    diagnostics << { "level" => "info", "message" => "#{suppressed} finding(s) suppressed by directives.", "code" => "suppressed" } if suppressed.positive?
    diagnostics << { "level" => "info", "message" => "No Ruby files under the root outside dependency and build folders.", "code" => "no-files" } if ordered_files.empty?

    total = 0.0
    total_loc = 0
    module_entries = ordered_modules.each_with_index.map do |m, idx|
      loc = synth_modules[idx].files.sum(&:loc)
      own = findings.select { |f| f.module == m["id"] }
      health = score(config, loc, own, category_list)
      total += health["score"] * loc
      total_loc += loc
      { "id" => m["id"], "name" => m["name"], "files" => m["files"], "loc" => loc, "metrics" => run.martin(synth_modules[idx]),
        "paradigmEvidence" => m["evidence"], "activeParadigms" => m["active_paradigms"], "health" => health.merge("score" => Texts.round_to(health["score"], 1)) }
    end
    project_score = total_loc.positive? ? total / total_loc : 100
    project_categories = category_list.map { |c| score(config, [total_loc, 1].max, findings.select { |f| f.category == c }, [c])["categories"][0] }

    types = ordered_modules.flat_map { |m| m["types"] }.sort_by { |t| t["id"] }.map do |entry|
      metrics = entry["metrics"].merge("blastRadius" => graphs.radius.fetch(entry["id"], 0))
      entry.merge("metrics" => metrics)
    end

    functions = ordered_modules.flat_map { |m| m["functions"] }.sort_by { |f| f["id"] }.map do |entry|
      unit = entry["type"] || entry["id"]
      metrics = entry["metrics"].merge("blastRadius" => graphs.radius.fetch(unit, 0))
      entry.merge("metrics" => metrics)
    end

    merged = {}
    all_edges.each do |e|
      phase = e.type_only ? "type-only" : "runtime"
      key = [e.source, e.to, e.kind, phase]
      if merged.key?(key)
        merged[key]["count"] += 1
      else
        merged[key] = { "from" => e.source, "to" => e.to, "kind" => e.kind, "phase" => phase, "external" => e.external, "stdlib" => e.stdlib,
                        "count" => 1, "location" => e.place.to_h }
      end
    end
    dependencies = merged.keys.sort_by { |k| k.join("\0") }.map { |k| merged[k] }
    cycles = components(graphs.runtime_units).map { |c| { "level" => "type", "members" => c } } +
             components(graphs.runtime_modules).map { |c| { "level" => "module", "members" => c } }

    document = {
      "schemaVersion" => FACTS_VERSION,
      "analyzer" => { "name" => NAME, "version" => VERSION, "language" => LANGUAGE, "semantic" => false },
      "files" => files, "modules" => module_entries, "types" => types, "functions" => functions, "dependencies" => dependencies, "cycles" => cycles,
      "health" => { "score" => Texts.round_to(project_score, 1), "categories" => project_categories,
                    "explanation" => ["Mean of #{module_entries.size} module score(s), weighted by lines of code (#{total_loc} total)."] },
      "skippedRules" => skips,
      "diagnostics" => diagnostics
    }
    if sarif_file
      File.binwrite(sarif_file, sarif(findings))
      document["checks"] = { "sarifFile" => sarif_file, "resultCount" => findings.size }
    end
    [json(document), partial]
  end

  def self.analyze(p, sarif_file, selected, config, root)
    cached_files, cached_modules = extract_cached_state(p, selected, config)
    ordered_files = p.files.map { |f| cached_files[f.path] }
    ordered_modules = p.modules.map { |ns| cached_modules[ns.id] }
    assemble_result(ordered_files, ordered_modules, p.notes, sarif_file, selected, config, root)
  end

  def self.key_of(rule, template)
    ((rule || {})["messages"] || {}).select { |_, m| m["text"] == template }.keys.min
  end

  def self.sarif(findings)
    by_id = spec_rules.to_h { |r| [r["id"], r] }
    ids = SUPPORTED.sort
    index = ids.each_with_index.to_h
    rules = ids.map do |rid|
      rule = by_id[rid]
      entry = { "id" => rid, "name" => rule["title"], "shortDescription" => { "text" => rule["description"] }, "fullDescription" => { "text" => rule["rationale"] },
                "defaultConfiguration" => { "level" => level(rule["severity"]) }, "properties" => { "category" => rule["category"], "paradigms" => rule["paradigms"].sort } }
      entry["messageStrings"] = rule["messages"].keys.sort.to_h { |k| [k, { "text" => rule["messages"][k]["text"] }] } if rule["messages"] && !rule["messages"].empty?
      entry
    end
    results = findings.map do |f|
      rule = by_id[f.rule]
      properties = { "severity" => f.severity, "confidence" => f.confidence, "explanation" => f.explanation }
      properties["module"] = f.module if f.module && !f.module.empty?
      properties["entity"] = f.entity if f.entity && !f.entity.empty?
      properties["measured"] = f.measured if f.measured
      explanation_key = key_of(rule, f.explanation_text.template)
      properties["explanationMessage"] = { "id" => explanation_key, "arguments" => f.explanation_text.args } if explanation_key
      message = { "text" => f.message }
      message_key = key_of(rule, f.message_text.template)
      if message_key
        message["id"] = message_key
        message["arguments"] = f.message_text.args
      end
      place = f.place
      { "ruleId" => f.rule, "ruleIndex" => index[f.rule], "level" => level(f.severity), "message" => message,
        "locations" => [{ "physicalLocation" => { "artifactLocation" => { "uri" => place.file },
                                                  "region" => { "startLine" => place.start_line, "startColumn" => place.start_column, "endLine" => place.end_line, "endColumn" => place.end_column } } }],
        "partialFingerprints" => { "nomos/v1" => fingerprint(f) },
        "properties" => properties }
    end
    document = { "$schema" => "https://json.schemastore.org/sarif-2.1.0.json", "version" => "2.1.0",
                 "runs" => [{ "tool" => { "driver" => { "name" => NAME, "version" => VERSION, "semanticVersion" => VERSION, "rules" => rules } }, "results" => results }] }
    json(document)
  end
end
