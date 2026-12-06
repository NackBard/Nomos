---
name: nomos-visual-check
description: >-
  Use this skill when modifying webview UI, dependency graph, UML class
  diagrams, compact graph layout (extension/src/core/views.ts, uml.ts,
  media/graph.js), or Nomos Score dashboards (score/src/ui/page.ts,
  media/score.js) and you need to visually verify the rendered output via
  screenshots.
---

# Визуальная проверка графа, UML и панелей Score

Webview в Nomos не тестируются кликами в e2e; раскладка, подписи, темы и локализация проверяются скриншотами на реальных `facts.json` и `sarif`.

## 1. Сборка перед съёмкой

- Для графа и UML — выполнить `npm run compile` в `extension/`.
- Для панелей Score — выполнить `npm run compile` и в `extension/`, и в `score/`.

Если свежих `facts.json` / `sarif` в `.nomos/` нет, их можно получить через `ci/`:
```powershell
node ci/src/cli.ts --workspace nomos.json --out .nomos
```

## 2. Скриншот графа и UML (`extension/`)

```powershell
node scripts/screenshot.mjs --facts ../.nomos/go.facts.json --out <path.png> [--module <id>] [--hover <имя>] [--hide <виды>] [--theme light] [--locale ru] [--uml] [--flat] [--open <папки>] [--limit N] [--expand]
```

## 3. Скриншот панели Score (`score/`)

```powershell
node scripts/screenshot.mjs --facts ../.nomos/go.facts.json --sarif ../.nomos/go.sarif --out <path.png> [--module <id> | --unit <id>] [--theme light] [--locale ru] [--size W,H]
```

## 4. Что проверять на скриншотах

Сохранять временные скриншоты в scratch-директорию (не коммитить в корень) и просматривать через `read_file`:
- Тёмная и светлая темы (`--theme light`).
- Русская и английская локали (`--locale ru`).
- Отсутствие наложений подписей (в том числе у развёрнутых пучков, D-064) и корректная вёрстка при узком окне (`--size`).
