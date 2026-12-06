---
name: nomos-spec-sync
description: >-
  Use this skill when modifying Nomos specifications (spec/rules/*.yaml,
  spec/practices.yaml, spec/metrics.md, spec/paradigms.md, spec/score.md,
  spec/l10n.md) or contracts (contracts/*.schema.json), or adding/changing rules,
  message templates, or localization strings.
---

# Синхронизация спецификации, каталогов и conformance

В Nomos спецификация (`spec/`) и контракты (`contracts/`) — единый закон для всех анализаторов. Сначала правится spec, потом код.

## Порядок действий

1. **Проверить правила контрактов и spec:**
   - Новое правило в `spec/rules/*.yaml` обязано входить хотя бы в одну практику в `spec/practices.yaml`.
   - Каждый шаблон текста находки в `messages` обязан иметь русский перевод `ru` (D-052, `spec/l10n.md`).
   - Изменение `contracts/*.schema.json` требует повышения `x-contractVersion` / `schemaVersion` (минорная для необязательного поля, мажорная для остального) и записи нового решения в `docs/decisions/D-0xx.md` + строки в `docs/DECISIONS.md`.
   - При изменении `spec/paradigms.md` не менять формат строк таблицы активации (её парсит harness).

2. **Перегенерировать JSON-каталоги и документацию правил:**
   Выполнить в `conformance/runner`:
   ```powershell
   npm run spec-json
   npm run rules-doc
   ```

3. **Проверить локализацию и языковую границу:**
   Выполнить в `extension`:
   ```powershell
   npm run check-l10n
   npm run check-boundary
   ```

4. **Проверить conformance:**
   Выполнить в `conformance/runner`:
   ```powershell
   npm run validate
   npm run all
   ```
   При правке одного языка можно сначала прогнать точечно: `npm run csharp`, `npm run go`, `npm run typescript`, `npm run python`, `npm run java`, `npm run kotlin`, `npm run ruby`.

5. **Проверить двуязычные публичные документы (D-068):**
   Если менялись `README`, `docs/ARCHITECTURE`, `docs/EXTENDING` или `conformance/README`, убедиться, что обновлены и английская, и русская (`.ru.md`) версии.
