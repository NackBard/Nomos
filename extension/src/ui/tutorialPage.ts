// Interactive step-by-step tutorial page for Nomos (pure HTML/CSS/JS without VS Code API).
import type { Locale, Translate } from "../core/l10n";

export interface TutorialStep {
  id: string;
  badge: string;
  title: string;
  lead: string;
  bullets: string[];
  tip: string;
  actionCommand?: string;
  actionLabel?: string;
  illustration: string;
}

export interface TutorialStrings {
  pageTitle: string;
  subtitle: string;
  stepOf: string;
  prev: string;
  next: string;
  finish: string;
  skip: string;
  steps: TutorialStep[];
}

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

const ILLUS_ANALYZE = `<svg viewBox="0 0 360 140" class="illus" aria-hidden="true">
  <rect x="14" y="20" width="96" height="100" rx="10" class="i-card"/>
  <rect x="24" y="34" width="52" height="7" rx="3" class="i-accent"/>
  <rect x="24" y="49" width="74" height="5" rx="2.5" class="i-muted"/>
  <rect x="24" y="61" width="66" height="5" rx="2.5" class="i-muted"/>
  <rect x="24" y="73" width="70" height="5" rx="2.5" class="i-muted"/>
  <rect x="24" y="92" width="44" height="16" rx="5" class="i-teal"/>
  <path d="M118 70 H148" class="i-arrow"/>
  <polygon points="154,70 146,65 146,75" class="i-arrow-head"/>
  <rect x="162" y="20" width="184" height="100" rx="10" class="i-card"/>
  <circle cx="192" cy="52" r="14" class="i-teal-fill"/>
  <circle cx="242" cy="52" r="14" class="i-blue-fill"/>
  <circle cx="292" cy="52" r="14" class="i-amber-fill"/>
  <rect x="178" y="78" width="152" height="8" rx="4" class="i-muted"/>
  <rect x="178" y="94" width="108" height="8" rx="4" class="i-muted"/>
</svg>`;

const ILLUS_ARCH = `<svg viewBox="0 0 360 140" class="illus" aria-hidden="true">
  <rect x="18" y="10" width="324" height="34" rx="8" class="i-zone-blue"/>
  <rect x="28" y="21" width="62" height="14" rx="4" class="i-tile"/>
  <rect x="98" y="21" width="62" height="14" rx="4" class="i-tile"/>
  <rect x="168" y="21" width="62" height="14" rx="4" class="i-tile"/>
  <rect x="18" y="53" width="324" height="34" rx="8" class="i-zone-purple"/>
  <rect x="28" y="64" width="72" height="14" rx="4" class="i-tile"/>
  <rect x="108" y="64" width="72" height="14" rx="4" class="i-tile"/>
  <rect x="18" y="96" width="324" height="34" rx="8" class="i-zone-teal"/>
  <rect x="28" y="107" width="84" height="14" rx="4" class="i-tile"/>
  <rect x="120" y="107" width="84" height="14" rx="4" class="i-tile"/>
  <path d="M265 107 Q 295 65 215 35" class="i-violation"/>
</svg>`;

const ILLUS_TYPES = `<svg viewBox="0 0 360 140" class="illus" aria-hidden="true">
  <rect x="16" y="12" width="156" height="52" rx="8" class="i-zone-teal"/>
  <rect x="26" y="34" width="62" height="18" rx="4" class="i-tile"/>
  <rect x="96" y="34" width="62" height="18" rx="4" class="i-tile"/>
  <rect x="188" y="12" width="156" height="52" rx="8" class="i-zone-purple"/>
  <rect x="198" y="34" width="62" height="18" rx="4" class="i-tile"/>
  <rect x="268" y="34" width="62" height="18" rx="4" class="i-tile"/>
  <rect x="16" y="76" width="156" height="52" rx="8" class="i-zone-amber"/>
  <rect x="26" y="98" width="62" height="18" rx="4" class="i-tile"/>
  <rect x="96" y="98" width="62" height="18" rx="4" class="i-tile"/>
  <rect x="188" y="76" width="156" height="52" rx="8" class="i-zone-green"/>
  <rect x="198" y="98" width="132" height="18" rx="4" class="i-tile"/>
  <path d="M158 43 Q 173 30 198 43" class="i-link"/>
  <path d="M229 52 Q 210 76 158 107" class="i-link"/>
</svg>`;

const ILLUS_SCORE = `<svg viewBox="0 0 360 140" class="illus" aria-hidden="true">
  <rect x="18" y="16" width="112" height="108" rx="10" class="i-card"/>
  <circle cx="74" cy="64" r="32" class="i-ring-bg"/>
  <circle cx="74" cy="64" r="32" class="i-ring-fg" stroke-dasharray="152 201" transform="rotate(-90 74 64)"/>
  <text x="74" y="70" text-anchor="middle" class="i-score-txt">86</text>
  <rect x="146" y="16" width="196" height="108" rx="10" class="i-card"/>
  <rect x="162" y="34" width="150" height="10" rx="5" class="i-teal-fill"/>
  <rect x="162" y="56" width="124" height="10" rx="5" class="i-blue-fill"/>
  <rect x="162" y="78" width="96" height="10" rx="5" class="i-amber-fill"/>
  <rect x="162" y="100" width="138" height="10" rx="5" class="i-purple-fill"/>
</svg>`;

const ILLUS_SETTINGS = `<svg viewBox="0 0 360 140" class="illus" aria-hidden="true">
  <rect x="24" y="18" width="312" height="104" rx="10" class="i-card"/>
  <rect x="44" y="38" width="140" height="8" rx="4" class="i-muted"/>
  <rect x="274" y="32" width="42" height="20" rx="10" class="i-teal-fill"/>
  <circle cx="306" cy="42" r="7" class="i-knob"/>
  <rect x="44" y="68" width="168" height="8" rx="4" class="i-muted"/>
  <rect x="274" y="62" width="42" height="20" rx="10" class="i-blue-fill"/>
  <circle cx="306" cy="72" r="7" class="i-knob"/>
  <rect x="44" y="98" width="122" height="8" rx="4" class="i-muted"/>
  <rect x="274" y="92" width="42" height="20" rx="10" class="i-muted"/>
  <circle cx="284" cy="102" r="7" class="i-knob"/>
</svg>`;

/** Builds localized tutorial content from the active translator. */
export function tutorialStrings(t: Translate): TutorialStrings {
  return {
    pageTitle: t("Nomos: Quick Tour"),
    subtitle: t("Static code inspection: architecture, dependencies, and explainable heuristics without verdicts."),
    stepOf: t("Step {0} of {1}"),
    prev: t("← Back"),
    next: t("Next →"),
    finish: t("Finish tour"),
    skip: t("Close"),
    steps: [
      {
        id: "analyze",
        badge: t("1 · Start"),
        title: t("Facts and heuristics, not verdicts"),
        lead: t("Nomos inspects your project using native language analyzers and reports raw metrics alongside explainable heuristics — no pass/fail gates."),
        bullets: [
          t("Open the Nomos sidebar to see detected languages and install any missing language packs in one click."),
          t("Run 'Analyze Workspace' once — results are cached and restored automatically on the next startup."),
          t("Use 'Analyze Changed Files' for fast incremental updates while editing."),
        ],
        tip: t("Tip: you do not need a config file — Nomos discovers supported files automatically."),
        actionCommand: "nomos.analyze",
        actionLabel: t("Analyze Workspace"),
        illustration: ILLUS_ANALYZE,
      },
      {
        id: "architecture",
        badge: t("2 · Modules"),
        title: t("Architecture View & Dependency Graph"),
        lead: t("By default, Nomos opens the Architecture View — modules are grouped into colored layers with pattern deviations highlighted right away."),
        bullets: [
          t("Switch the architectural lens (Layered, Onion, Hexagonal, MVC, Microkernel, Pipeline) directly in the top bar."),
          t("Use the view dropdown to switch in one click between Architecture, Dependency Graph, and DSM Matrix."),
          t("In the Dependency Graph, layout direction and decluttering filters live neatly inside the Display menu."),
        ],
        tip: t("Tip: point at any module to reveal its links without cluttering the canvas."),
        actionCommand: "nomos.showGraph",
        actionLabel: t("Open Architecture View"),
        illustration: ILLUS_ARCH,
      },
      {
        id: "types",
        badge: t("3 · Types"),
        title: t("Type Architecture & Navigation"),
        lead: t("Click into any module (or a link between two modules) to inspect its types organized into colored zones — with zero multi-edge spaghetti."),
        bullets: [
          t("Types are grouped by role (Entrypoints, Contracts, Core Logic, Data, Utilities, Neighboring Modules) or by file."),
          t("Switch the dropdown between Type Architecture, Type Graph, and UML Classes at any time."),
          t("Click '← Modules' in the top-left corner (or press Alt+←) to return to the module overview."),
        ],
        tip: t("Tip: use 'Show on Dependency Graph' from any editor file to highlight its module and types."),
        actionCommand: "nomos.revealInGraph",
        actionLabel: t("Show current file on graph"),
        illustration: ILLUS_TYPES,
      },
      {
        id: "score",
        badge: t("4 · Metrics"),
        title: t("Nomos Score & Editor Metrics"),
        lead: t("Double-click any module or type to open its Score breakdown: cohesion, coupling, complexity, cycles, and scalability."),
        bullets: [
          t("CodeLens above notable functions and types shows WMC, CBO, LCOM4, and cyclomatic complexity right in the editor."),
          t("Findings include confidence and an explanation; suppress intentional cases via the Quick Fix 'nomos-disable-next-line'."),
          t("Compare before/after deltas directly in the Score panel after refactoring."),
        ],
        tip: t("Tip: by default CodeLens highlights only notable symbols so trivial getters stay quiet."),
        actionCommand: "nomos.showScore",
        actionLabel: t("Open Nomos Score"),
        illustration: ILLUS_SCORE,
      },
      {
        id: "settings",
        badge: t("5 · Customize"),
        title: t("Tailor Nomos to your workflow"),
        lead: t("Everything in Nomos is adjustable from one compact Settings menu — practices, editor noise level, graph view, and AI integration."),
        bullets: [
          t("Third-party libraries and vendored folders (.gitignore, .gitmodules, vendor/third_party) are excluded automatically; use 'Exclude' on any module or 'Manage Exclusions' to hide or restore folders in one click."),
          t("Choose Practices to focus only on the rule groups that matter to your team."),
          t("Switch editor diagnostics between faint hints, underlined Problems, or sidebar-only."),
          t("AI buttons ('AI context' and 'Ask AI') appear automatically only when a connected AI agent is detected."),
        ],
        tip: t("You can reopen this tour anytime via Command Palette → 'Nomos: Quick Tour'."),
        actionCommand: "nomos.settings",
        actionLabel: t("Open Nomos Settings"),
        illustration: ILLUS_SETTINGS,
      },
    ],
  };
}

/** Renders the self-contained interactive tutorial HTML page. */
export function tutorialPage(nonce: string, strings: TutorialStrings, locale: Locale): string {
  const payload = JSON.stringify({
    stepOf: strings.stepOf,
    prev: strings.prev,
    next: strings.next,
    finish: strings.finish,
    steps: strings.steps,
  }).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<title>${escape(strings.pageTitle)}</title>
<style nonce="${nonce}">
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; min-height: 100%; color: var(--vscode-foreground); background: var(--vscode-editor-background); font: 13px/1.55 var(--vscode-font-family); }
  body { display: flex; justify-content: center; padding: 28px 20px 44px;
    background-image: radial-gradient(color-mix(in srgb, var(--vscode-foreground) 7%, transparent) 1px, transparent 1px);
    background-size: 22px 22px; }
  .shell { width: 100%; max-width: 760px; display: flex; flex-direction: column; gap: 18px; }
  .top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
  h1 { margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -.01em; }
  .sub { margin: 4px 0 0; color: var(--vscode-descriptionForeground); font-size: 12.5px; }
  .steps-nav { display: flex; gap: 6px; flex-wrap: wrap; }
  .step-pill { border: 1px solid color-mix(in srgb, var(--vscode-foreground) 16%, transparent); background: color-mix(in srgb, var(--vscode-editor-background) 85%, var(--vscode-foreground) 4%);
    color: var(--vscode-descriptionForeground); border-radius: 999px; padding: 4px 11px; font: 11.5px/1.3 var(--vscode-font-family); cursor: pointer; transition: all .14s ease; }
  .step-pill:hover { color: var(--vscode-foreground); border-color: color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 60%, transparent); }
  .step-pill.active { color: var(--vscode-button-foreground); background: var(--vscode-button-background); border-color: transparent; font-weight: 600; }
  .step-pill.done { color: #2bb39a; border-color: color-mix(in srgb, #2bb39a 45%, transparent); }
  .progress { height: 4px; border-radius: 999px; background: color-mix(in srgb, var(--vscode-foreground) 10%, transparent); overflow: hidden; }
  .progress-bar { height: 100%; width: 20%; border-radius: 999px; background: linear-gradient(90deg, #2bb39a, #3b8eea); transition: width .22s ease; }
  .card { background: color-mix(in srgb, var(--vscode-editor-background) 94%, var(--vscode-foreground) 6%);
    border: 1px solid color-mix(in srgb, var(--vscode-foreground) 14%, transparent); border-radius: 14px; padding: 22px 24px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, .2); display: flex; flex-direction: column; gap: 14px; }
  .card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .badge { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: #3b8eea; }
  .counter { font-size: 11.5px; color: var(--vscode-descriptionForeground); }
  h2 { margin: 0; font-size: 18px; font-weight: 700; }
  .lead { margin: 0; font-size: 13.5px; color: var(--vscode-foreground); }
  .illus-wrap { border-radius: 10px; padding: 10px; background: color-mix(in srgb, var(--vscode-editor-background) 78%, var(--vscode-foreground) 4%);
    border: 1px solid color-mix(in srgb, var(--vscode-foreground) 10%, transparent); }
  .illus { width: 100%; max-height: 150px; display: block; }
  .i-card { fill: color-mix(in srgb, var(--vscode-editor-background) 90%, var(--vscode-foreground) 10%); stroke: color-mix(in srgb, var(--vscode-foreground) 20%, transparent); stroke-width: 1.2; }
  .i-accent { fill: #3b8eea; }
  .i-muted { fill: color-mix(in srgb, var(--vscode-foreground) 22%, transparent); }
  .i-teal { fill: color-mix(in srgb, #2bb39a 30%, transparent); stroke: #2bb39a; stroke-width: 1.2; }
  .i-teal-fill { fill: #2bb39a; }
  .i-blue-fill { fill: #3b8eea; }
  .i-amber-fill { fill: #e6a23c; }
  .i-purple-fill { fill: #8175e8; }
  .i-knob { fill: var(--vscode-editor-background); }
  .i-arrow { stroke: var(--vscode-descriptionForeground); stroke-width: 2; }
  .i-arrow-head { fill: var(--vscode-descriptionForeground); }
  .i-zone-blue { fill: color-mix(in srgb, #3b8eea 14%, transparent); stroke: #3b8eea; stroke-width: 1.2; }
  .i-zone-purple { fill: color-mix(in srgb, #8175e8 14%, transparent); stroke: #8175e8; stroke-width: 1.2; }
  .i-zone-teal { fill: color-mix(in srgb, #2bb39a 14%, transparent); stroke: #2bb39a; stroke-width: 1.2; }
  .i-zone-amber { fill: color-mix(in srgb, #e6a23c 14%, transparent); stroke: #e6a23c; stroke-width: 1.2; }
  .i-zone-green { fill: color-mix(in srgb, #85b83b 14%, transparent); stroke: #85b83b; stroke-width: 1.2; }
  .i-tile { fill: var(--vscode-editor-background); stroke: color-mix(in srgb, var(--vscode-foreground) 24%, transparent); stroke-width: 1; }
  .i-violation { fill: none; stroke: var(--vscode-errorForeground, #f85149); stroke-width: 2; stroke-dasharray: 5 3; }
  .i-link { fill: none; stroke: #3b8eea; stroke-width: 1.8; }
  .i-ring-bg { fill: none; stroke: color-mix(in srgb, var(--vscode-foreground) 14%, transparent); stroke-width: 8; }
  .i-ring-fg { fill: none; stroke: #2bb39a; stroke-width: 8; stroke-linecap: round; }
  .i-score-txt { fill: var(--vscode-foreground); font-size: 20px; font-weight: 700; }
  ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; }
  li { color: var(--vscode-foreground); }
  .tip { padding: 9px 12px; border-radius: 8px; font-size: 12px; color: var(--vscode-descriptionForeground);
    background: color-mix(in srgb, #3b8eea 10%, transparent); border: 1px solid color-mix(in srgb, #3b8eea 28%, transparent); }
  .action-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  button { font: inherit; border-radius: 7px; padding: 6px 14px; cursor: pointer; border: 1px solid transparent; transition: filter .12s ease; }
  button:hover:not(:disabled) { filter: brightness(1.08); }
  button:disabled { opacity: .45; cursor: default; }
  .btn-primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); font-weight: 600; }
  .btn-secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  .btn-ghost { color: var(--vscode-descriptionForeground); background: transparent; border-color: color-mix(in srgb, var(--vscode-foreground) 18%, transparent); }
  .footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .footer-nav { display: flex; gap: 8px; }
</style>
</head>
<body>
<main class="shell">
  <header class="top">
    <div>
      <h1>${escape(strings.pageTitle)}</h1>
      <p class="sub">${escape(strings.subtitle)}</p>
    </div>
    <button type="button" class="btn-ghost" id="closeBtn">${escape(strings.skip)}</button>
  </header>

  <nav class="steps-nav" id="stepsNav"></nav>
  <div class="progress"><div class="progress-bar" id="progressBar"></div></div>

  <section class="card" id="card">
    <div class="card-head">
      <span class="badge" id="badge"></span>
      <span class="counter" id="counter"></span>
    </div>
    <h2 id="title"></h2>
    <p class="lead" id="lead"></p>
    <div class="illus-wrap" id="illusWrap"></div>
    <ul id="bullets"></ul>
    <div class="tip" id="tip"></div>
    <div class="action-row" id="actionRow"></div>
  </section>

  <footer class="footer">
    <button type="button" class="btn-secondary" id="prevBtn">${escape(strings.prev)}</button>
    <div class="footer-nav">
      <button type="button" class="btn-primary" id="nextBtn">${escape(strings.next)}</button>
    </div>
  </footer>
</main>
<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const data = ${payload};
  let index = 0;

  const stepsNav = document.getElementById("stepsNav");
  const progressBar = document.getElementById("progressBar");
  const badge = document.getElementById("badge");
  const counter = document.getElementById("counter");
  const title = document.getElementById("title");
  const lead = document.getElementById("lead");
  const illusWrap = document.getElementById("illusWrap");
  const bullets = document.getElementById("bullets");
  const tip = document.getElementById("tip");
  const actionRow = document.getElementById("actionRow");
  const prevBtn = document.getElementById("prevBtn");
  const nextBtn = document.getElementById("nextBtn");
  const closeBtn = document.getElementById("closeBtn");

  function fmt(template, a, b) {
    return template.replace("{0}", String(a)).replace("{1}", String(b));
  }

  function render() {
    const step = data.steps[index];
    const total = data.steps.length;
    progressBar.style.width = ((index + 1) / total * 100) + "%";
    badge.textContent = step.badge;
    counter.textContent = fmt(data.stepOf, index + 1, total);
    title.textContent = step.title;
    lead.textContent = step.lead;
    illusWrap.innerHTML = step.illustration;

    bullets.replaceChildren();
    for (const line of step.bullets) {
      const li = document.createElement("li");
      li.textContent = line;
      bullets.appendChild(li);
    }

    tip.textContent = step.tip;

    actionRow.replaceChildren();
    if (step.actionCommand && step.actionLabel) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-primary";
      btn.textContent = step.actionLabel;
      btn.addEventListener("click", () => vscode.postMessage({ type: "run", command: step.actionCommand }));
      actionRow.appendChild(btn);
    }

    stepsNav.replaceChildren();
    data.steps.forEach((s, i) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "step-pill" + (i === index ? " active" : i < index ? " done" : "");
      pill.textContent = s.badge;
      pill.addEventListener("click", () => { index = i; render(); });
      stepsNav.appendChild(pill);
    });

    prevBtn.disabled = index === 0;
    nextBtn.textContent = index === total - 1 ? data.finish : data.next;
  }

  prevBtn.addEventListener("click", () => { if (index > 0) { index--; render(); } });
  nextBtn.addEventListener("click", () => {
    if (index < data.steps.length - 1) { index++; render(); }
    else vscode.postMessage({ type: "close" });
  });
  closeBtn.addEventListener("click", () => vscode.postMessage({ type: "close" }));
  window.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight" && index < data.steps.length - 1) { index++; render(); }
    else if (e.key === "ArrowLeft" && index > 0) { index--; render(); }
  });

  render();
})();
</script>
</body>
</html>`;
}
