# task_278 — deps: поднять `cross-spawn` до 7.1.0 в `insight/` и `mcp/`, иначе следующий пайплайн красный на audit-gate

Заведено дежурным: `quality/findings/2026-12-01-cross-spawn-critical-blocks-the-ci-gate.md` (qa-workspace), S3.
Правка только в lockfile'ах. По правилам автолечения изменения зависимостей идут через MR.

## Симптом

2026-12-01 02:58Z GitHub опубликовал **GHSA-ghv9-86vm-4v8m** (CVE-2026-137199): «cross-spawn: Command injection on
Windows when spawning batch files». Severity **critical**, затронуты `>= 7.0.0, < 7.1.0` и `< 6.0.7`, исправлено в
**7.1.0** (на npm с 2026-11-28 18:48Z).

`scripts/audit-gate.mjs` стоит в джобе `test` до линта. С сегодняшнего утра он падает в двух каталогах из трёх.
Последний пайплайн master — #509 `af68da5`, 11-30 09:28Z, ещё до публикации, поэтому сейчас этого не видно.
Но **следующий мерж в master, MR или выкат лекаря упадёт на первом шаге**, и деплой встанет, пока не сделана
эта задача. Так же было 10-01 с `next` (task_153).

## Доказательство

Снято 2026-12-01, `stablelp-ui` `origin/master` = `af68da5`:

```
$ node scripts/audit-gate.mjs
audit-gate: ПРИНЯТО  high     … (18 принятых записей стека wagmi 2 — без изменений)
audit-gate: БЛОКИРУЕТ critical cross-spawn (insight) GHSA-ghv9-86vm-4v8m
audit-gate: БЛОКИРУЕТ critical cross-spawn (mcp) GHSA-ghv9-86vm-4v8m
exit 1

$ (cd insight && npm audit --omit=dev --json)   # фрагмент
"cross-spawn": { "severity": "critical", "range": "7.0.0 - 7.0.6", "nodes": ["node_modules/cross-spawn"], "fixAvailable": true }

$ grep -n '"node_modules/cross-spawn"' -A1 insight/package-lock.json mcp/package-lock.json
insight/package-lock.json:852:    "node_modules/cross-spawn": {   "version": "7.0.6"
mcp/package-lock.json:841:        "node_modules/cross-spawn": {   "version": "7.0.6"   (dev: true)

$ curl -s https://api.github.com/advisories/GHSA-ghv9-86vm-4v8m   # published_at / patched
2026-12-01T02:58:48Z · ">= 7.0.0, < 7.1.0" → 7.1.0
```

Кто тянет: `@modelcontextprotocol/sdk@1.32.1` → `"cross-spawn": "^7.0.5"` в обоих lockfile'ах. Диапазон `^7.0.5`
допускает 7.1.0, мажор не нужен.

## Влияние

* **Риска в проде нет.** Уязвимость только для Windows и только для запуска batch-файлов через `cmd.exe`. Прод и
  CI работают на Linux. Опубликованный бандл `mcp/dist/server.mjs` `cross-spawn` не содержит (`grep -c` = 0); сам
  `mcp/` порождает процессы через `node:child_process` `execFileSync` (`secrets.ts:34`, `run.ts:300`), без
  `cross-spawn`.
* **Риск — деплой.** Пока гейт красный, в прод не уходит ничего, включая срочные фиксы и выкаты лекаря.

## Что сделать

1. `cd insight && npm update cross-spawn` и `cd mcp && npm update cross-spawn`. В обоих `package-lock.json`
   `node_modules/cross-spawn` должен стать `7.1.0`. `package.json` не трогать.
2. По желанию то же в корне: там `cross-spawn` 7.0.6 только dev, гейт его не видит (`--omit=dev`), но lockfile'ы
   лучше держать одинаковыми.
3. **Не** вносить GHSA-ghv9-86vm-4v8m в `ACCEPTED`: исправление есть и ставится без мажора.
4. Прогнать проверки CI: `node scripts/audit-gate.mjs && npm run lint && npm run typecheck && npm run coverage &&
   npm run build`, затем `(cd mcp && npm run typecheck && npm run selftest && npm run check:skill && npm run build)` и
   `(cd insight && npm run typecheck && npm run build)`.

## Как проверить

* `node scripts/audit-gate.mjs` → `непринятых high/critical нет в ., insight, mcp`, exit 0.
* `grep -A1 '"node_modules/cross-spawn"' insight/package-lock.json mcp/package-lock.json` → `7.1.0` в обоих.
* Пайплайн master после мержа зелёный в джобе `test`; `/api/health.version` = новый коммит.

## Сделано (2026-12-01)

* `npm update cross-spawn` в `insight/`, `mcp/` и корне. Во всех трёх lockfile'ах `node_modules/cross-spawn`
  7.0.6 → **7.1.2** (последний в `^7`, исправление с 7.1.0). Integrity совпадает с `npm view cross-spawn@7.1.2
  dist.integrity`. Других изменений в lockfile'ах нет, `package.json` не тронут, `ACCEPTED` не тронут.
* `node scripts/audit-gate.mjs` → `непринятых high/critical нет в ., insight, mcp (принято: 18)`, exit 0.
* lint, typecheck, coverage (2700 passed), build; mcp typecheck/selftest/check:skill/build; insight typecheck/build — зелёные.
