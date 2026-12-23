# task_304 — x402: одношаговый create_manager и `extensions.bazaar` в 402

heal: ok

Источник: task_302 (x402 discovery), предложение `qa-workspace/growth/proposals/2026-12-08-x402-bazaar.md`,
разбор stack-advisor 2026-12-23.

## Симптом

1. Создание менеджера за USDC каталоги не видят: `POST /v2/agent/create/{quoteId}` отвечает 402 только на живую квоту
   (120 с), а пробный запрос каталога получает 404 «no such quote». Поэтому в `/.well-known/x402` его нет.
2. CDP Bazaar / Agentic Market индексирует ресурс после первого settle через CDP, только если в 402 есть
   `extensions.bazaar`. У нас его нет: `createPaymentRequiredResponse` в `insight/watch/payment.ts` вызывается без расширений.

## Что сделать

1. `POST /v2/agent/create` (без quoteId) с телом как у `/v2/agent/quote`: без `PAYMENT-SIGNATURE` считает квоту и
   отвечает 402 с её ценой. quoteId привязан к challenge (в `resource.url` — `/v2/agent/create/<quoteId>`). Пустое или
   битое тело → 402 на верхнюю границу с описанием, что нужно в теле. С подписью и невалидным телом → 400 **без settle**.
   Старый путь quote → create/{quoteId} оставить для существующих клиентов (MCP `create_manager`).
2. Добавить маршрут в `scripts/x402-discovery.mjs`: OpenAPI-операция и URL в `resources`.
3. `extensions.bazaar` (`declareDiscoveryExtension` из `@x402/extensions/bazaar`) в 402 у create и topup. Версия пакета
   должна совпадать с `@x402/core` (сейчас 2.30.0, значит `@x402/extensions@2.30.0`, или поднять все три до 2.35.0).
   `description` до 500 символов, без доходности и TVL; ключ — метод и путь с `pathParamsSchema`; пример входа проходит
   свою JSON Schema.
4. Settle — строго после всех проверок. Тест: подпись при невалидном теле или квоте → 4xx, `charge` не вызван.

**Не трогать:** `/mcp/directory`; инструменты MCP менять только если без этого нельзя.

## Проверка

* Тесты insight зелёные; `POST /v2/agent/create` с `{}` без оплаты → 402.
* После выкатки и первого оплаченного создания: наш URL в
  `https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources` (сверяет агент продвижения).
