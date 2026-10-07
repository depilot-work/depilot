# task_160 — Node 20 → 24 (задача заводилась как «→ 22», версия выбрана `stack-advisor`) в рантайме прода, `lp-insight` и CI: 20.x не получил июньский и июльский security-релизы

**Статус:** done · **Severity:** S3 · **Источник:** дежурный, monthly 2026-10-01 (срез «инфраструктура и деплой») —
`qa-workspace/quality/findings/2026-10-01-prod-runtime-on-eol-node-missed-two-security-releases.md`

## Симптом

`unisafe_prod` и `lp_insight_prod` работают на `node:20-alpine` (на проде — 20.20.2 от 2026-03-24). Node 20
закончил поддержку 2026-04-30. После этого Node.js выпустил два security-релиза: 2026-06-18 (12 CVE) и 2026-07-29
(11 CVE). Ветка 20.x не получила ни одного. Аудит 2026-08 отложил переход (`docs/audit-2026-08.md` §3.4,
«deferred»), когда за Node 20 ещё не числилось непатченных уязвимостей. Теперь они есть.

## Доказательство

```bash
$ curl -sS https://nodejs.org/dist/index.json | jq -r '[.[]|select(.version|startswith("v20."))]|.[0]|[.version,.date]|@tsv'
v20.20.2    2026-03-24                                  # последний 20.x
$ curl -sS https://nodejs.org/dist/index.json | jq -r '[.[]|select(.security==true and (.version|startswith("v22.")))]|.[0:2][]|[.version,.date]|@tsv'
v22.23.2    2026-07-28
v22.23.0    2026-06-17
```

Где стоит 20:

```
Dockerfile:4                FROM node:20-alpine AS base
insight/Dockerfile:7,31     FROM node:20-alpine (builder, runner)
.gitlab-ci.yml              node:20-alpine — джобы test, mcp-publish, pages
.nvmrc                      20
package.json                "engines": { "node": ">=20.9.0" }
insight/package.json:7      "engines": { "node": ">=20.9" }
insight/build.mjs:28        target: "node20"
mcp/build.mjs:58            target: "node20"
```

Что из закрытых CVE касается нас (по постам nodejs.org/en/blog/vulnerability за июнь и июль 2026). Серверная
часть ходит по HTTPS к RPC-провайдерам и The Graph, а принимает HTTP/1.1 от traefik:

* CVE-2026-48618 (HIGH) — обход аутентификации TLS по wildcard (Unicode dot);
* CVE-2026-48934, CVE-2026-58040 (MEDIUM) — пропуск проверки hostname при переиспользовании TLS-сессии;
* CVE-2026-48930 (MEDIUM) — embedded-nul hostname;
* CVE-2026-48933 (HIGH) — WebCrypto AES overflow → abort процесса;
* CVE-2026-58044 (LOW) — HTTP parser, request smuggling;
* CVE-2026-48931 (LOW) — HTTP Agent, response queue poisoning.

HTTP/2, permission model и `node:sqlite` нас не касаются.

## Корень

Переход на 22 отложен без условия пересмотра. Когда вышел первый security-релиз после EOL, это ничем не
отслеживалось.

## Что сделать

0. **Выбор версии — через `stack-advisor`** (правило воркспейса): 22 (Maintenance LTS до 2027-04-30, меньший
   прыжок) или 24 (Active LTS, запас дольше). Дальше в тексте — 22.
1. `Dockerfile`: `FROM node:22-alpine AS base`.
2. `insight/Dockerfile`: оба `FROM` → `node:22-alpine`.
3. `.gitlab-ci.yml`: образ `node:22-alpine` в `test`, `mcp-publish`, `pages`. Образ playwright в `visual` не
   трогать: он привязан к версии `@playwright/test`, а не к Node.
4. `.nvmrc` → `22`. Корневой `engines.node` → `>=22`; `insight/package.json` `engines` → `>=22`,
   `insight/build.mjs` `target: "node22"` (это сервис, рантайм которого мы контролируем).
5. **`mcp/` — осторожно.** Это публикуемый пакет `@envelop/mcp-lp`, его запускают пользователи на своём Node.
   `mcp/package.json` `engines` и `mcp/build.mjs` `target: "node20"` **не поднимать** в этой задаче: это разрыв
   совместимости для потребителей, а не наш рантайм. В CI `mcp` собирается образом из п.3, и этого достаточно.
6. Локально: `nvm use 22 && npm ci && (cd mcp && npm ci) && (cd insight && npm ci)` и полный CI-набор. Особое
   внимание: v8-покрытие (`node:inspector/promises`), `better-sqlite3`/нативные модули (если есть в дереве),
   `pg` в `insight`.
7. В `docs/audit-2026-08.md` §3.4 отметить «done in task_160».

## Как проверить

1. `npm run lint && npm run typecheck && npm run coverage && npm run build`, плюс `mcp` и `insight` —
   так же, как в джобе `test`; пайплайн `master` зелёный (test → deploy → visual).
2. После деплоя (через `envelop-devops`): `docker exec unisafe_prod node -v` и `docker exec lp_insight_prod node -v`
   → `v22.x`, не ниже последнего security-релиза 22.x на `nodejs.org/dist/index.json`.
3. `/api/health` → `ok`, 21 из 21, `version` нового коммита; `https://unisafe.envelop.is/healthz` → `ok:true`.
4. `git grep -nE 'node:20|"node20"' -- Dockerfile insight/ .gitlab-ci.yml` → пусто. `mcp/build.mjs` остаётся на
   `node20` намеренно (п.5).

## Решение (2026-10-07)

**Версия — Node 24, не 22** (п.0, `stack-advisor`): у 22 конец поддержки 2027-04-30 — меньше семи месяцев,
задачу пришлось бы повторять весной; у 24 — 2028-04-30. Security-релизы июня и июля вышли для обеих веток,
нативных модулей с привязкой к ABI в дереве нет (`better-sqlite3` нет; `keccak`, `bufferutil`, `sharp` — N-API).

**Тег закреплён полностью — `node:24.21.0-alpine`** (последний 24.x, 2026-09-07, включает security-релизы
24.17.0 и 24.18.1). Раннер — shell, образы кэшируются на боксе, а `docker compose up --build` идёт без `--pull`:
плавающий `node:24-alpine` остался бы на первом скачанном патче навсегда. Явный тег виден в ревью и
поднимается коммитом — следить по `nodejs.org/dist/index.json`.

* `Dockerfile`, `insight/Dockerfile` (оба `FROM`), `.gitlab-ci.yml` (`test`, `mcp-publish`, `pages`) —
  `node:24.21.0-alpine`; `.nvmrc` → `24`; `engines.node` корня и `insight` → `>=24` (и в lockfile-ах);
  `insight/build.mjs` → `target: "node24"`; README/DEPLOY.
* `mcp/` — без изменений (п.5): `engines >=20.9`, `target: "node20"`. Отдельной джобы на Node 20 нет:
  синтаксис держит esbuild-target, а 20 сам EOL.
* `docs/audit-2026-08.md` §3.4 — done.
* Два теста полного перебора PoolKey (`exploreGateway.test`, `pools.test`, ~14k keccak): без покрытия 0.6 с
  на 20 и на 24 одинаково, под v8-покрытием 1.7 с на 20 и **5.1 с на 24** — V8 13.6 тяжелее инструментирует
  горячий цикл, дефолтный таймаут vitest 5 с. Им дан `timeout: 20_000` с комментарием; на рантайм не влияет.
* Локально на `v24.21.0`: `npm ci` ×3, `audit-gate`, `lint`, `typecheck`, `coverage` (1814/1814, 96.05 %),
  `build`, `mcp` typecheck/selftest/check:skill/build, `insight` typecheck/build — зелёные. Оба Docker-образа
  собраны, `node -v` → `v24.21.0`, `pg` в `insight` загружается, образ приложения отдаёт `/`, `/app`.
* Проверка на проде (п.2–3) — после деплоя, в отчёте мержа.
* Дефолт nvm на хосте оставлен 20 (на нём другие проекты); 24 поставлен рядом.

