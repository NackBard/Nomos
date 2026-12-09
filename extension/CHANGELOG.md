# Changelog

The language packs (`nomos-csharp`, `nomos-go`, `nomos-typescript`, `nomos-python`, `nomos-java`, `nomos-kotlin`, `nomos-ruby`) are compatible with the core across patch releases; `0.3.2` updates the core extension only while all `0.3.0` language packs continue to work without reinstallation.

## 0.3.2

- **Architecture View by default & one-click toolbar switcher**:
  - `nomos.graph.viewMode` now defaults to `"architecture"`. A compact view dropdown directly in the toolbar switches between **Architecture**, **Dependency graph**, and **DSM matrix** (and between **Type architecture**, **Type graph**, and **UML classes** on the type level) without opening settings.
  - Clicking a module in the Architecture View pins it with explicit **Types** and **Score** buttons; double-clicking opens its types directly. Small or unclassified projects show a quick **Open dependency graph** hint.
- **Type Architecture View (colored zones)**:
  - Drilling into a module now opens **Type Architecture** by default, grouping types into language-agnostic colored zones (**Entrypoints & Orchestration**, **Contracts & Abstractions**, **Core Logic**, **Data & Models**, **Functions & Utilities**, **Neighboring Modules**) or **By file**, with side-by-side zones for module pairs (`A ↔ B`).
  - Large zones automatically fold by file and show a **Collapse** control in the zone header after expanding.
- **Clean toolbar & zero multi-edges**:
  - Replaced the crowded toolbar with a single clean row: explicit **`← Modules`** back button with module breadcrumb (`Alt+←` / `Backspace`), compact **`Display ▾`** popover for layout direction and decluttering filters, and a contextual **`Focus ▾`** selector for ego-graph depth.
  - Eliminated multi-edges across Architecture View, Type Architecture, Dependency Graph, and UML (at most one curve per node pair, bidirectional arrowheads, soft logarithmic stroke width by total weight, and merged UML association labels).
- **Optional first-run Quick Tour (`nomos.showTutorial`)**:
  - On first launch in a workspace without cached analysis, Nomos gently offers a 5-step interactive **Quick Tour** (never opens without consent, never repeats, and stays reachable via Command Palette → **Nomos: Quick Tour** or **Nomos: Settings**).

## 0.3.1

- **Architecture View & pattern analysis (D-076)**:
  - New **Architecture view** mode (`nomos.graph.viewMode: "architecture"`) groups modules into visual architectural zones instead of a raw module graph, supporting 6 structural patterns: **Layered (N-tier)**, **Onion / Clean**, **Hexagonal (Ports & Adapters)**, **MVC / MVVM**, **Microkernel (Core + Plugins)**, and **Pipes & Filters (Pipeline)** — plus automatic pattern detection (`nomos.architecture.pattern: "auto"`) and custom glob/substring overrides (`nomos.architecture.layerRules`).
  - Anti-spaghetti rendering: shows only pattern-deviating edges by default (with normal links on hover/click or via **Show all links**) and folds large zones by folder.
  - Highlights direction violations (`upward`, `outward`, `cross-adapter`, `cross-plugin`, `back-edge`, `cycle`) in the Architecture View side panel with exact `file:line` jumps and `Types A ↔ B` drill-down, duplicates them in VS Code **Problems** (`ARCH001`, when confidence/coverage are high or pattern is chosen manually), and displays an **Architectural pattern** summary card in **Nomos Score**.
- **File spotlight on `nomos.revealInGraph`**:
  - Jumping from an editor file to the graph (`Nomos: Show on graph`) now visibly spotlights the target module in the Graph, DSM matrix, and Architecture View, shows a file banner with a one-click **Types of this file** button, and highlights the file's types inside the module type diagram.
- **Auto-hiding AI buttons (`nomos.ai.uiButtons`)**:
  - **AI context** and **Ask AI** buttons (in the Inspector, Graph, Architecture View, Score, and editor Quick Fixes) are now hidden automatically (`"auto"` by default) when no VS Code chat model (`vscode.lm`) or known AI assistant extension is connected, and update reactively when an AI provider is installed or removed. Configurable via `nomos.ai.uiButtons` (`auto` / `always` / `never`) and **Nomos: Settings**.

## 0.3.0

- **Concurrency analysis (`concurrency` paradigm, `CON001–CON006`, D-075)**:
  - All 8 languages (C#, Go, TypeScript, JavaScript, Python, Java, Kotlin, Ruby) now detect concurrency evidence (`conc.async`, `conc.threads`, `conc.channels`, `conc.locks`, `conc.reactive`) and activate the `concurrency` paradigm when asynchronous, multithreaded, channel-based, or reactive constructs are present.
  - Added the **Concurrency** practice and 6 honest heuristic rules (with `confidence`, explanations, and `skippedRules` where a language model does not apply): `CON001` (blocking call inside async), `CON002` (fire-and-forget / unobserved background task), `CON003` (sequential `await` in loop or holding a lock across `await`/I/O), `CON004` (shared mutable state in a concurrent module), `CON005` (unmanaged reactive subscription), and `CON006` (missing cancellation token / context propagation).
- **Dependency graph de-cluttering & opt-in DSM matrix**:
  - Added graph de-cluttering controls: **Hide transitive edges** (preserving cycles), **Hide utility hubs** (high fan-in / low fan-out modules), **Ego-graph focus** (`All` / `1 hop` / `2 hops` / `Blast Radius`), selective per-folder collapse in compact mode, and enhanced dimming on dense graphs.
  - Added **Dependency Structure Matrix (DSM)** view for large projects: modules ordered topologically by layer with forward links below the diagonal and cycle/feedback edges highlighted above it, plus search and navigation to code, Score, and graph.
  - Controlled via general VS Code settings and **Nomos: Settings** (`nomos.graph.viewMode`: `auto` / `graph` / `dsm`, `nomos.graph.dsmThreshold`: default `40`). In `auto` mode, large projects prompt before rendering so you can choose DSM or keep the graph.
- **Standalone CI CLI (`nomos-ci`) & GitHub Action (D-074)**:
  - Zero-config `nomos-ci` CLI and Composite GitHub Action (`action.yml`) that auto-discover workspace languages and post architectural delta PR comments (Score delta, new/resolved cycles, new blast-radius hubs, new high-confidence findings) without blocking verdicts.

## 0.2.0

- **Unified extension with built-in AI & MCP (D-073)**: merged chat participants (`@nomos-review`, `@nomos-perf`, `@nomos-arch`) and the zero-dependency MCP server (now with `nomos_score` and `nomos://score`) into the core extension via `vscode.lm`, removed `@anthropic-ai/sdk`, and bundled with `esbuild`. Works 100% locally without AI; AI features are optional.
- **Less noise by default**:
  - Split the Score dashboard into **Overview** (scores, key problems with direct jumps to code, propagation hubs, module table) and **Graph analytics** (Martin's main sequence, Ca×Ce, core/periphery, percolation, blast radius).
  - Non-OOP / utility modules without types are no longer penalized by `mainSequence` or flagged as "zone of pain" (`spec/score.md`).
  - Smart clickable **CodeLens** (`nomos.codeLens: "notable"` by default) highlights only non-trivial functions and types and opens them in Score on click.
  - Informational observations (`severity: "info"`, e.g. `PAT001..PAT007`) are hidden from editor diagnostics by default (`nomos.diagnostics.includeInfo`) and toggled on demand in the Inspector, alongside **High + medium** confidence and **Git changes** filters.
- **From observations to action**:
  - Editor **Quick Fixes** (`Ctrl+.`): suppress a finding with `nomos-disable-next-line <ruleId>` (reading comment syntax from VS Code language configuration), jump to graph or Score, copy AI context, or open chat.
  - One-click **AI context** (copies compact structured Markdown for any AI agent) and **Ask AI** buttons in Score problem cards, Inspector findings, and the Graph relations panel.
  - **Smart onboarding** in the empty Inspector: detects workspace languages before the first run and offers one-click installation for missing packs.
- **Performance & cleanup**: lightweight `sidebar:file` updates on editor switch, 120 ms search debounce and pagination in the Inspector, `WeakMap` memoization in `ScorePanel`, filtered `extensions.onDidChange` listener, and removal of obsolete commands and legacy trees.

## 0.1.4

- **Built-in Score dashboards (D-072)**: Nomos Score is now integrated directly into the core extension — system and module dashboards, key bottlenecks, Martin's main sequence, percolation and blast radius work out of the box, with double-click from the dependency graph and direct links to exact problem lines in code.
- **New Inspector side panel**: replaces the old plain trees with an interactive WebviewView featuring a current-file card, cycle banner, quick actions, `This file` / `All findings` tabs, live search, pill filters and expandable explanations.
- **Refreshed dependency graph**: subtle grid canvas, translucent toolbar with live node search, softer shadows and smooth hover transitions.
- **Clearer package descriptions** for the core, all 7 language packs and Nomos Agents.

## 0.1.3

- **Directed layered dependency graph**: modules and types are laid out by dependency direction (`nomos.graph.direction`: `top-down` or `left-right`) with cycle grouping and entry-point markers.
- **Side bar rework**: dedicated **Current file** panel alongside **Findings** with level/confidence/grouping filters and unified graph navigation (`nomos.revealInGraph`).
- **Workspace snapshot cache & before/after deltas**: previous results load immediately on reopen and show added/resolved findings after reanalysis.
- **Soft incremental analysis (`manifest 1.3.0`)**: `nomos.analyzeChanged` refreshes only modified languages, and all 8 language analyzers support `--cache` and `--changed` with byte-identical output.

## 0.1.2

- **Nothing runs by itself.** Opening the Nomos side bar no longer starts an analysis or opens the graph; **Analyze** and the graph button do. An empty side bar says so and offers the analysis.
- **Settings menu**: the gear on the side bar (`Nomos: Settings`) switches the metrics above the code, how findings look in the editor and the analysis on save, and leads to the practices and to all settings. Switching the metrics off hides them at once.
- **Class diagrams**: the free functions of a module are one «utility» class with static operations, so a module of functions only has a diagram too; the export can take the whole project; the **Export…** button on the graph page is gone, the export button on the tab stays.
- **Graph**: the names on an opened bundle no longer overlap.
- **Language packs**: each has the Nomos icon; when a pack cannot be installed from the Marketplace, Nomos says why and offers to install it from a VSIX file.
- **C#**: after installing the .NET Install Tool, Nomos waits for it before asking for .NET, instead of failing with "command 'dotnet.acquire' not found".
- **Several runtimes from PATH in one folder**: Ruby no longer runs with the Java found for Java or Kotlin ("Unrecognized option: --disable-gems").
- **Marketplace pages**: screenshots, search keywords and a fuller description for the core and each language pack.

## 0.1.1

- **Compact graph view**, on by default, with a **Compact** switch on the graph panel. Links of different kinds between two nodes form one bundle that opens in place (`Esc` closes it); links in both directions are drawn as one line; the type graph shows one trunk to each other module; the module graph folds modules by folder.
- **Double-click on the graph** opens the node in another extension that registers a command for it (Nomos Score does). Without such an extension a single click works as before, without delay.
- **An event after each analysis** in the API of the extension, for other extensions (Nomos Agents uses it).
- **Extension icon** on the Marketplace page.

## 0.1.0

First release.

- Findings in the side bar and as hints in the editor, metrics above declarations, a dependency graph next to the code, a class diagram of a module, paradigms and skipped rules for each module.
- Analyzers in language packs: C#, Go, TypeScript and JavaScript, Python, Java, Kotlin, Ruby. Nomos offers the pack when the folder has files of a language without one.
- Works without `nomos.json`; a `nomos.json` in the folder root replaces the defaults.
- Practices to check against, English and Russian interface.
