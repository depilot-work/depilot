# task_327 — README: назвать `top_pools`; `/openapi.json`: «Envelop's relayer» → «the Depilot relayer»

heal: ok — только тексты: `README.md` и две строки в генераторе discovery-документов. Смарт-контракты, `/mcp/directory`, репозиторий
`unisafe-plugin`, логика оплаты (суммы, `payTo`, `settle`), ключи, `package.json`, номера версий, скил и `insight/` не затрагиваются.

Источник: агент продвижения (growth daily 2026-12-29 04:00), `qa-workspace/growth/proposals/2026-12-29-readme-top-pools.md`.

## Симптом

1. На запрос «best Uniswap v4 pool APR API for agents» поиск не находит нас ни разу с 08.12. Инструмент под него (`top_pools`, task_307) есть с 25.12 и
   назван на `/agents`, в `llms.txt` и `llms-full.txt`, но не в README, который зеркалится в `github.com/depilot-work/depilot`.
2. `/openapi.json` называет релейер «Envelop's relayer», а `llms.txt` — «the Depilot relayer». Этот документ читают x402-каталоги.

## Доказательство (2026-12-29, 04:00–04:03 UTC)

* `README.md`, раздел «For AI agents»: «Pool ranking by fee APR, LP position history…». Имени `top_pools` и примера вызова нет.
* Расширенный веб-поиск берёт GitHub: `depilot-work/depilot` — 1-я ссылка по «Depilot Uniswap v4 liquidity», `dao-envelop/uniswap-v4-lp-mcp` — 1-я по
  «MCP server for Uniswap v4 liquidity management» через 5 суток после создания (замер 28.12).
* Вызов `top_pools` с `{"chainId":8453,"kind":"stable","limit":3}` без `initialize` и без ключа отвечает: 3 пула, `aprWindowDays: 1`, `stale: false`.
  `chainId` и `kind` обязательны.
* `scripts/x402-discovery.mjs:47` — `summary: "Quote creating a manager through Envelop's relayer (free)"`; `:83` — «Envelop's relayer sends the creation
  transaction and pays its gas…».

## Причина

`top_pools` вышел раньше, чем README переписали под Depilot (task_320), и в новый текст не попал. Правка task_319 искала слово «unisafe», а не «Envelop».

## Что сделать

1. `README.md`: после блока с `claude mcp add …` и перед строкой «The app is at https://app.depilot.work» добавить:

   ````markdown
   ### Uniswap v4 pool APR for agents

   The `top_pools` tool ranks a chain's hookless Uniswap v4 pools by fee APR over the last 24 hours, for stablecoin or volatile pairs, on Ethereum,
   Base, Arbitrum and Unichain. It is free and needs no API key, wallet or manager. The APR is past swap fees annualised: not a forecast, and not the
   return of a position.

   ```bash
   curl -s https://depilot.work/mcp \
     -H 'content-type: application/json' \
     -H 'accept: application/json, text/event-stream' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"top_pools","arguments":{"chainId":8453,"kind":"stable","limit":5}}}'
   ```
   ````

2. `scripts/x402-discovery.mjs`:
   * строка 47: «through Envelop's relayer (free)» → «through the Depilot relayer (free)»;
   * строка 83: «Envelop's relayer sends» → «The Depilot relayer sends».
3. Если сгенерированный `openapi.json` лежит в репо, перегенерировать его тем же скриптом, руками не править.

## Проверка

* Команда из README, скопированная как есть, возвращает список пулов.
* `grep -c "Envelop's relayer" scripts/x402-discovery.mjs` = 0. После выката в `https://depilot.work/openapi.json` этой фразы нет; пути, суммы и `payTo`
  прежние, `POST …/topup` по-прежнему отвечает 402.
* `npm run lint && npm run typecheck && npm run coverage && npm run build` — зелёные. Есть тест или снапшот discovery-документа — обновить.
* После синхронизации зеркала раздел виден на `github.com/depilot-work/depilot`.
