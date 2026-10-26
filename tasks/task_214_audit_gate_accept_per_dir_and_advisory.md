# task_214 — audit-gate: принимать риск по каталогу и id advisory, а не по имени пакета

**Статус:** сделано (26.10).

Находка: `qa-workspace` `quality/findings/2026-10-26-audit-gate-accepts-by-package-name-in-every-lockfile.md`
(S3, weekly 2026-10-26).

## Симптом и доказательство

`scripts/audit-gate.mjs` (`a495025`): `ACCEPTED` (`:23–49`) — словарь по имени пакета; проверка `ACCEPTED[name]` (`:86`)
идёт одинаково для всех `DIRS` (`.`, `insight`, `mcp`, `:61–63`). После task_208 принято 12 имён ради wagmi 2 в корне,
в т.ч. `zod` и `axios`. Новый high/critical в `zod` 4 у `mcp/` или `insight/` гейт отметит «ПРИНЯТО» и пропустит.
Сейчас (CI #425) все 12 — в `.`, маскировки нет; это закрытие дыры заранее.

## Что сделать

1. `ACCEPTED` → записи `{ dir, name, advisories: ["GHSA-…", …], reason, clearedBy }`. Id advisory брать из `npm audit
   --json` (`vulnerabilities[name].via[]` → объекты с `url`/`source`; для транзитивных — пройти `via` до объектов).
2. Пакет принят, только если совпали `dir`, `name` и **все** его текущие advisory входят в `advisories`. Новый advisory
   того же пакета → блокирует с подсказкой «добавить GHSA-… в ACCEPTED, если риск принят».
3. Вывод «ПРИНЯТО» печатает id advisory — чтобы было видно, что именно принято.
4. Перенести текущие 12 записей как `dir: "."` с их сегодняшними GHSA.

## Как проверить

Тест (`scripts/audit-gate.test.mjs` или vitest) на фикстурах JSON:
1. `zod` high в `mcp` при принятом `{dir:".", name:"zod"}` → блокирует, exit 1;
2. тот же advisory в `.` → «ПРИНЯТО … GHSA-…», exit 0;
3. в `.` у `zod` появился второй advisory → блокирует;
4. CI: на `master` гейт по-прежнему зелёный с теми же 12 принятыми.

## Что сделано (26.10)

Сверено с `origin/master` `4c745f8` — подтверждено: `ACCEPTED[name]` для всех трёх `DIRS`. Сегодня в `.` 12 принятых,
в `insight/` и `mcp/` high/critical нет — маскировки не было.

- `scripts/audit-gate.mjs`: `ACCEPTED` — массив `{ dir, name, advisories, reason, clearedBy }`; `advisoriesOf`
  собирает high/critical GHSA пакета по цепочке `via` (транзитивные — до объектов, с защитой от циклов); пакет принят,
  только если совпали каталог, имя и все его текущие advisory. «ПРИНЯТО» печатает id; «БЛОКИРУЕТ» — непринятые id и
  пометку «новый advisory у принятого пакета». Логика — экспортируемые `evaluate`/`advisoriesOf`, запуск — только как
  скрипт.
- 12 записей перенесены как `dir: "."`: `zod` и 9 пакетов стека wagmi 2 — `GHSA-mrhx-c7xc-m3w5`; `axios` — 6 high
  GHSA; `@coinbase/cdp-sdk` — оба набора. Устаревшая запись `ws` (в отчёте её больше нет) убрана.
- Тест `scripts/audit-gate.test.mjs` (новый vitest-проект `scripts` в `vitest.config.ts`, идёт в `coverage`):
  zod в `mcp` при принятом в `.` → блокирует; тот же advisory в `.` → принят с id; второй advisory → блокирует;
  транзитивный пакет и цикл; ниже high — игнор. `node scripts/audit-gate.mjs` на текущих lockfile'ах: «принято: 12»,
  exit 0.
