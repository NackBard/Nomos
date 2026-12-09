# Nomos

[English](README.md) · **Русский**

**Архитектурный рентген и структурный контекст для разработчиков и ИИ-агентов — 100% локально, статистика и наблюдения без вердиктов.**

Зависимости, метрики, сложность алгоритмов, парадигмы, конкурентность (`CON001–CON006`), паттерны, чистота кода и базовая безопасность — для **C#, Go, TypeScript, JavaScript, Python, Java, Kotlin и Ruby**.

Все выводы — эвристики. У каждой находки есть уровень уверенности и объяснение, почему она появилась. Nomos показывает статистику для анализа разработчиком (или ИИ-агентом через MCP и кнопку «Контекст для ИИ»): порогов приёмки, оценок и кодов возврата от числа находок нет.

![Направленный уровневый граф зависимостей, нарисованный Nomos](docs/images/graph-modules.png)

## Расширения VS Code

| Расширение | Что делает |
|---|---|
| [**Nomos**](https://marketplace.visualstudio.com/items?itemName=honestarchitector.nomos) | Единое ядро: интерактивный Инспектор с умным онбордингом и фильтрами Git/уверенности, Quick Fix (`nomos-disable-next-line`), умный кликабельный CodeLens, **Вид архитектуры** (6 паттернов и поиск нарушений `ARCH001`), разгруженный направленный граф зависимостей с подсветкой файла и опциональной **матрицей DSM**, UML-диаграммы классов, встроенные панели Score (**Обзор** и **Аналитика графа**), автоскрытие кнопок ИИ (`nomos.ai.uiButtons`), встроенные чат-участники (`@nomos-review`, `@nomos-perf`, `@nomos-arch`) и MCP-сервер; работает 100% локально без ИИ; русский и английский интерфейс |
| **Nomos: C#**, **Go**, **TypeScript and JavaScript**, **Python**, **Java**, **Kotlin**, **Ruby** | Языковые пакеты: по родному анализатору на язык с инкрементальным кэшем и эвристиками конкурентности (`CON001–CON006`). Инспектор сам находит языки проекта и предлагает недостающие пакеты в один клик |

<table>
<tr>
<td width="50%"><img src="docs/images/architecture-view.png" alt="Вид архитектуры (Onion / Clean) в Nomos"><br><sub>Вид архитектуры: слои Onion / Clean и отклонения направлений</sub></td>
<td width="50%"><img src="docs/images/dsm-matrix.png" alt="Матрица зависимостей DSM в Nomos"><br><sub>Матрица зависимостей (DSM) для больших проектов</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/score-system.png" alt="Панель системы Nomos Score"><br><sub>Обзор Nomos Score: баллы, ключевые проблемы и переход в код</sub></td>
<td width="50%"><img src="docs/images/class-diagram.png" alt="Диаграмма классов модуля"><br><sub>UML-диаграмма классов модуля</sub></td>
</tr>
</table>

## Состав

Поставка тремя частями (D-056, D-062):

- **Ядро** — расширение VS Code в `extension/`: Инспектор, граф зависимостей, диаграмма классов, панели Score (D-072), встроенные ИИ-помощники и MCP-сервер (D-073), находки, настройки, русский интерфейс. Языков не знает.
- **Каталог правил** — `rules.json` и `practices.json`, собираются из `spec/`. Едут в составе ядра.
- **Языковые анализаторы** — `analyzers/<язык>/`, каждый на родных инструментах языка. Поставляются отдельными пакетами: `nomos-csharp`, `nomos-go`, `nomos-typescript` (TypeScript и JavaScript), `nomos-python`, `nomos-java`, `nomos-kotlin`, `nomos-ruby`.

Общие `contracts/` (форматы данных), `spec/` (формулы, правила, парадигмы) и `conformance/` (эталонные случаи, которые проходит каждый анализатор) — один закон для всех языков.

Рядом — `ci/` (`nomos-ci` для конвейеров).

### Документация

| | |
|---|---|
| [Архитектура](docs/ARCHITECTURE.ru.md) | как устроены ядро, анализаторы и контракты |
| [Как добавить язык](docs/EXTENDING.ru.md) | новый анализатор от манифеста до пакета |
| [Каталог правил](docs/ANALYZERS.ru.md) | все правила и практики, генерируется из `spec/` |
| [Conformance](conformance/README.ru.md) | эталонные случаи, которые проходит каждый анализатор |
| [Перевод](docs/TRANSLATING.md) | как добавить язык интерфейса |
| [Журнал решений](docs/DECISIONS.md) | список решений, сами решения — в [docs/decisions](docs/decisions/) |
| [Порядок работ](docs/ROADMAP.md) | этапы, сделанное — в [roadmap-done](docs/roadmap-done.md) |

## Сборка и проверка

Расширение и пакеты собираются из `extension/`:

```powershell
cd extension
npm install
npm test                                # ядро без VS Code
npm run check-boundary                  # в ядре нет языко-специфичного кода
npm run package -- --target win32-x64   # dist/: ядро и языковые пакеты
```

Анализатор C# (нужен .NET SDK 10):

```powershell
cd analyzers/csharp
dotnet build Nomos.slnx
dotnet test Nomos.slnx
dotnet run --project src/Nomos.Analyzer.CSharp -- manifest
dotnet run --project src/Nomos.Analyzer.CSharp -- analyze --root tests/fixtures/golden/sample-project --sarif nomos.sarif > facts.json
```

Facts печатаются в stdout, находки пишутся в файл SARIF.

Conformance — все анализаторы на одних и тех же случаях:

```powershell
cd conformance/runner
npm install
npm run all
```

Подробнее о harness и его командах — [conformance/README.ru.md](conformance/README.ru.md).

## GitHub Action и CI (`nomos-ci`)

Комментарий с архитектурной дельтой в pull request (дельта Score, новые/исчезнувшие циклы модулей, новые узлы с высоким охватом правок и новые находки высокой уверенности — без блокирующих вердиктов):

```yaml
- uses: NackBard/Nomos@v0.3.0
  with:
    locale: ru # или en
```

Или запуск CLI локально без `nomos.json`:

```powershell
cd ci
npm install
npm run build
node dist/cli.js --root <папка-проекта> --download-packs --out .nomos --locale ru
```

## Протокол анализатора

```
nomos-<язык> manifest
nomos-<язык> analyze --root <путь> [--sarif <файл>] [--config <nomos.json>] [--rules <id,id>]
```

| Код выхода | Значение |
|---|---|
| 0 | успех |
| 1 | непредвиденная ошибка |
| 2 | ошибка использования |
| 3 | входные данные не годятся |
| 4 | частичный результат |

Число находок и балл на код выхода не влияют.

## Лицензия

[MIT](LICENSE). Издатель в Marketplace — `honestarchitector`.
