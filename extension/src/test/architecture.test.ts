import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeArchitecture,
  resolveArchitecturePattern,
  resolveLayerRules,
  shouldReportInProblems,
} from "../core/architecture";
import { buildArchitectureContext } from "../core/aiContext";
import type { AnalysisRun, Dependency, Facts, Module } from "../core/model";

function makeRun(
  modules: { id: string; name?: string; files?: string[]; ca?: number; ce?: number; abstractness?: number }[],
  deps: { from: string; to: string; kind?: string; file?: string; line?: number }[],
  cycles: string[][] = [],
): AnalysisRun {
  const mods: Module[] = modules.map((m) => ({
    id: m.id,
    name: m.name ?? m.id.split("/").pop() ?? m.id,
    files: m.files ?? [`${m.id}/index.txt`],
    loc: 50,
    metrics: {
      ...(m.ca !== undefined ? { ca: m.ca } : {}),
      ...(m.ce !== undefined ? { ce: m.ce } : {}),
      ...(m.abstractness !== undefined ? { abstractness: m.abstractness } : {}),
    },
    paradigmEvidence: [],
  }));
  const dependencies: Dependency[] = deps.map((d) => ({
    from: d.from,
    to: d.to,
    kind: d.kind ?? "import",
    phase: "runtime",
    ...(d.file ? { location: { file: d.file, startLine: d.line ?? 1 } } : {}),
  }));
  const facts: Facts = {
    schemaVersion: "1.3.0",
    analyzer: { name: "toy", version: "0.0.1", language: "toy" },
    files: mods.flatMap((m) => m.files.map((path) => ({ path, loc: 50, lines: 50, module: m.id }))),
    modules: mods,
    types: [],
    functions: [],
    dependencies,
    cycles: cycles.map((members) => ({ level: "module", members })),
    skippedRules: [],
    diagnostics: [],
  };
  return { language: "toy", root: ".", facts, findings: [], partial: false };
}

test("resolveArchitecturePattern and resolveLayerRules normalize input safely", () => {
  assert.equal(resolveArchitecturePattern("onion"), "onion");
  assert.equal(resolveArchitecturePattern("microkernel"), "microkernel");
  assert.equal(resolveArchitecturePattern("unknown"), "auto");
  assert.equal(resolveArchitecturePattern(undefined), "auto");

  assert.deepEqual(resolveLayerRules({ " src/ui/** ": " Presentation ", "": "domain", bad: 42 }), {
    "src/ui/**": "presentation",
  });
  assert.deepEqual(resolveLayerRules(null), {});
  assert.deepEqual(resolveLayerRules(["a"]), {});
});

test("Layered: detects upward violations with exact dependency location", () => {
  const run = makeRun(
    [
      { id: "src/ui/web" },
      { id: "src/application/orders" },
      { id: "src/domain/order" },
      { id: "src/infra/db" },
      { id: "src/shared/utils" },
    ],
    [
      { from: "src/ui/web", to: "src/application/orders" },
      { from: "src/application/orders", to: "src/domain/order" },
      { from: "src/domain/order", to: "src/infra/db" },
      { from: "src/infra/db", to: "src/shared/utils" },
      // Violation: infra -> ui (upward)
      { from: "src/infra/db", to: "src/ui/web", file: "src/infra/db/repo.txt", line: 17 },
    ],
  );

  const report = analyzeArchitecture([run], "layered");
  assert.equal(report.pattern, "layered");
  assert.equal(report.mode, "manual");
  assert.equal(report.publishToProblems, true);
  assert.equal(report.violations.length, 1);
  assert.equal(report.violations[0].kind, "upward");
  assert.equal(report.violations[0].from, "src/infra/db");
  assert.equal(report.violations[0].to, "src/ui/web");
  assert.equal(report.violations[0].file, "src/infra/db/repo.txt");
  assert.equal(report.violations[0].line, 17);
});

test("Onion: auto-detects clean dependency inversion and catches outward violation", () => {
  const run = makeRun(
    [
      { id: "src/adapters/http" },
      { id: "src/adapters/db" },
      { id: "src/application/usecases" },
      { id: "src/domain/entities" },
    ],
    [
      { from: "src/adapters/http", to: "src/application/usecases" },
      { from: "src/adapters/db", to: "src/domain/entities" },
      { from: "src/application/usecases", to: "src/domain/entities" },
      // Outward violation: domain -> adapters
      { from: "src/domain/entities", to: "src/adapters/db", file: "src/domain/entities/user.txt", line: 9 },
    ],
  );

  const report = analyzeArchitecture([run], "onion");
  assert.equal(report.pattern, "onion");
  assert.equal(report.violations.length, 1);
  assert.equal(report.violations[0].kind, "outward");
  assert.equal(report.violations[0].fromRole, "domain");
  assert.equal(report.violations[0].toRole, "adapters");
  assert.equal(report.violations[0].file, "src/domain/entities/user.txt");
  assert.equal(report.violations[0].line, 9);
});

test("Hexagonal: detects outward and cross-adapter violations and auto-wins", () => {
  const run = makeRun(
    [
      { id: "src/driving/http" },
      { id: "src/ports/order-port" },
      { id: "src/core/orders" },
      { id: "src/driven/postgres" },
    ],
    [
      { from: "src/driving/http", to: "src/ports/order-port" },
      { from: "src/core/orders", to: "src/ports/order-port" },
      { from: "src/driven/postgres", to: "src/ports/order-port" },
      // Cross-adapter violation: driving -> driven
      { from: "src/driving/http", to: "src/driven/postgres" },
    ],
  );

  const auto = analyzeArchitecture([run], "auto");
  assert.equal(auto.pattern, "hexagonal");
  assert.equal(auto.violations.length, 1);
  assert.equal(auto.violations[0].kind, "cross-adapter");
  // Fallback file from source module when dependency has no location
  assert.equal(auto.violations[0].file, "src/driving/http/index.txt");
  assert.equal(auto.violations[0].line, 1);
});

test("MVC: auto-detects MVC and catches model -> view upward violation", () => {
  const run = makeRun(
    [
      { id: "src/views/home" },
      { id: "src/controllers/home" },
      { id: "src/models/user" },
    ],
    [
      { from: "src/views/home", to: "src/controllers/home" },
      { from: "src/controllers/home", to: "src/models/user" },
      { from: "src/models/user", to: "src/views/home" },
    ],
  );

  const report = analyzeArchitecture([run], "auto");
  assert.equal(report.pattern, "mvc");
  assert.equal(report.violations.length, 1);
  assert.equal(report.violations[0].kind, "upward");
});

test("Microkernel: detects kernel -> plugin outward and plugin A -> plugin B cross-plugin violations", () => {
  const run = makeRun(
    [
      { id: "src/kernel/host" },
      { id: "src/plugins/auth/login" },
      { id: "src/plugins/auth/token" },
      { id: "src/plugins/billing/invoice" },
      { id: "src/plugins/search/index" },
    ],
    [
      { from: "src/plugins/auth/login", to: "src/kernel/host" },
      { from: "src/plugins/auth/login", to: "src/plugins/auth/token" }, // same plugin group: allowed
      { from: "src/plugins/billing/invoice", to: "src/kernel/host" },
      { from: "src/plugins/search/index", to: "src/kernel/host" },
      // Violations:
      { from: "src/kernel/host", to: "src/plugins/auth/login" }, // outward
      { from: "src/plugins/billing/invoice", to: "src/plugins/auth/login" }, // cross-plugin
    ],
  );

  const report = analyzeArchitecture([run], "auto");
  assert.equal(report.pattern, "microkernel");
  assert.equal(report.violations.length, 2);
  const kinds = report.violations.map((v) => v.kind).sort();
  assert.deepEqual(kinds, ["cross-plugin", "outward"]);
});

test("Pipeline: detects back-edge and cycle violations", () => {
  const run = makeRun(
    [
      { id: "src/ingest/reader" },
      { id: "src/parse/parser" },
      { id: "src/transform/filter" },
      { id: "src/emit/writer" },
    ],
    [
      { from: "src/ingest/reader", to: "src/parse/parser" },
      { from: "src/parse/parser", to: "src/transform/filter" },
      { from: "src/transform/filter", to: "src/emit/writer" },
      // Back-edge: emit -> parse
      { from: "src/emit/writer", to: "src/parse/parser" },
    ],
  );

  const report = analyzeArchitecture([run], "auto");
  assert.equal(report.pattern, "pipeline");
  assert.equal(report.violations.length, 1);
  assert.equal(report.violations[0].kind, "back-edge");

  const cyclicRun = makeRun(
    [
      { id: "src/ingest/reader" },
      { id: "src/parse/parser" },
      { id: "src/transform/filter" },
    ],
    [
      { from: "src/ingest/reader", to: "src/parse/parser" },
      { from: "src/parse/parser", to: "src/transform/filter" },
      { from: "src/transform/filter", to: "src/parse/parser" },
    ],
    [["src/parse/parser", "src/transform/filter"]],
  );
  const cyclic = analyzeArchitecture([cyclicRun], "pipeline");
  assert.ok(cyclic.violations.some((v) => v.kind === "cycle"));
});

test("layerRules override built-in heuristics and isolated unknown modules stay unassigned", () => {
  const run = makeRun(
    [
      { id: "pkg/alpha" },
      { id: "pkg/beta" },
      { id: "pkg/mystery" },
    ],
    [
      { from: "pkg/alpha", to: "pkg/beta" },
    ],
  );

  const report = analyzeArchitecture([run], "onion", {
    "pkg/alpha": "domain",
    "pkg/beta": "adapters",
  });

  const alpha = report.modules.find((m) => m.id === "pkg/alpha")!;
  const beta = report.modules.find((m) => m.id === "pkg/beta")!;
  const mystery = report.modules.find((m) => m.id === "pkg/mystery")!;

  assert.equal(alpha.role, "domain");
  assert.equal(alpha.source, "rule");
  assert.equal(beta.role, "adapters");
  assert.equal(beta.source, "rule");
  assert.equal(mystery.role, "unassigned");
  assert.equal(mystery.source, "unassigned");
  assert.equal(report.violations.length, 1);
  assert.equal(report.violations[0].kind, "outward");
});

test("shouldReportInProblems enforces threshold in auto mode and always allows manual mode", () => {
  assert.equal(shouldReportInProblems({ mode: "manual", fitScore: 20, coverage: 10 }), true);
  assert.equal(shouldReportInProblems({ mode: "auto", fitScore: 65, coverage: 50 }), true);
  assert.equal(shouldReportInProblems({ mode: "auto", fitScore: 64, coverage: 90 }), false);
  assert.equal(shouldReportInProblems({ mode: "auto", fitScore: 80, coverage: 49 }), false);
});

test("analyzeArchitecture is deterministic regardless of input module/edge order", () => {
  const runA = makeRun(
    [{ id: "src/ui/a" }, { id: "src/domain/b" }, { id: "src/infra/c" }],
    [{ from: "src/ui/a", to: "src/domain/b" }, { from: "src/infra/c", to: "src/ui/a" }],
  );
  const runB = makeRun(
    [{ id: "src/infra/c" }, { id: "src/ui/a" }, { id: "src/domain/b" }],
    [{ from: "src/infra/c", to: "src/ui/a" }, { from: "src/ui/a", to: "src/domain/b" }],
  );

  assert.deepEqual(analyzeArchitecture([runA], "auto"), analyzeArchitecture([runB], "auto"));
});

test("buildArchitectureContext formats both overview and specific violation for AI", () => {
  const run = makeRun(
    [{ id: "src/ui/web" }, { id: "src/domain/order" }, { id: "src/infra/db" }],
    [
      { from: "src/ui/web", to: "src/domain/order" },
      { from: "src/infra/db", to: "src/ui/web", file: "src/infra/db/repo.txt", line: 12 },
    ],
  );
  const report = analyzeArchitecture([run], "layered");
  const overview = buildArchitectureContext(report, undefined, undefined, "ru");
  assert.match(overview, /# Nomos Architecture Overview: layered/);
  assert.match(overview, /Pattern deviations \(1\)/);

  const single = buildArchitectureContext(report, report.violations[0], undefined, "en");
  assert.match(single, /ARCH001/);
  assert.match(single, /src\/infra\/db\/repo\.txt:12/);
});
