# task_168 — Аудит-гейт CI не видит `insight/` и вшитые зависимости `mcp/`: critical и high в `lp-insight` прошли зелёным пайплайном

**Статус:** done · **Severity:** S3 (сегодня недостижимо, но гейт слеп к хостед-сервису) ·
**Ветка:** `task/168-insight-audit-gate` ·
**Находка:** `qa-workspace/quality/findings/2026-10-12-insight-runtime-cves-the-ci-gate-does-not-see.md` (weekly 2026-10-12)

## Симптом

Пайплайн #380 на `master` зелёный, `node scripts/audit-gate.mjs` пишет «непринятых high/critical нет». При этом
`lp-insight` (`insight/`, контейнер `lp_insight_prod`) несёт в рантайме **1 critical и 1 high**: гейт гоняет
`npm audit` только в корне репозитория.

## Доказательство

`origin/master` `9ba6e32`:

```
$ cd insight && npm audit --omit=dev
@modelcontextprotocol/sdk  1.12.0 - 1.30.1
Severity: high
MCP TypeScript SDK: OAuth client could send credentials to an authorization server chosen by the MCP server - https://github.com/advisories/GHSA-6qxp-vccf-f47h
proxy-addr  1.1.0 - 2.0.7
Severity: critical
proxy-addr vulnerable to IP spoofing via IPv4-mapped IPv6 trust subnet - https://github.com/advisories/GHSA-jqcg-44mw-7w3h
2 vulnerabilities (1 high, 1 critical)
# fixAvailable: @modelcontextprotocol/sdk 1.32.1, isSemVerMajor: false

$ node scripts/audit-gate.mjs
audit-gate: непринятых high/critical в рантайме нет (принято: 2)

$ cd mcp && npm audit --omit=dev
found 0 vulnerabilities          # SDK 1.29.0 здесь devDependency, но esbuild вшивает его в dist/server.mjs
```

Цепочка: `insight/package.json:15` пинит `@modelcontextprotocol/sdk` `1.29.0` → `express` 5.2.1 → `proxy-addr` 2.0.7.
`mcp/package.json:45` — тот же пин в `devDependencies`. На 10-05 в `insight/` был 0; обе advisory вышли за неделю.

## Корень

`scripts/audit-gate.mjs:37` — `execFileSync("npm", ["audit", "--omit=dev", "--json"])` без `cwd`, то есть в корне.
Джоба `test` (`.gitlab-ci.yml:180`) ставит `mcp/` и `insight/` своим `npm ci`, но гейт по ним не проходит.

Почему сегодня не эксплуатируется (это не повод не чинить — повод не паниковать):

* `proxy-addr` опасен только при `trust proxy` с подсетью. `insight/server.ts` использует `node:http`
  `createServer` + `StreamableHTTPServerTransport`; `express(`, `trust proxy`, `req.ip` в `insight/` нет.
* GHSA-6qxp — OAuth-*клиент* SDK; `lp-insight` и `mcp-lp` — серверы.

## Что делать

1. `insight/package.json` и `mcp/package.json`: `@modelcontextprotocol/sdk` `1.29.0` → `1.32.1` (пин, как было);
   `npm install` в обоих каталогах, проверить, что в `insight/package-lock.json` `proxy-addr` ≥ 2.0.8.
2. `scripts/audit-gate.mjs`: цикл по каталогам —
   * `.` и `insight/` — `npm audit --omit=dev --json` (рантайм);
   * `mcp/` — `npm audit --json` **с dev**: бандл `esbuild` включает devDependencies.
   Тот же `ACCEPTED` (ключ — имя пакета; при необходимости добавить каталог), в каждой строке вывода — каталог.
   Итоговая строка «непринятых нет» — только если чисто во всех трёх.
3. Комментарий в шапке `audit-gate.mjs` и в `.gitlab-ci.yml:135–140` — дописать, что гейт смотрит три каталога и почему
   `mcp/` с dev.
4. Не трогать: `ACCEPTED` для `axios`/`ws` (миграция wagmi — `hygiene` п.7), мажоры, `npm audit fix --force`.

## Как проверить

1. `cd insight && npm audit --omit=dev` → 0 high/critical; `cd mcp && npm audit` → 0 high/critical.
2. `node scripts/audit-gate.mjs` → строки по `.`, `insight`, `mcp`; итог «непринятых нет (принято: 2)».
3. Негативная проверка: `git stash` не нужен — `git show 9ba6e32:insight/package-lock.json > /tmp/lock.json`,
   подложить во временную копию `insight/`, прогнать гейт → `БЛОКИРУЕТ critical proxy-addr (insight)`.
4. `cd mcp && npm run typecheck && npm run selftest && npm run build`; `cd insight && npm run typecheck && npm run build`;
   полный набор CI зелёный.
5. После выката: `lp-insight` `/healthz` `ok:true`; `envelop-mcp-lp` — тегом `mcp-v…` только если владелец решит
   выпускать патч-релиз (вшитый SDK в опубликованном пакете не эксплуатируется, см. «Корень»).

## Сделано (2026-10-14)

* `@modelcontextprotocol/sdk` поднят с 1.29.0 до 1.32.1 в `insight/` и `mcp/`.
* `npm update` в пределах semver: `proxy-addr` 2.0.7 → 2.0.8 в обоих каталогах; в `mcp/` ещё `fast-uri`,
  `ip-address`, `qs`, `hono`.
* `cd insight && npm audit --omit=dev` — 0; `cd mcp && npm audit` — 0 уязвимостей любого уровня.
* `scripts/audit-gate.mjs` проходит по `DIRS`: `.` и `insight` — с `--omit=dev`, `mcp` — с dev. В каждой строке
  вывода указан каталог. В CI гейт уже стоял после `npm ci` во всех трёх каталогах, порядок не менялся, дописан
  только комментарий.
* Негативная проверка: подставил `insight/package-lock.json` из `9ba6e32` — гейт выдал
  `БЛОКИРУЕТ critical proxy-addr (insight)` и `high @modelcontextprotocol/sdk (insight)`.
* Полный набор CI зелёный, 1846/1846; `mcp` typecheck, selftest, check:skill, build и `insight` typecheck, build.
* Релиз `mcp-v…` не выпускался: это решение владельца, см. «Как проверить» п.5.
