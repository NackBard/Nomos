# Nomos

**Architectural X-ray & structural context for VS Code and AI agents: Architecture View by default (6 patterns), colored Type Architecture zones, clean dependency graphs & DSM matrix without multi-edges, UML class diagrams, concurrency analysis, built-in Score dashboards, Quick Tour, and an embedded MCP server — 100% local, without verdicts.**

Nomos analyzes your workspace with native tools for each language and gives you a clear map of your codebase: an interactive **Inspector** side panel, **Architecture View** by default (Layered, Onion/Clean, Hexagonal, MVC/MVVM, Microkernel, Pipes & Filters with violation detection and a one-click toolbar switcher to Dependency Graph or DSM matrix), **Type Architecture** (colored zones by role or by file, with `← Modules` breadcrumb navigation and zero multi-edges), UML class diagrams, built-in **Score dashboards** (Overview + Graph analytics with direct jump to problem code), active paradigms per module (including **concurrency**), an optional first-run **Quick Tour**, and heuristic findings (`CON001–CON006`, `ARCH001`, design, algorithms, clean code, security) with confidence, explanations, and Quick Fixes. Everything runs 100% locally — no AI or API keys required (AI buttons stay hidden automatically when no AI agent is connected), and when you do use an AI coding agent, Nomos feeds it compact architectural context via one-click **AI context**, VS Code Chat (`@nomos-*`), or the embedded **MCP server**.

![Architecture View (Onion / Clean) in Nomos](https://raw.githubusercontent.com/NackBard/Nomos/main/docs/images/architecture-view.png)

## Quick start

1. Install **Nomos** — the empty Inspector automatically detects languages in your workspace and offers a one-click **Install** button for any missing language pack.
2. Open the **Nomos** icon in the Activity Bar.
3. Press **Analyze Workspace**. Nothing runs until you ask.

No configuration is needed: without a `nomos.json`, every installed analyzer runs on the folder with its defaults.

## What you get

| | |
|---|---|
| 🔎 **Interactive Inspector** | Live card for the active file, cycle banner, `This file` / `All findings` tabs, debounced instant search, **Git changes** and **High + medium** confidence filters, info-pattern toggle, before/after deltas, and pagination for large repositories. |
| 📊 **Built-in Score Dashboards** | Split into **Overview** (scores, key problems with direct links to code lines, propagation hubs, module table) and **Graph analytics** (Martin's main sequence, Ca×Ce, core & periphery, percolation, blast radius). Double-click any graph node to inspect its module. |
| ⚡ **Quick Fixes (`Ctrl+.`)** | Suppress any finding with `nomos-disable-next-line <ruleId>`, jump to its module on the graph or in Score, copy compact AI context, or ask VS Code Chat. |
| 📏 **Smart CodeLens** | Clickable metrics above non-trivial functions and types (`notable` by default, or `all` / `off`) that open the entity directly in Score. |
| 🏛️ **Architecture View (Default, 6 Patterns)** | Opens by default with a one-click toolbar switcher (**Architecture** / **Dependency graph** / **DSM matrix**). Groups modules into colored architectural zones (**Layered**, **Onion / Clean**, **Hexagonal**, **MVC / MVVM**, **Microkernel**, **Pipes & Filters**) with auto-detection or manual rules (`nomos.architecture.layerRules`), highlights direction violations with exact `file:line` jumps, and duplicates them in **Problems** (`ARCH001`) and **Score**. |
| 🧩 **Type Architecture & UML** | Double-click any module to inspect its types in colored zones (**Entrypoints**, **Contracts**, **Core Logic**, **Data & Models**, **Utilities**, **Neighboring Modules**) or **By file**, switch in one click to **Type graph** or **UML classes** (exportable to PlantUML and Mermaid), and return via **`← Modules`** (`Alt+←`). |
| 🕸️ **Clean Graph & DSM Matrix** | Zero multi-edges (at most one weight-scaled curve per pair), a clean **Display** menu for direction, transitive reduction, utility-hub filtering, and folder folding, **Focus** ego-graph selector (`1`/`2` hops, `Blast Radius`), file spotlight on `Show on graph`, and an opt-in **DSM matrix**. |
| 🔀 **Concurrency Analysis** | Detects `async`, threads, channels, locks, and reactive streams across all 8 languages and flags common concurrency pitfalls (`CON001–CON006`: blocking in async, fire-and-forget tasks, `await` in loops/locks, shared mutable state, unmanaged subscriptions, missing cancellation). |
| 🛡️ **Smart Scope & Third-Party Exclusions** | Automatically skips third-party and vendored code across all 8 languages (`.gitignore` with `!` negations, `.gitmodules`, `vendor`/`third_party`/`externals`/`submodules`, plus NuGet `packages/` in C#). Never shows third-party problems; lists your module's **External packages** cleanly in its card, with one-click **Exclude** and **Manage Exclusions** (`nomos.manageExcludes`) to hide or restore folders anytime. |
| 🎓 **Optional Quick Tour** | Gently offers a 5-step interactive tour on first launch in a new workspace (never opens without consent; always available via **Nomos: Quick Tour**). |
| 🤖 **Optional AI & MCP Bridge** | One-click **AI context** (Markdown for any external agent), VS Code Chat participants (`@nomos-review`, `@nomos-perf`, `@nomos-arch` via `vscode.lm`), and an embedded zero-dependency **MCP server** (`nomos_overview`, `nomos_score`, `nomos_findings`, `nomos_dependencies`, `nomos_cycles`, `nomos_hotspots`, `nomos_diff`, `nomos_source`). |

<table>
<tr>
<td width="50%"><img src="https://raw.githubusercontent.com/NackBard/Nomos/main/docs/images/type-architecture.png" alt="Type Architecture View with colored zones in Nomos"><br><sub>Type Architecture: colored role zones with zero multi-edge spaghetti</sub></td>
<td width="50%"><img src="https://raw.githubusercontent.com/NackBard/Nomos/main/docs/images/graph-modules.png" alt="Clean Dependency Graph of modules in Nomos"><br><sub>Directed module graph with clean Display menu and single-edge links</sub></td>
</tr>
<tr>
<td width="50%"><img src="https://raw.githubusercontent.com/NackBard/Nomos/main/docs/images/dsm-matrix.png" alt="Dependency Structure Matrix (DSM) in Nomos"><br><sub>Dependency Structure Matrix (DSM) for large projects</sub></td>
<td width="50%"><img src="https://raw.githubusercontent.com/NackBard/Nomos/main/docs/images/score-system.png" alt="Nomos Score Overview dashboard"><br><sub>Score Overview: scores, key problems and jumps to code</sub></td>
</tr>
</table>

## Languages

Each analyzer comes in its own language pack, so you install only what your project uses. The Inspector detects workspace languages automatically and offers to install missing packs.

| Pack | Languages | Needs on your machine |
|---|---|---|
| **Nomos: C#** | C# | .NET runtime (installed for you by the .NET Install Tool) |
| **Nomos: Go** | Go | nothing: a binary for your platform |
| **Nomos: TypeScript and JavaScript** | TypeScript, JavaScript | nothing beyond VS Code |
| **Nomos: Python** | Python | Python 3.10 or newer |
| **Nomos: Java** | Java | JDK 17 or newer |
| **Nomos: Kotlin** | Kotlin | Java 17 or newer |
| **Nomos: Ruby** | Ruby | Ruby 3.3 or newer |

## Settings

The gear on the side bar (**Nomos: Settings**) controls `nomos.codeLens` (`notable` / `all` / `off`), how findings look in the editor (`nomos.diagnostics`, `nomos.diagnostics.includeInfo`), `nomos.graph.viewMode` (`architecture` by default, or `graph` / `dsm` / `auto`), `nomos.architecture.pattern` & `nomos.architecture.layerRules`, `nomos.exclude` / `nomos.respectGitignore` / `nomos.excludeGitSubmodules`, `nomos.ai.uiButtons` (`auto` / `always` / `never`), `nomos.analyzeOnSave`, workspace practices, **Manage Exclusions**, and reopening the **Quick Tour**.

- **Analysis runs when you ask.** Cached snapshots restore immediately on reopen; `nomos.analyzeChanged` refreshes only modified languages with incremental caching.
- **`nomos.json`** in the folder root replaces the defaults: which analyzers run and how, rule overrides, layers, paradigms.

## Good to know

- **Works 100% without AI.** Static analysis, graphs, UML, Score, Quick Fixes, and the Inspector never require Copilot, chat models, or API keys.
- **No verdicts.** Findings are heuristics with confidence and explanations; there are no pass/fail gates.
- **100% local.** All analysis runs on your machine. Nomos sends nothing anywhere.
- **Bilingual UI:** English and Russian, following your VS Code language.

## Links

[Source code](https://github.com/NackBard/Nomos) · [Changelog](https://github.com/NackBard/Nomos/blob/main/extension/CHANGELOG.md) · [Issues](https://github.com/NackBard/Nomos/issues) · MIT License
