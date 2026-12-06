---
name: nomos-release-check
description: >-
  Use this skill when running a full pre-release or cross-component verification
  of Nomos across all analyzers, conformance, VS Code extensions (core, score,
  agents), CI runner, and VSIX packaging.
---

# Полная проверка проекта и сборки пакетов

Используйте этот чек-лист перед выпуском или после крупных сквозных изменений.

## 1. Тесты расширений и CI

- `extension/`:
  ```powershell
  npm test
  npm run check-boundary
  npm run check-l10n
  ```
- `score/`: `npm test`
- `agents/`: `npm test`
- `ci/`: `npm test`

## 2. Тесты всех анализаторов

- `analyzers/csharp/`: `dotnet test Nomos.slnx`
- `analyzers/go/`: `go vet ./...; go test ./...`
- `analyzers/typescript/`: `npm run typecheck; npm test`
- `analyzers/python/`: `py -I -m unittest discover -s tests`
- `analyzers/java/`: `node run.mjs --test`
- `analyzers/kotlin/`: `node run.mjs --test` (если `lib/` пуста — сначала `node run.mjs --fetch`)
- `analyzers/ruby/`: `node run.mjs --test` (при необходимости добавить `C:\Ruby33-x64\bin` в `$env:PATH`)

## 3. Conformance

В `conformance/runner/`:
```powershell
npm run validate
npm test
npm run selftest
npm run all
```

## 4. Сборка и проверка VSIX-пакетов

- В `extension/`:
  ```powershell
  npm run package -- --target win32-x64
  node scripts/check-packs.mjs --target win32-x64 --require go,typescript
  ```
- В `score/`: `npm run package`
- В `agents/`: `npm run package`

Примечание: CI запускается на Ubuntu и Node 22.18 (D-035) — избегайте API Node, появившихся после 22.18.
