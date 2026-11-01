# task_219 — хостед MCP (insight) не говорит агенту, что данные шлюза заморожены

heal: ok

**Источник:** владелец, 2026-11-01 (сводка по хостед MCP); остаток находки
`qa-workspace/quality/findings/2026-10-25-arbitrum-gateway-stats-frozen-since-10-20.md` (S2, домен A) после
`task_198` (`8e57b5f`, сторож свежести цен на сайте) и `task_218` (`0710b2d`, APR витрины и страницы пула).
**Область:** `insight/service/strategy.ts` (`rank_pools`, `suggest_move`), `insight/service/prices.ts`
(`get_prices`, `/v2/prices/<chain>`), описания инструментов в `insight/server.ts`, тесты в `insight/`.
Модули шлюза в `src/lib/data/` уже отдают `dataAt`/`aprStale` — их не переписывать.

## Симптом

С 2026-10-20 09:11:37Z ExploreStats по Arbitrum (42161) отдаёт один и тот же снимок. Сайт это теперь видит
(`/api/health` → `prices:42161` «gateway data 286.2 h old … over 3 h», `/api/prices/42161` → `stale: true`,
витрина — «— APR»). Хостед MCP `envelop-lp-insight` (`https://unisafe.envelop.is/mcp`) — нет:

* `get_prices` (и `/v2/prices/42161`) отдаёт цены снимка 10-20 без признака возраста. Его поле `stale` значит
  другое — «обновление кэша упало, отдана прошлая копия» (`insight/service/prices.ts:61`, `:92`), при живом,
  но замороженном шлюзе оно `false`.
* `rank_pools` / `suggest_move`: после `task_218` строки `fetchGatewayPoolAprs` по замороженной сети приходят
  без `aprPct` (`aprStale: true`), `usableGatewayRow` (`strategy.ts:143`) их отбрасывает, и причина в
  `unranked` получается **неверной**: `gatewayWhy` (`strategy.ts:203–209`) пишет «gateway lists it with no TVL»
  (строка есть) — агент читает это как «у пула нет ликвидности». Если резерв (сабграф) ответил — APR будет
  из сабграфа, и это правильно, но ни в ответе, ни в `caveats` нет слова о том, что шлюз стоит.
* TVL в `rank_pools` оценивается по `fetchGatewayTokenPrices` (`strategy.ts:113`) — те же цены 10-20, молча.

Это ровно те два инструмента, которые зовут чаще всего: `/v2/usage` за 26–31.10 — `rank_pools` 145–323 в сутки,
`get_prices` до 92.

## Корень

`dataAt` из `gatewayPriceMap` / `fetchGatewayTokenPricesStrict` (`src/lib/data/gatewayPrices.ts:54`, `:106`) и
`aprStale`/`dataAt` из `fetchGatewayPoolAprs` (`src/lib/data/exploreGateway.ts`) в insight не читаются и не
доходят до ответа инструмента.

## Что делать

1. **`get_prices`** (`insight/service/prices.ts`): брать `dataAt` из `fetchGatewayTokenPricesStrict`, отдавать
   `gatewayDataAt` (unix-мс или ISO — как удобнее, но одно) и `gatewayStale: true` по `gatewayStale()`
   (`GATEWAY_STALE_MS`, 3 ч). Старое `stale` не переиспользовать и не менять его смысл. Цены по-прежнему
   отдавать — без них агент не оценит ничего. Описание инструмента в `server.ts` дополнить одной фразой про
   `gatewayStale`.
2. **`rank_pools`** (`insight/service/strategy.ts`): если строка шлюза `aprStale` — `gatewayWhy` =
   «gateway data frozen since <UTC dataAt>», а не «no TVL». В ответ добавить `gatewayDataAt`/`gatewayStale` по сети
   и, при stale, строку в `caveats`: APR и TVL по этой сети из шлюза устарели, ранжирование — по резерву, где он
   ответил. TVL пулов, оценённых по ценам замороженного снимка, пометить тем же флагом.
3. **`suggest_move`**: при `gatewayStale` по сети и пуле-источнике/назначении, оценённых по шлюзу, — не
   предлагать перенос, `holdReason` называет причину («gateway data frozen since …»). Ошибаться только в сторону
   «держать». Если ранжирование целиком из сабграфа (свежего) — предлагать можно, как сейчас.
4. Тесты: фикстура замороженного ответа (как в `src/lib/data/gatewayFreshness.test.ts` /
   `shelfFreshness.test.ts`) → `get_prices` с `gatewayStale: true`; `rank_pools` → причина «frozen», не «no TVL»;
   `suggest_move` → hold с причиной. Свежая фикстура — поведение прежнее.

Не делать: подмену цен из Chainlink/on-chain, изменения в `src/lib/data/*` сверх нужного для импорта,
изменения MCP-протокола/версии в `server.json` (версию insight поднимает CI-джоба реестра отдельно).

## Как проверить

```bash
curl -s -X POST https://unisafe.envelop.is/mcp -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_prices","arguments":{"chainId":42161}}}' \
  | jq -r '.result.content[0].text' | jq '{gatewayStale, gatewayDataAt}'
# пока шлюз Arbitrum стоит: gatewayStale: true, gatewayDataAt ≈ 2026-10-20T09:11:37Z; на 8453 — false
curl -s https://unisafe.envelop.is/v2/managers/42161/0xd07E17F017B9ffB48a258f209561087aAa3bBabD/pools \
  | jq '{gatewayStale, caveats, unranked}'
# причина unranked — «gateway data frozen since …», не «gateway lists it with no TVL»
```
