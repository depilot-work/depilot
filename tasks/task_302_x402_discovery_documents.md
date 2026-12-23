# task_302 — x402 discovery: /openapi.json, /.well-known/x402, 402 у topup до проверки мандата

Источник: письмо Sipiteno (каталог paidbybots) владельцу 2026-12-23 и предложение агента продвижения
`qa-workspace/growth/proposals/2026-12-08-x402-bazaar.md`, которое 15 дней не становилось задачей.

## Симптом

Агент с кошельком ищет платные x402-сервисы по файлам на домене, а не по `/agents` и не по инструментам MCP. У нас
этих файлов нет, поэтому для x402-каталогов (x402scan / agentcash, Circle Agent Marketplace, paidbybots) нас не
существует, хотя платные маршруты есть и работают.

## Доказательство (2026-12-23)

* `curl -o /dev/null -w '%{http_code}' https://unisafe.envelop.is/.well-known/x402` → 404; то же для `/.well-known/x402.json`,
  `/openapi.json`, `/.well-known/security.txt`.
* `POST /v2/agent/executor/8453/0x00…00/topup?amount=2` без оплаты → **404** «no active mandate», а не 402. Каталог
  регистрирует маршрут, только если пробный запрос без оплаты получил 402 (x402scan `docs/DISCOVERY.md`: «probes must reach
  the 402 before body or query validation»). Без `?amount=` → 400.
* x402scan регистрирует маршруты через `@agentcash/discovery` 1.7.5, а тот читает **только** `/openapi.json`
  (`/.well-known/x402` с июня 2026 — legacy, только предупреждение). Circle Agent Marketplace требует OpenAPI-спеку.
  Разбор — субагент stack-advisor, 2026-12-23.

## Причина (почему никто не заметил)

1. Агент продвижения нашёл дыру 08.12 (CDP Bazaar: «нас нет, нет `extensions.bazaar`») и написал предложение с пометкой
   «задачей в stablelp-ui оформляет интерактивная сессия». Ни одна сессия этого не сделала. В `growth/backlog.md` и
   `channels.md` агент 11 раз записал «x402-bazaar не выкачен» и пошёл дальше. Из 20 его предложений задачей стали 3.
   Лекарь берёт только задачи дежурного и задачи с `heal: ok`, а предложений агента продвижения не видит.
2. Проверки «что отдают агентские well-known пути» не было ни у дежурного (`quality/checklists/`), ни у агента
   продвижения: оба сверяли `mcp.json`, Registry и каталоги MCP, но не x402-обнаружение.

Устранение причины — в qa-workspace (тот же день): агент продвижения сам заводит задачу в stablelp-ui с `heal: ok` по
каждому предложению, которое меняет только код сайта и не затрагивает контракты, `/mcp/directory` и деньги владельца;
дежурный в daily проверяет агентские well-known пути (200 и JSON), включая 402 у topup.

## Что сделано

1. `scripts/x402-discovery.mjs` → при сборке (`gen-agent-dist.mjs`) генерируются `public/openapi.json` (OpenAPI 3.1,
   `x-payment-info` с `price.mode: dynamic` у create и topup, `security: []` у бесплатных),
   `public/.well-known/x402` и его копия `x402.json` (`{version: 1, resources, instructions}`). В `resources` только
   topup: create требует живую 120-секундную квоту, его одношаговый вариант — task_304. Проверка согласованности и
   запрет «audited/TVL/APY» — в самом скрипте и в `scripts/x402-discovery.test.mjs`.
2. `executor.topup`: 402 отдаётся **до** проверки мандата. Подписанный платёж без активного мандата получает 404 **до**
   `charge()`, поэтому ничего не списывается (тест: `gate.charges` пуст, кредит 0). Без `?amount=` — 402 на минимум
   (2 USDC), а не 400.
3. `next.config.mjs`: `Content-Type: application/json` для `/.well-known/x402*`, CORS и короткий кэш.
4. `public/.well-known/security.txt` (RFC 9116, предложение `2026-12-18-security-txt.md`).

## Проверка

* Тесты `scripts/x402-discovery`, `src/lib/nextConfig`, `insight/executor`.
* После выкатки: `/.well-known/x402`, `/.well-known/x402.json`, `/openapi.json` → 200 JSON; `POST …/topup?amount=2`
  без оплаты → 402 с заголовком `PAYMENT-REQUIRED`; `/.well-known/security.txt` → 200.
