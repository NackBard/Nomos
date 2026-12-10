# Nomos

**English** · [Русский](README.ru.md)

**Architectural X-ray & structural context for developers and AI agents — 100% local, statistics and observations without verdicts.**

Dependencies, metrics, algorithmic complexity, paradigms, concurrency (`CON001–CON006`), patterns, clean code and basic security for **C#, Go, TypeScript, JavaScript, Python, Java, Kotlin and Ruby**.

Every result is a heuristic. Each finding states how confident it is and why it was raised. Nomos gives statistics for a developer (or an AI coding agent via MCP / copied context) to read: there are no acceptance thresholds, no pass/fail grades and no exit codes that depend on the number of findings.

![Architecture View (Onion / Clean) drawn by Nomos](docs/images/architecture-view.png)

## VS Code extensions

| Extension | What it does |
|---|---|
| [**Nomos**](https://marketplace.visualstudio.com/items?itemName=honestarchitector.nomos) | The unified core: interactive Inspector with smart onboarding and Git/confidence filters, Quick Fixes (`nomos-disable-next-line`), smart clickable CodeLens, **Architecture View** by default (6 patterns + `ARCH001` violation detection + one-click toolbar switcher), colored **Type Architecture** zones (by role or by file, `← Modules` navigation), clean directed dependency graph & **DSM matrix** without multi-edges, automatic third-party exclusions (`.gitignore`, `.gitmodules`, `nomos.exclude`, **Manage Exclusions**), UML class diagrams, built-in Score dashboards (**Overview** & **Graph analytics**), optional first-run **Quick Tour**, auto-hiding AI buttons (`nomos.ai.uiButtons`), built-in chat participants (`@nomos-review`, `@nomos-perf`, `@nomos-arch`) and embedded MCP server; works 100% offline without AI; English and Russian UI |
| **Nomos: C#**, **Go**, **TypeScript and JavaScript**, **Python**, **Java**, **Kotlin**, **Ruby** | Language packs, one native analyzer per language with built-in third-party folder skips, incremental caching, and concurrency heuristics (`CON001–CON006`). The Inspector detects your workspace languages and offers missing packs in one click |

<table>
<tr>
<td width="50%"><img src="docs/images/type-architecture.png" alt="Type Architecture View with colored zones in Nomos"><br><sub>Type Architecture: colored role zones with zero multi-edge spaghetti</sub></td>
<td width="50%"><img src="docs/images/graph-modules.png" alt="Directed layered dependency graph drawn by Nomos"><br><sub>Directed module graph with clean Display menu and single-edge links</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/dsm-matrix.png" alt="Dependency Structure Matrix (DSM) in Nomos"><br><sub>Dependency Structure Matrix (DSM) for large projects</sub></td>
<td width="50%"><img src="docs/images/score-system.png" alt="The system dashboard of Nomos Score"><br><sub>Nomos Score Overview: scores, key problems and jumps to code</sub></td>
</tr>
</table>

## Parts

Nomos ships in three parts (D-056, D-062):

- **The core**, the VS Code extension in `extension/`: the Inspector, dependency graph, UML class diagram, Score dashboards (D-072), built-in AI assistants and MCP server (D-073), findings, settings, localization. It knows no language.
- **The rule catalog**, `rules.json` and `practices.json`, built from `spec/`. It ships inside the core.
- **Language analyzers**, `analyzers/<language>/`, each built on the language's own tools. They ship as separate packs: `nomos-csharp`, `nomos-go`, `nomos-typescript` (TypeScript and JavaScript), `nomos-python`, `nomos-java`, `nomos-kotlin`, `nomos-ruby`.

The shared `contracts/` (data formats), `spec/` (formulas, rules, paradigms) and `conformance/` (reference cases every analyzer passes) are one law for all languages.

Next to them is `ci/` (`nomos-ci` for pipelines).

### Documentation

Each of these documents has a Russian copy next to it (`.ru.md`). The working documents (the specifications in `spec/`, the decisions and the roadmap) are in Russian only.

| | |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | how the core, the analyzers and the contracts fit together |
| [Adding a language](docs/EXTENDING.md) | a new analyzer from the manifest to the pack |
| [Rule catalog](docs/ANALYZERS.md) | every rule and practice, generated from `spec/` |
| [Conformance](conformance/README.md) | the reference cases every analyzer passes |
| [Translating](docs/TRANSLATING.md) | how to add an interface language |
| [Decision log](docs/DECISIONS.md) | the list of decisions; the decisions themselves are in [docs/decisions](docs/decisions/) |
| [Roadmap](docs/ROADMAP.md) | stages; what is done is in [roadmap-done](docs/roadmap-done.md) |

## Build and check

The extension and the packs are built from `extension/`:

```powershell
cd extension
npm install
npm test                                # the core without VS Code
npm run check-boundary                  # no language-specific code in the core
npm run package -- --target win32-x64   # dist/: the core and the language packs
```

The C# analyzer (needs the .NET 10 SDK):

```powershell
cd analyzers/csharp
dotnet build Nomos.slnx
dotnet test Nomos.slnx
dotnet run --project src/Nomos.Analyzer.CSharp -- manifest
dotnet run --project src/Nomos.Analyzer.CSharp -- analyze --root tests/fixtures/golden/sample-project --sarif nomos.sarif > facts.json
```

Facts go to stdout, findings to the SARIF file.

Conformance runs every analyzer on the same cases:

```powershell
cd conformance/runner
npm install
npm run all
```

More on the harness and its commands is in [conformance/README.md](conformance/README.md).

## GitHub Action & CI (`nomos-ci`)

Add architectural delta comments to pull requests (Score delta, new/gone module cycles, new blast-radius hubs, new high-confidence findings — no blocking verdicts):

```yaml
- uses: NackBard/Nomos@v0.3.0
  with:
    locale: en # or ru
```

Or run the CLI locally without `nomos.json`:

```powershell
cd ci
npm install
npm run build
node dist/cli.js --root <project-dir> --download-packs --out .nomos --locale en
```

## Analyzer protocol

```
nomos-<language> manifest
nomos-<language> analyze --root <path> [--sarif <file>] [--config <nomos.json>] [--rules <id,id>]
```

| Exit code | Meaning |
|---|---|
| 0 | success |
| 1 | unexpected error |
| 2 | usage error |
| 3 | the input is not usable |
| 4 | partial result |

The number of findings and the scores do not affect the exit code.

## License

[MIT](LICENSE). The Marketplace publisher is `honestarchitector`.
