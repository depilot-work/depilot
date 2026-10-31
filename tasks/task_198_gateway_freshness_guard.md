# task_198 — данные шлюза Uniswap без проверки свежести: Arbitrum пять суток на снимке от 10-20, автопилот двигает деньги по нему

heal: ok

**Источник:** контур качества, находка `qa-workspace/quality/findings/2026-10-25-arbitrum-gateway-stats-frozen-since-10-20.md`
(S2, домен A). **Область:** `src/lib/data/gatewayPrices.ts`, `src/lib/data/exploreGateway.ts`, `src/lib/server/health.ts`,
`insight/service/strategy.ts`, `mcp/autopilot.ts`, `mcp/autopilot.decide.ts`, тесты. Связано с task_189 (шлюз
первичный), task_193 (автопилот), task_197 (idle-нога move).

## Симптом

С **2026-10-20 09:11:37Z** ExploreStats (`interface.gateway.uniswap.org`) отдаёт по Arbitrum (42161) один и тот же
снимок. Ответ 200, структура целая, все 235 пулов на месте, но данные не обновляются. На 1, 130 и 8453 они свежие
(07:00–07:07Z 10-25).

Что из этого видно:

* `/api/pools/42161?stableOnly=false` пять суток отдаёт одни и те же `aprPct`/`tvlUsd`, ETH/ARB `0x973b2ab0…` —
  185.14 %;
* `/api/prices/42161`: ARB $0.18974 при Chainlink $0.16583 (+14.4 %), WBTC $81 302 при $80 527;
* `/api/health` зелёный: `prices:42161` «27 tokens priced», `discovery:42161:volatile` «snapshot 30m old» — снимок
  наш свежий, а данные в нём старые;
* автопилот: четыре APR-сэмпла `arb-vol-v22` (10-22 11:06Z … 10-24 23:30Z) побитово равны. Правило move («выгода в
  3 сэмплах подряд») засчитало их как подтверждение и выполнило два боевых move в ETH/ARB:
  `0xad11e4a0…` (10-24 03:50Z) и `0x8680a2e3c6956d0ef47d453f56c78456e477d6cdc43a39c5dde4183a0fb659b9` (10-25 04:20Z).
  У обоих нерабочая нога ушла в idle (task_197).

## Доказательство

```bash
# возраст данных шлюза: последняя точка часового ряда цены токена
$ curl -sS "https://interface.gateway.uniswap.org/v2/uniswap.explore.v1.ExploreStatsService/ExploreStats?connect=v1&encoding=json&message=%7B%22chainId%22%3A%2242161%22%7D" \
    -H 'x-request-source: uniswap-web' -H 'origin: https://app.uniswap.org' -H 'accept: application/json' -A '<UA из EXPLORE_HEADERS>' \
  | jq -c '{pools:(.stats.poolStats|length), hourEnds:([.stats.poolStats[]|(.token0,.token1)|.priceHistoryHour.end]|unique)}'
{"pools":235,"hourEnds":[null,1792487497]}          # 2026-10-20T09:11:37Z
# то же для chainId 1 / 130 / 8453 (10-25): 1792911659 / 1792912022 / 1792911699 — свежие

$ jq -c '.managers|to_entries[]|{k:.key,distinct:([.value.samples[]|.aprs|tojson]|unique|length),n:(.value.samples|length)}' \
    ~/.local/state/envelop-autopilot/state.json
{"k":"1:0x6660…","distinct":4,"n":4}
{"k":"130:0x7ea5…","distinct":4,"n":4}
{"k":"42161:0xd9c9…","distinct":1,"n":4}
```

Код (`origin/master` `1d14ac7`):

* `src/lib/data/gatewayPrices.ts` `fetchGatewayTokenPrices`: берёт `token.price.value`, `priceHistoryHour` не читает;
* `src/lib/data/exploreGateway.ts:110–133` (discovery) и `:176–196` (`fetchGatewayPoolAprs`): `aprPct =
  feeAprPct(volume1Day × feeTier, totalLiquidity)` без отметки времени данных;
* `insight/service/strategy.ts` ранжирует по `fetchGatewayPoolAprs` / `fetchGatewayTokenPrices`, то есть по тем же
  числам;
* `mcp/autopilot.ts:197–204`: раз в `sampleEveryHours` пишет `{t: now, aprs}` из `ranking`. `t` — время записи, не
  время данных;
* `mcp/autopilot.decide.ts:135–145` (`gainRun`): каждый сэмпл считается отдельным подтверждением, равенство с
  предыдущим не проверяется.

## Корень

Шлюз — первичный источник цен, APR и TVL (task_189), и подменить его нечем: сабграф не оплачен. При этом ни один
потребитель не знает, сколько лет данным в ответе. Залипание апстрима неотличимо от спокойного рынка. Автопилот
наследует это и превращает «одно старое число» в «три подтверждения».

## Что сделать

1. **Возраст снимка.** В `exploreGateway.ts` / `gatewayPrices.ts` вычислять `dataAt` сети как максимум
   `priceHistoryHour.end` (или `priceHistoryDay.end`, если часового нет) по ответу и возвращать вместе с данными. Если
   `now − dataAt` больше `GATEWAY_STALE_SEC` (предложение — 3 ч):
   * цены: не класть в кэш как свежие. Для токенов из whitelisted-пулов брать on-chain (StateView, путь task_191) или
     из Chainlink-фида оракула сети, остальным ставить `stale`. Возвращать `stale: true, dataAt` в ответе
     `/api/prices/<chain>`;
   * APR/TVL витрины и страницы пула: `aprPct` не выдавать за сегодняшний. Либо `undefined` с причиной, либо поле
     `aprStale: true` и подпись в UI («данные Uniswap от <дата>»).
2. **Health.** Пробы `prices:<chain>` и `discovery:<chain>:volatile` пишут в `detail` возраст данных шлюза и краснеют
   (`critical: false`) после порога. Синтетика и дежурный начнут это видеть.
3. **Insight.** У `rank` / `suggest_move` в ответе `dataAt` (и `stale`) по сети.
4. **Автопилот.**
   * не писать сэмпл, если ранжирование `stale` или его `aprs` побитово равны последнему сэмплу (или `dataAt` не
     сдвинулся);
   * в сэмпле хранить `dataAt`, а `gainRun` засчитывать только сэмплы с разными `dataAt`;
   * в журнал: `move held: gateway data from <дата>`.
5. Тесты: юнит на `dataAt` и порог (фикстура ExploreStats с замороженным `priceHistoryHour.end`), юнит `gainRun` (три
   равных сэмпла → run 1), health-проба краснеет на устаревшей фикстуре.

Порог 3 ч и выбор источника подмены для цен (StateView или Chainlink) — решение исполнителя. При развилке
«что использовать» — через `stack-advisor`.

## Как проверить

* Фикстура с `priceHistoryHour.end` = now − 5 д: `/api/prices/42161` → `stale: true` (или цены on-chain), проба
  `prices:42161` → `ok: false`, `detail` содержит возраст.
* `/api/pools/42161?stableOnly=false` на той же фикстуре не отдаёт `aprPct` как свежий.
* `npx vitest run mcp/autopilot.decide.test.ts`: три побитово равных сэмпла дают `hold` с причиной про сэмплы.
* В проде, пока шлюз по Arbitrum стоит: журнал автопилота на `arb-vol-v22` — `move held: …`, а не `move`.
  `curl -s https://unisafe.envelop.is/api/health | jq '.checks[]|select(.name|test("42161"))'` показывает возраст.

## Не входит

* Размещение idle после move — task_197 и решение владельца.
* Оплата сабграфа — решение владельца от 2026-10-22, не предлагать.
