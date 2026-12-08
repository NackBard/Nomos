# Картинки для README

Тёмная тема, английский интерфейс. README пакетов ссылаются на картинки абсолютными адресами `raw.githubusercontent.com/NackBard/Nomos/main/docs/images/…`: vsce переписывает относительные ссылки от корня репозитория, а README лежат в подпапках. Поэтому картинки видны на Marketplace только из публичного репозитория и после слияния в `main`. Замена файла под тем же именем меняет страницы Marketplace без выпуска пакетов.

Граф и диаграмма классов сняты на компактном подпроекте `extension/src/score` (8 модулей), а панели Score — на всём `extension/`. Facts:
- `node analyzers/typescript/src/main.ts analyze --root extension/src/score --sarif score-sub.sarif > score-sub.facts.json`
- `node analyzers/typescript/src/main.ts analyze --root extension --sarif ext.sarif > ext.facts.json`

| Файл | Как снят |
|---|---|
| `graph-modules.png` | `extension`: `node scripts/screenshot.mjs --facts score-sub.facts.json --out graph-modules.png --size 1400,760 --flat` |
| `dsm-matrix.png` | `extension`: `node scripts/screenshot.mjs --facts ext.facts.json --dsm --out dsm-matrix.png --size 1400,820` |
| `class-diagram.png` | `extension`: `node scripts/screenshot.mjs --facts score-sub.facts.json --module core/model --uml --hide type-ref --out class-diagram.png --size 1400,720` |
| `score-system.png` | `extension`: `node scripts/screenshot-score.mjs --facts ext.facts.json --sarif ext.sarif --tab overview --out score-system.png --size 1400,980` |
| `score-charts.png` | `extension`: `node scripts/screenshot-score.mjs --facts ext.facts.json --sarif ext.sarif --tab analytics --out score-charts.png --size 1400,895` |
| `score-module.png` | `extension`: `node scripts/screenshot-score.mjs --facts ext.facts.json --sarif ext.sarif --module src/core/views --out score-module.png --size 1400,960` |

Перед съёмкой — `npm run compile` в `extension`.
