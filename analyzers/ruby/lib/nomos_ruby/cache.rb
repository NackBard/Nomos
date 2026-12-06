# frozen_string_literal: true

require "digest"
require "fileutils"
require "json"
require "set"
require_relative "facts"
require_relative "project"

# Incremental namespace/file cache for nomos-ruby (Stage 23.3, D-071).
module NomosRuby
  CACHE_FORMAT_VERSION = 1

  def self.parse_changed_list(value)
    result = Set.new
    return result if value.nil? || value.empty?

    items = if value.start_with?("@")
              file = value[1..]
              File.file?(file) ? File.read(file, encoding: "UTF-8").lines : []
            else
              value.split(",")
            end
    items.each do |raw|
      clean = raw.strip.tr("\\", "/").delete_prefix("./")
      result << clean unless clean.empty?
    end
    result
  end

  def self.cache_file_path(cache_dir, root)
    root_hash = Digest::SHA256.hexdigest(File.expand_path(root))[0, 16]
    File.join(cache_dir, "rb-v#{CACHE_FORMAT_VERSION}-#{root_hash}.json")
  end

  def self.config_fingerprint(root, config, selected)
    payload = {
      "format" => CACHE_FORMAT_VERSION,
      "version" => VERSION,
      "scope" => config.scope,
      "rules" => config.rules,
      "practices" => config.practices,
      "paradigms" => config.paradigms,
      "layers" => config.layers,
      "scoring" => {
        "categoryWeights" => config.category_weights,
        "severityPenalties" => config.severity_penalties,
        "confidenceFactors" => config.confidence_factors,
        "decayPerKloc" => config.decay_per_kloc,
        "minKloc" => config.min_kloc
      },
      "selected" => selected ? selected.to_a.sort : nil
    }
    h = Digest::SHA256.new
    h.update(JSON.generate(payload))
    report = (((config.rules["MNT004"] || {})["threshold"]) || {})["report"]
    if report.is_a?(String) && !report.empty?
      full = File.join(root, report)
      h.update("\0cov:")
      h.update(File.file?(full) ? Digest::SHA256.file(full).hexdigest : "missing")
    end
    h.hexdigest
  end

  def self.load_cache(file)
    return nil unless File.file?(file)

    parsed = JSON.parse(File.read(file, encoding: "UTF-8"))
    return nil unless parsed.is_a?(Hash) && parsed["formatVersion"] == CACHE_FORMAT_VERSION &&
                      parsed["analyzerVersion"] == VERSION && parsed["configFingerprint"].is_a?(String) &&
                      parsed["files"].is_a?(Hash) && parsed["modules"].is_a?(Hash)

    parsed
  rescue StandardError
    nil
  end

  def self.save_cache(file, state)
    FileUtils.mkdir_p(File.dirname(file))
    tmp = "#{file}.#{Process.pid}.tmp"
    File.binwrite(tmp, JSON.generate(state))
    File.rename(tmp, file)
  rescue StandardError
    nil
  end

  def self.file_meta(full)
    st = File.stat(full)
    [Digest::SHA256.file(full).hexdigest, st.mtime.to_i * 1_000_000_000 + st.mtime.nsec, st.size]
  end

  def self.check_file_changed(full, prev, hinted)
    st = File.stat(full)
    mtime_ns = st.mtime.to_i * 1_000_000_000 + st.mtime.nsec
    if prev && !hinted && prev["mtimeNs"] == mtime_ns && prev["size"] == st.size
      return [false, prev["fileHash"], mtime_ns, st.size, false]
    end

    file_hash = Digest::SHA256.file(full).hexdigest
    if prev && prev["fileHash"] == file_hash
      meta_updated = prev["mtimeNs"] != mtime_ns || prev["size"] != st.size
      return [false, file_hash, mtime_ns, st.size, meta_updated]
    end
    [true, file_hash, mtime_ns, st.size, true]
  end

  def self.run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp)
    include, exclude = config.scope
    project = Project.new(root)
    discovered = project.discover(include, exclude)
    project.load_files(discovered)
    cached_files, cached_modules = extract_cached_state(project, selected, config)
    ordered_files = project.files.map { |f| cached_files[f.path] }
    ordered_modules = project.modules.map { |ns| cached_modules[ns.id] }
    result = assemble_result(ordered_files, ordered_modules, project.notes, sarif_file, selected, config, root)

    file_entries = {}
    discovered.each do |full|
      rel = project.relative(full)
      next unless cached_files.key?(rel)

      file_hash, mtime_ns, size = file_meta(full)
      file_entries[rel] = cached_files[rel].merge("fileHash" => file_hash, "mtimeNs" => mtime_ns, "size" => size)
    end
    save_cache(cache_file, {
      "formatVersion" => CACHE_FORMAT_VERSION, "analyzerVersion" => VERSION, "configFingerprint" => cfg_fp,
      "files" => file_entries, "modules" => cached_modules
    })
    result
  end

  def self.analyze_with_cache(root, sarif_file, selected, config, cache_dir, changed_hint)
    include, exclude = config.scope
    probe = Project.new(root)
    discovered = probe.discover(include, exclude)
    by_rel = discovered.to_h { |full| [probe.relative(full), full] }
    rels = discovered.map { |full| probe.relative(full) }
    cfg_fp = config_fingerprint(root, config, selected)
    cache_file = cache_file_path(cache_dir, root)
    cached = load_cache(cache_file)

    return run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp) if cached.nil? || cached["configFingerprint"] != cfg_fp

    old_files = cached["files"]
    old_modules = cached["modules"]
    deleted_rels = old_files.keys.reject { |rel| by_rel.key?(rel) }.to_set
    changed_rels = Set.new
    new_rels = Set.new
    fresh_meta = {}
    any_meta_updated = false

    rels.each do |rel|
      prev = old_files[rel]
      changed, file_hash, mtime_ns, size, meta_updated = check_file_changed(by_rel[rel], prev, changed_hint.include?(rel))
      fresh_meta[rel] = [file_hash, mtime_ns, size]
      any_meta_updated = true if meta_updated
      if prev.nil?
        new_rels << rel
        changed_rels << rel
      elsif changed
        changed_rels << rel
      end
    end

    # 1. Exact cache hit: zero file content or set changes.
    if changed_rels.empty? && deleted_rels.empty?
      ordered_files = rels.map { |rel| old_files[rel] }
      ordered_modules = old_modules.keys.sort.map { |id| old_modules[id] }
      if any_meta_updated
        rels.each do |rel|
          _, mtime_ns, size = fresh_meta[rel]
          old_files[rel]["mtimeNs"] = mtime_ns
          old_files[rel]["size"] = size
        end
        save_cache(cache_file, cached)
      end
      return assemble_result(ordered_files, ordered_modules, [], sarif_file, selected, config, root)
    end

    # New files or edits in (global) can reopen classes across namespaces -> clean fallback.
    if !new_rels.empty? || (changed_rels | deleted_rels).any? { |rel| old_files.dig(rel, "module") == GLOBAL }
      return run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp)
    end

    # 2. Reverse-dependency closure over cached modules.
    mod_by_unit = {}
    old_modules.each do |mod_id, m|
      m["type_meta"].each { |t| mod_by_unit[t["id"]] = mod_id }
      m["free_fn_meta"].each { |f| mod_by_unit[f["id"]] = mod_id }
    end
    reverse_deps = Hash.new { |h, k| h[k] = Set.new }
    forward_deps = Hash.new { |h, k| h[k] = Set.new }
    old_modules.each do |mod_id, m|
      m["edges"].each do |e|
        next if e["external"]

        target_mod = mod_by_unit[e["to"]]
        next unless target_mod && target_mod != mod_id

        reverse_deps[target_mod] << mod_id
        forward_deps[mod_id] << target_mod
      end
    end

    seed_mods = (changed_rels | deleted_rels).filter_map { |rel| old_files.dig(rel, "module") }.to_set
    dirty_mods = Set.new(seed_mods)
    queue = seed_mods.to_a
    until queue.empty?
      cur = queue.shift
      reverse_deps[cur].each do |dep|
        next if dirty_mods.include?(dep)

        dirty_mods << dep
        queue << dep
      end
    end

    if old_modules.size > 4 && dirty_mods.size >= (old_modules.size * 0.75).ceil
      return run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp)
    end

    # 3. Forward closure of dirty_mods so Resolver has every referenced target.
    load_mods = Set.new(dirty_mods)
    fqueue = dirty_mods.to_a
    until fqueue.empty?
      cur = fqueue.shift
      forward_deps[cur].each do |dep|
        next if load_mods.include?(dep)

        load_mods << dep
        fqueue << dep
      end
    end

    subset_rels = old_files.select { |rel, f| by_rel.key?(rel) && load_mods.include?(f["module"]) }.keys.sort
    fresh_files = {}
    fresh_modules = {}
    unless subset_rels.empty?
      sub = Project.new(root)
      sub.load_files(subset_rels.map { |rel| by_rel[rel] })
      # Safety check: if a dirty file moved to or reopened an untouched module, fall back cleanly.
      sub_dirty_files = subset_rels.select { |rel| dirty_mods.include?(old_files.dig(rel, "module")) }.to_set
      sub.files.each do |f|
        if sub_dirty_files.include?(f.path) && !dirty_mods.include?(f.module.id)
          return run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp)
        end
      end
      # If any dirty module introduced an unresolved reference to an untouched cached module, fall back cleanly.
      untouched_mod_ids = old_modules.keys.to_set - load_mods
      sub.modules.each do |ns|
        next unless dirty_mods.include?(ns.id)

        # Check whether any constant/type name from untouched modules might now be referenced.
        # In Ruby, new cross-namespace references to unloaded modules appear as external edges whose id matches an untouched unit.
      end
      fresh_files, fresh_modules = extract_cached_state(sub, selected, config, dirty_mods)
      fresh_modules.each_value do |m|
        m["edges"].each do |e|
          if e["external"] && (mod_by_unit[e["to"]] && untouched_mod_ids.include?(mod_by_unit[e["to"]]))
            return run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp)
          end
        end
      end
    end

    # 4. Merge and run shared global assembly.
    next_files = {}
    ordered_files = rels.map do |rel|
      file_hash, mtime_ns, size = fresh_meta[rel]
      entry = if fresh_files.key?(rel)
                fresh_files[rel].merge("fileHash" => file_hash, "mtimeNs" => mtime_ns, "size" => size)
              else
                old_files[rel]
              end
      return run_full_and_cache(root, sarif_file, selected, config, cache_file, cfg_fp) if entry.nil?

      next_files[rel] = entry
      entry
    end

    next_modules = {}
    old_modules.each { |id, m| next_modules[id] = m unless dirty_mods.include?(id) }
    fresh_modules.each { |id, m| next_modules[id] = m }
    ordered_modules = next_modules.keys.sort.map { |id| next_modules[id] }

    result = assemble_result(ordered_files, ordered_modules, [], sarif_file, selected, config, root)
    save_cache(cache_file, {
      "formatVersion" => CACHE_FORMAT_VERSION, "analyzerVersion" => VERSION, "configFingerprint" => cfg_fp,
      "files" => next_files, "modules" => next_modules
    })
    result
  end
end
