import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { english, readBundle, translator } from "../core/l10n";
import { tutorialPage, tutorialStrings } from "../ui/tutorialPage";

test("tutorialPage renders 5 localized steps with CSP nonce and interactive actions", () => {
  const enStrings = tutorialStrings(english);
  assert.equal(enStrings.steps.length, 5);
  assert.deepEqual(
    enStrings.steps.map((s) => s.actionCommand),
    ["nomos.analyze", "nomos.showGraph", "nomos.revealInGraph", "nomos.showScore", "nomos.settings"],
  );

  const html = tutorialPage("test-nonce-123", enStrings, "en");
  assert.match(html, /style-src 'nonce-test-nonce-123'/);
  assert.match(html, /script-src 'nonce-test-nonce-123'/);
  assert.match(html, /Nomos: Quick Tour/);
  assert.match(html, /nomos\.showGraph/);

  const ruBundle = readBundle(path.resolve(__dirname, "../../l10n/bundle.l10n.ru.json"));
  const ruT = translator(ruBundle, "ru");
  const ruStrings = tutorialStrings(ruT);
  assert.equal(ruStrings.pageTitle, "Nomos: Обучение");
  assert.equal(ruStrings.steps.length, 5);
  const ruHtml = tutorialPage("ru-nonce", ruStrings, "ru");
  assert.match(ruHtml, /<html lang="ru">/);
  assert.match(ruHtml, /Архитектура типов и навигация/);
});
