# Запуск без IDE (`nomos-ci`, D-074)

```powershell
npm install
npm test
npm run typecheck
npm run build
node src/cli.ts --root <папка> --analyzers-dir ../extension/dist --out .nomos [--locale ru]
# или с явным nomos.json:
node src/cli.ts --workspace ../nomos.json --out ../.nomos [--locale ru]
```

- Код возврата не зависит от находок, циклов и Score (D-021).
- Без `nomos.json` языки определяются по `packs.json`, анализаторы берутся из `--analyzers-dir` или скачиваются из GitHub Releases (`--download-packs`).
- Отчёты (`report.md`, `report.html`, `pr-comment.md`, `summary.json`) строятся только из facts и SARIF; в `src/` нет языко-специфичного кода (`npm run check-boundary` в `extension`).
- Строки — через `t("…")`, их проверяет `npm run check-l10n` в `extension`.
- GitHub Action — корневой `action.yml` (точка входа `src/github-pr.ts`).
