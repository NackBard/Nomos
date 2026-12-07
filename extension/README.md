# Nomos

**Architecture & code inspection for VS Code: dependency graphs, UML class diagrams, built-in Score dashboards, and heuristic observations without verdicts.**

Nomos analyzes your workspace with native tools for each language and gives you a clear map of your codebase: an interactive Inspector side panel, directed dependency graphs, UML class diagrams, built-in **Score dashboards** (stability, maintainability, cycles, Martin's main sequence, percolation, and key bottlenecks with direct jump to code), active paradigms per module, and heuristic findings with confidence and explanations. There are no build-blocking gates or verdicts: the numbers are a starting point for your own engineering decisions.

![The dependency graph of modules, drawn by Nomos on its own TypeScript code](https://raw.githubusercontent.com/NackBard/Nomos/main/docs/images/graph-modules.png)

## Quick start

1. Install **Nomos** and the language pack for your project (or let Nomos offer it, see [Languages](#languages)).
2. Open the **Nomos** icon in the activity bar.
3. Press **Analyze** on the title of the side bar. Nothing runs before that.

No configuration is needed: without a `nomos.json`, every installed analyzer runs on the folder with its defaults.

## What you get

| | |
|---|---|
| 🔎 **Inspector & Findings** | Interactive side panel with a live card for the active file, tabs for current file / all findings, instant search, pill filters, before/after deltas, and direct jump to code. |
| 📊 **Built-in Score Dashboards** | System and module dashboards: key problems with direct links to code lines, Martin's main sequence, percolation, blast radius, and high-impact hubs. Double-click any node on the graph to open its module dashboard. |
| 📏 **Metrics above the code** | Size, complexity and coupling above declarations (CodeLens). |
| 🕸️ **Dependency graph** | Directed layered graph (`top-down` or `left-right`) with live node search, cycle highlighting, compact bundles, and UML class diagrams. |
| 🧩 **Class diagrams** | UML classes of the selected module with their members and relations, exportable to PlantUML and Mermaid. |
| 🧭 **Paradigms** | The paradigms each module uses, with evidence, and the rules skipped where a paradigm is absent, each with its reason. |

![A UML class diagram of one module](https://raw.githubusercontent.com/NackBard/Nomos/main/docs/images/class-diagram.png)

## Languages

Each analyzer comes in its own language pack, so you install only what your project uses. When the folder has files of a language whose pack is missing, Nomos offers to install it.

| Pack | Languages | Needs on your machine |
|---|---|---|
| **Nomos: C#** | C# | .NET runtime (installed for you by the .NET Install Tool) |
| **Nomos: Go** | Go | nothing: a binary for your platform |
| **Nomos: TypeScript and JavaScript** | TypeScript, JavaScript | nothing beyond VS Code |
| **Nomos: Python** | Python | Python 3.10 or newer |
| **Nomos: Java** | Java | JDK 17 or newer |
| **Nomos: Kotlin** | Kotlin | Java 17 or newer |
| **Nomos: Ruby** | Ruby | Ruby 3.3 or newer |

The status bar says when there is nothing to analyze.

## Settings

The gear on the side bar (**Nomos: Settings**) turns the metrics above the code on and off, sets how findings look in the editor and whether a save runs the analysis, and leads to the practices and to all `nomos.*` settings.

- **Analysis runs when you ask.** After the first run, Nomos analyzes again by itself only when you change the practices or the language packs. `nomos.analyzeOnSave` (off by default) runs it after each save.
- **`nomos.json`** in the folder root replaces the defaults: which analyzers run and how, rule overrides, layers, paradigms.

## Built-in Score, AI Assistants & MCP

- **Nomos Score**: scores from 0 to 100 with transparent formulas, key problems with direct jumps to code, propagation hubs, and module dashboards.
- **AI Chat & Commands** (`@nomos-review`, `@nomos-perf`, `@nomos-arch`): powered by VS Code's built-in language model API (`vscode.lm`) — no extra SDK or API keys required.
- **Built-in MCP Server**: automatically registered in VS Code (`nomos_overview`, `nomos_score`, `nomos_findings`, `nomos_dependencies`, `nomos_cycles`, `nomos_hotspots`, `nomos_diff`, `nomos_source` and more) so any MCP-capable coding agent can inspect your architecture.

## Good to know

- The interface follows the language of VS Code: English or Russian.
- Findings are heuristics. Read them as observations to check, not as a quality gate.
- The analysis runs on your machine. Nomos sends nothing anywhere.

## Links

[Source code](https://github.com/NackBard/Nomos) · [Changelog](https://github.com/NackBard/Nomos/blob/main/extension/CHANGELOG.md) · [Issues](https://github.com/NackBard/Nomos/issues) · MIT License
