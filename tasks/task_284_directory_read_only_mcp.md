heal: no

# task_284 — read-only вариант hosted MCP для каталогов Anthropic и OpenAI + что они требуют

Источник: контур продвижения (`qa-workspace/growth/submissions/anthropic.md`, `openai.md`, сверено 2026-12-08).
Владелец хочет плагин/коннектор unisafe в каталогах Claude (claude.ai directory → Claude Code) и OpenAI
(единый каталог плагинов ChatGPT + Codex).

## Симптом

Подать hosted MCP `https://unisafe.envelop.is/mcp` в оба каталога в текущем виде нельзя:

* **Оба каталога запрещают переводы денег/крипты** (Anthropic: «money transfers, crypto transfers» не
  поддерживаются; OpenAI §5.2b.6 и §5.1 — исполнение переводов и продажа цифровых услуг/кредитов). У нас
  `create_manager` (x402 USDC), `executor_topup` (x402 USDC) и платный `watch_subscribe`.
* OpenAI требует у **каждого** инструмента явные булевы `readOnlyHint`, `destructiveHint`, `openWorldHint`.
  Сейчас (`tools/list` 2026-12-08) у read-инструментов `destructiveHint` не задан, `openWorldHint` нет ни у кого.
* OpenAI требует URL условий использования: `/terms` → 404 (`/privacy` → 200).
* OpenAI подтверждает домен файлом `/.well-known/openai-apps-challenge` (токен выдаёт портал) → 404.
* Anthropic берёт плагин только из **GitHub**-репозитория; наш — в GitLab (`mcp/plugin`).

## Что делать

1. **Read-only эндпоинт** `/mcp/directory` в `insight/server.ts` (рядом с `/mcp`): тот же сервер, но в
   `tools/list` и `tools/call` только инструменты с `readOnlyHint: true` плюс `prepare_*` (они ничего не
   отправляют — возвращают неподписанную транзакцию / typed data для владельца). Исключить: `create_manager`,
   `quote_create_manager`, `executor_subscribe`, `executor_topup`, `executor_cancel`, `watch_subscribe`,
   `watch_cancel`, `watch_bind`. Список — одним массивом-разрешением, тест: ни один исключённый инструмент
   не виден и не вызывается (`-32601`/ошибка инструмента). `/mcp` не меняется.
2. **Аннотации**: у всех инструментов явные `readOnlyHint`, `destructiveHint`, `openWorldHint` (булевы). Read —
   `false`/`false`; `openWorldHint: true` там, где инструмент ходит во внешние системы (цепь, шлюз Uniswap),
   иначе `false`. Тест на полноту по `tools/list`.
3. **`/terms`** — страница условий использования (как `/privacy`, EN): что сервис делает, что нет (не
   инвестсовет, не хранит ключи, риски DeFi, experimental-части), контакт. Ссылки в футере и в
   `/.well-known/mcp.json`.
4. **`/.well-known/openai-apps-challenge`** — отдаёт `text/plain` из env `OPENAI_APPS_CHALLENGE` (CI-переменная;
   пусто → 404). Токен вставляет владелец из портала OpenAI.
5. **Публичный GitHub-репозиторий плагина** (`dao-envelop/unisafe-plugin` или как решит владелец): содержимое
   `mcp/plugin/`, синхронизация CI-джобой при изменении `mcp/plugin/**` (по образцу `mcp-registry`). В
   `.mcp.json` копии для каталога — URL `https://unisafe.envelop.is/mcp/directory`. Создать репо и выдать
   deploy-ключ — владелец (правило: в GitHub без просьбы не пушим; здесь просьба есть — подача в каталог).
6. `insight/server.json` и описание в Registry не трогать: в Registry остаётся полный `/mcp`.

## Как проверить

* `tools/list` на `/mcp/directory` — без исключённых инструментов; у всех трёх аннотаций булевы значения.
* `/terms` 200, `/.well-known/openai-apps-challenge` 200 с токеном при заданной переменной.
* `claude plugin validate` на копии плагина для каталога — без ошибок.
* `npm run lint && npm run typecheck && npm run coverage && npm run build`, тесты insight.

## Сделано (2026-12-08, шаги 1–4)

* `/mcp/directory` — `insight/agent/directory.ts` (`DIRECTORY_EXCLUDED`, `forDirectory`): фильтр ставится до
  регистрации, исключённые инструменты не видны и не вызываются. Свой текст `instructions` без отсылок к ним.
  В варианте 21 инструмент из 29: `get_position_history`, `list_managers`, `list_operators`, `rank_pools`,
  `suggest_move`, `get_prices`, `list_strategies`, `get_strategy`, `watch_terms`, `watch_strategy`,
  `watch_status`, `watch_prepare`, `prepare_set_operator`, `prepare_deposit`, `prepare_withdraw`,
  `prepare_create_manager`, `get_operation`, `relayer_status`, `executor_terms`, `executor_prepare`,
  `executor_status`. traefik (`PathPrefix(/mcp)`) и CF rate-limit путь уже покрывают.
* Аннотации: у всех 29 явные `readOnlyHint`/`destructiveHint`/`openWorldHint`; тест `directory.test.ts`
  держит фильтр и полноту подсказок (агентские модули — по `tools/list`, `server.ts` — по исходнику).
* `/terms` (EN), ссылка в футере и в sitemap. `mcp.json` — копия `server.json` без ссылок, не тронут.
* `/.well-known/openai-apps-challenge` → rewrite на `/api/openai-apps-challenge`, текст из
  `OPENAI_APPS_CHALLENGE` (пусто → 404); строка в `.env` деплоя, `.gitlab-ci.yml` (шапка) и `DEPLOY.md`.
* Проверки: lint, typecheck, coverage (2 715 тестов), build, mcp typecheck/selftest/check:skill/build,
  insight typecheck/build/тесты (360) — зелёные. Visual в образе CI — 70/70, эталоны не менялись.

Осталось владельцу: CI-переменная `OPENAI_APPS_CHALLENGE` (токен из портала OpenAI), шаг 5 — публичный
GitHub-репозиторий плагина.

## Шаг 5 — сделано (2026-12-08)

Репо `github.com/dao-envelop/unisafe-plugin` создал владелец, deploy key с записью (`~/.ssh/unisafe_plugin_deploy` на
workspace-хосте). `scripts/plugin-github-sync.sh` публикует **каталожную** копию `mcp/plugin`: hosted-сервер на
`/mcp/directory`, `@envelop/mcp-lp` закреплён версией из `mcp/package.json`. `claude plugin validate` на копии —
«These checks found nothing to report». Первый пуш — `fc81d08` (вручную, тем же скриптом). Дальше — CI-джоба
`plugin-github` на master при изменении `mcp/plugin/**`, `mcp/package.json` или скрипта; ключ — CI-переменная
`PLUGIN_GITHUB_DEPLOY_KEY` (ставит `envelop-devops`).
