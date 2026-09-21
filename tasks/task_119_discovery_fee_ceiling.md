# task_119 — Discovery отбрасывает пулы с комиссией-ловушкой: 75–99.99 % за своп на витрине, ETH/CMETH первым на Ethereum, APR 748 % на Base

**Статус:** done (2026-09-21, в master) · **Ветка:** `task/119-discovery-fee-ceiling` · **Заведено:** quality-duty daily 2026-09-19
**Находка:** `qa-workspace/quality/findings/2026-09-19-shelf-lists-honeypot-fee-pools-as-places-to-earn.md`
**Severity:** S3 (домен A). **Корень:** `src/lib/data/discover.ts` (общая точка), `src/lib/data/pools.ts` `fetchHooklessPools`, `src/lib/data/exploreGateway.ts` `fetchGatewayPools` / `fetchTopV4Pools`.

## Симптом

Список пулов в «Create manager» (и `/api/pools/<chain>` под ним) содержит пулы, в которых торговать
невозможно по построению — комиссия за своп записана в `PoolKey.fee` как 750 000…999 999
(75–99.9999 %). Они проходят все фильтры discovery (hookless, TVL ≥ $1k, TVL < потолка правдоподобия)
и, поскольку TVL у них настоящий, сортировка по TVL выносит их наверх:

* Ethereum, волатильная витрина — **первая строка**: ETH/CMETH, fee **999870**, tickSpacing 1,
  TVL $66.9M, APR 0 %. `check:pools` печатает её как «ok ETH/CMETH».
* Base, **стабильная** витрина — 4 из 12: USDe/USDC fee 750000 / 770000 / 840000 / 879900
  (2-я, 5-я, 9-я, 12-я строки). У пула с fee 840000 **APR 748 %** за сутки и 249 % за 3 дня при
  TVL $2.9k — это один своп на ~$70, с которого пул забрал ~$59; формула `fees / TVL × 365`
  превращает ловушку в лучшую цифру на витрине.
* Unichain volatile: `USDC/⨎₤¥` 999000 ($688k), `⨎₤¥/USD₮0` 999999. Arbitrum volatile: `CX/USDC`
  366500 ($1.09M), `AI/Unishop.ai` 990000, `ETH/aArbWETH` 820000, `ETH/UXLINK` 499900 и 200000.

Итого 11 пулов с fee ≥ 20 % на четырёх сетях. Пользователь видит `84.0000%` мелким рядом с
`748% APR · 24h` — обходится взглядом, поэтому S3; но список «где заработать» показывает места,
где заработать нельзя, и одно из них — с самым большим APR.

## Доказательство (прод `c2468c9b`, 2026-09-19 07:36Z)

```
$ curl -sS https://unisafe.envelop.is/api/pools/8453 | jq -c '.pools[] | select(.fee > 10000)
    | {symbol0, symbol1, fee, tickSpacing, hooks, tvlUsd: (.tvlUsd|floor), aprPct, aprAvgPct}'
{"symbol0":"USDe","symbol1":"USDC","fee":750000,"tickSpacing":15000,"hooks":"0x0000…0000","tvlUsd":17916,"aprPct":0}
{"symbol0":"USDe","symbol1":"USDC","fee":770000,"tickSpacing":15400,"hooks":"0x0000…0000","tvlUsd":7945,"aprPct":0}
{"symbol0":"USDe","symbol1":"USDC","fee":840000,"tickSpacing":16800,"hooks":"0x0000…0000","tvlUsd":2897,"aprPct":748.15,"aprAvgPct":249.38}
{"symbol0":"USDe","symbol1":"USDC","fee":879900,"tickSpacing":2000,"hooks":"0x0000…0000","tvlUsd":1000,"aprPct":0}

$ curl -sS 'https://unisafe.envelop.is/api/pools/1?stableOnly=false' | jq -c '.pools[0]
    | {symbol0, symbol1, fee, tickSpacing, tvlUsd: (.tvlUsd|floor), aprPct, source}'
{"symbol0":"ETH","symbol1":"CMETH","fee":999870,"tickSpacing":1,"tvlUsd":66928965,"aprPct":0,"source":"gateway"}
```

Комиссия — настоящая, не «эффективная» шлюза (task_105/106): `keccak256(abi.encode(PoolKey))`
с этим fee воспроизводит `poolId` витрины:

```
8453 USDe/USDC 750000/15000  → 0x3cd6363b320472577a3496f111afc379316f5d094a8122e3d54a05cafe42118e
8453 USDe/USDC 840000/16800  → 0xbfb71663c5d558be5bb892889f82e7dcc261d11f46d7f36ec43be93ca6e17522
1    ETH/CMETH  999870/1     → 0xd5f3bb12c86e11cb431c61c94fa715b95701a9fb25807c58aad6e220a5799158
```

## Корень

`src/lib/data/pools.ts:201-207`: discovery знает пол по TVL (`minTvlUsd` — «dust/spam pools») и
потолок по TVL (`MAX_PLAUSIBLE_TVL_USD` — «$23T ETH/mmETH — pricing artefact»), но по комиссии
условия нет ни в subgraph-запросе, ни в шлюзовых путях. Комментарий рядом называет причину
дословно: «V4 lets anyone open a pool at any fee tier» — и закрывает только один из двух концов.
`LPFeeLibrary.MAX_LP_FEE` в v4-core = 1 000 000 (100 %), так что ограничения со стороны протокола
нет.

Ни одна из 9 живых позиций менеджеров (перепись 09-19) в таких пулах не стоит; денег это пока не
коснулось. Прямой потери и не будет: добавление/вывод ликвидности комиссию не платят, свопы
оператора гейтит оракул (`maxDeviationBps`), свопы владельца идут с `minOut`.

## Что сделать

1. Одна константа в `discover.ts` — `MAX_LP_FEE` (или `FEE_CEILING`), в тех же единицах, что
   `PoolKey.fee` (сотые доли bps, 1 000 000 = 100 %). **Значение — решение владельца**; ориентир по
   сегодняшним снимкам: настоящие тиры ≤ 10 000 (1 %), мем-пулы Base 20 000–30 000 (2–3 %),
   ловушки ≥ 200 000 (20 %). **100 000 (10 %)** режет все 11 без единого спорного случая.
2. Применить в обоих путях после восстановления ключа (там, где `fee` уже истинный):
   `fetchHooklessPools` (после `resolvePoolKeyParams`), `fetchGatewayPools`, `fetchTopV4Pools` —
   либо один раз в `discoverPools` на результате, если проще держать в одном месте. Второе
   предпочтительнее: одна точка, одно событие.
3. Отброшенное **считать**, не глотать — по образцу `discovery.poolkey.unresolved`:
   `console.warn(JSON.stringify({ evt: "discovery.fee.rejected", chainId, source, dropped, kept, maxFee }))`.
4. `docs/data-sources.md` — строка о потолке комиссии рядом с полом/потолком TVL.
5. Тест в `discover.test.ts` / `pools.test.ts`: пул с fee 999870 и TVL $66.9M не попадает в результат,
   пул с fee 3000 — попадает; событие с `dropped: 1`.

Динамическая комиссия (`fee & 0x800000`) не задевается: такие пулы хукованные и в hookless-витрину
не попадают.

## Как проверить

```
for c in 1 130 42161 8453; do
  curl -sS "https://unisafe.envelop.is/api/pools/$c" | jq -c "[.pools[] | select(.fee > 100000)] | length"
  curl -sS "https://unisafe.envelop.is/api/pools/$c?stableOnly=false" | jq -c "[.pools[] | select(.fee > 100000)] | length"
done
# сейчас (stable · volatile): 0 0 · 0 2 · 0 5 · 4 1; после — восемь нулей;
# первая строка `?stableOnly=false` на chain 1 — не ETH/CMETH; в stdout — discovery.fee.rejected с dropped ≥ 1 на 1/130/42161/8453
npm run check:pools -- --base=https://unisafe.envelop.is   # Ethereum volatile: не «ok ETH/CMETH»
```

## Сделано (2026-09-21)

`src/lib/data/discover.ts`: `MAX_LP_FEE = 100_000` (10 %) и `withoutFeeTraps()` на всех трёх путях
(`subgraph`, `explore`, `topV4`) — одна точка после восстановления ключа, событие
`discovery.fee.rejected {chainId, source, dropped, kept, maxFee}` только когда отброшено ≥ 1.
`docs/data-sources.md` дописан. Тесты — `discover.test.ts`: пул 840000/16800 (реальный Base) уходит,
6/1 остаётся, событие `dropped: 1`; без ловушек события нет. Значение порога — 10 %, как предложено;
владелец может сдвинуть одной константой.
