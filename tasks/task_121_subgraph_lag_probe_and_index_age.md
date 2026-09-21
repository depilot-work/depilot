# task_121 — Сабграф Base замер на сутки, проба `subgraph:8453` зелёная, страницы Base называют вчерашние цифры «24h»

**Статус:** done (2026-09-21, в master) · **Ветка:** `task/121-subgraph-lag-probe-and-index-age` · **Заведено:** 2026-09-20 дежурным (`qa-workspace`, находка `2026-09-20-base-subgraph-froze-a-day-ago-and-the-probe-stays-green`)
**Severity:** S3 (домен A — прод/наблюдаемость; пересмотр до S2, если индекс стоит > 72 ч или замирание найдётся на сети с позициями). **Корень:** `src/lib/server/health.ts` `probeSubgraph`, `src/lib/data/pools.ts` (`discoverPoolsFromSubgraph`, `fetchPool`), `src/lib/valuation.ts` `feeAprLast24h`.

## Симптом

20.09 07:35Z `/api/health` — `ok`, все пробы Base зелёные:

```
rpc:8453                 ok=true crit=true  ms=115 block 51550093
subgraph:8453            ok=true crit=false ms=548 indexed to block 51511018
discovery:8453           ok=true crit=true  12 pools via subgraph, snapshot 60m old
discovery:8453:volatile  ok=true crit=true  34 pools via subgraph, snapshot 35m old
```

Две первые строки друг другу противоречат: индекс отстаёт от головы цепи на **39 075 блоков ≈ 21 ч 46 мин**.
Прямой `_meta` к сабграфу `Gqm2b5J85n1bhCyDMpGbtbVn4935EvvdyHdHrx3dibyj` через шлюз тем же ключом:

```
{ block: 51511018, timestamp: 1789811383 (2026-09-19T09:49:43Z), age 78 615 s, hasIndexingErrors: false }
```

Индекс встал 19.09 в 09:49Z (в 07:35Z того дня отставание было 3 блока) и за сутки проба не покраснела
ни разу (`docker logs --since 24h`: `health.probe.failed` — `subgraph:1` 577, `subgraph:130` 20,
**`subgraph:8453` 0**). Остальные три сабграфа в ту же минуту — на голове (возраст 1–23 с).

Что видит пользователь на `/pool/8453/0x867dbb1b6417abcb3696d5a5d9cc38cbf9f0f6d17355515fe1c8303e791832c4`
(USDC/USDbC, первая строка stable-витрины Base), 20.09 07:40Z:

```
APR 1.73% · 24h                          ← feeAprLast24h(days[1]) = комиссии за 18.09
Volume  Fees   TVL
2026-09-19  $91.21k  $0.64  $21.96k      ← частичный день: индекс замер в 09:49Z (полные соседи — $148.8k, $150.1k)
2026-09-18  $148.8k  $1.04  $21.96k
```

Строки за 20.09 нет, подписи «данные на 19.09 09:49» нет. `/api/pool/8453/…` отдаёт `"apr":{"pct":1.7313…,
"windowDays":1,"source":"subgraph"}` и `days[0].date = 1789776000` (19.09 00:00Z) — ни одного поля, по
которому клиент мог бы понять, что индекс не сегодняшний. Обе витрины Base (`/api/pools/8453`,
`?stableOnly=false`) собраны с того же индекса: TVL, объёмы и набор пулов — на 09:49Z 19.09; новый пул,
созданный после, на витрину не попадёт.

## Причина

Никто в цепочке не измеряет возраст индекса — все три места верят сабграфу на слово:

1. **`probeSubgraph`** (`health.ts:293-328`) краснит только `errors` шлюза (task_070) и отсутствие
   `_meta.block.number`. Номер блока попадает в `detail` («indexed to block N») и **не сравнивается ни с
   чем**, хотя голова цепи уже снята соседней пробой `rpc:<chain>` в том же прогоне. Стоящий индексер,
   который отвечает быстро и без ошибок, проходит все проверки. Шлюз сам объявляет `too far behind`
   гораздо позже — на Unichain это наступало через сутки и больше (`findings/2026-08-24-unichain-subgraph…`).
2. **`discoverPoolsFromSubgraph`** (`pools.ts:214`) запрашивает `poolDayData(first: 14) { feesUSD }` без
   `date`; `fetchPool` (`pools.ts:334`) запрашивает `date`, но не сравнивает с текущим днём. Ответ
   `/api/pools/<chain>` несёт `updatedAt` = время **нашего** снимка кэша (отсюда «snapshot 35m old» в пробе
   `discovery`), а не время данных.
3. **`feeAprLast24h`** (`valuation.ts:146-149`) берёт `days[1]` как «последний полный день», исходя из
   того, что `days[0]` — сегодня (комментарий там так и говорит). На замёрзшем индексе `days[0]` — вчера,
   `days[1]` — позавчера, и подпись «24h» означает «сутки, закончившиеся 40 часов назад». Через день
   стояния — 64 часа, и так далее без предела.

Сама остановка индекса — не наша (индексер сети The Graph; `hasIndexingErrors:false`), чинить её нечем.
Наше — узнавать о ней и не выдавать вчерашнее за сегодняшнее.

## Что делать

1. **Проба.** `probeSubgraph` запрашивает `_meta { block { number timestamp } }` (timestamp у шлюза
   есть — проверено 20.09) и краснеет (`critical:false`, как сейчас), если `now - timestamp` больше порога.
   Порог — константа `SUBGRAPH_MAX_LAG_SECONDS`, **предлагаю 1800 с** (30 мин): это заметно меньше часового
   TTL витрины, и здоровые индексы по замерам держатся в пределах секунд (1–23 с на трёх сетях 20.09;
   на Base 17.09 было ~3 ч — тоже стоило бы видеть). `detail`: `indexed to block N, ~X min behind head`.
   Без `timestamp` — сравнивать `number` с `rpc:<chain>` того же прогона по блок-тайму сети (2 с Base,
   1 с Unichain, 0.25 с Arbitrum, 12 с Ethereum) — второй вариант, если первый по какой-то причине
   не подходит. Пороговое значение — решение владельца; в коде оставить одну константу с комментарием,
   почему такая.
2. **Возраст данных в ответах.** `fetchPool` и `discoverPoolsFromSubgraph` забирают `_meta { block
   { timestamp } }` в тех же запросах (один запрос, лишнего раунда нет) и кладут `indexedAt` (unix s) в
   ответ `/api/pool/<chain>/<id>` (рядом с `pool`) и в `/api/pools/<chain>` (рядом с `updatedAt`). Форма
   существующих полей не меняется. Страница пула при `indexedAt` старше 2 ч подписывает таблицу дней и
   блок APR: «data as of Sep 19, 09:49 UTC — the index is behind» — тем же тоном, что панель
   «unavailable» task_080; при свежем индексе подписи нет.
3. **«Последний полный день» — по дате, не по индексу массива.** `feeAprLast24h` получает `indexedAt`
   (или `now`) и берёт первую строку, у которой `date + 86400 ≤ indexedAt`; если такой нет — как сейчас,
   `days[0]`. Для `discoverPoolsFromSubgraph` добавить `date` в запрос (`pools.ts:214`). Сигнатура с
   опциональным параметром, чтобы остальные вызовы не менялись.
4. **Проба `discovery:<chain>`** в `detail` дописывает `index Xh behind`, если `indexedAt` витрины старше
   порога из п.1, — чтобы «snapshot 35m old» не читался как свежесть данных. Проба остаётся зелёной
   (витрина есть — создать менеджер можно).

Не делать: не переводить Base на шлюз при отставании — для Base-stable шлюз пуст по построению
(`discover.ts:61`), это `task_120`; не делать пробу критичной — недоступности для пользователя нет.

## Как проверить

Юнит: `probeSubgraph` с `_meta.block.timestamp = now - 3600` → `ok:false`, `detail` содержит `behind`;
с `now - 10` → `ok:true`. `feeAprLast24h([{date: D-1 (частичный)}, {date: D-2}, …], indexedAt = D-1 + 9 h)`
→ берёт день `D-2`; при `indexedAt = D + 9 h` → день `D-1`. `fetchPool` мок с `_meta` → `indexedAt` в
ответе.

На проде (пока индекс Base стоит — на 20.09 07:40Z стоит):

```bash
curl -sS https://unisafe.envelop.is/api/health | jq -r '.checks[]|select(.name=="subgraph:8453")|"\(.ok) \(.detail)"'
# false  indexed to block 51511018, ~1310 min behind head       (пока индекс стоит)
curl -sS https://unisafe.envelop.is/api/pool/8453/0x867dbb1b6417abcb3696d5a5d9cc38cbf9f0f6d17355515fe1c8303e791832c4 | jq '{indexedAt, apr}'
# indexedAt: 1789811383; на странице — подпись «data as of Sep 19, 09:49 UTC»
curl -sS https://unisafe.envelop.is/api/pools/8453 | jq '{updatedAt, indexedAt}'
```

Когда индекс догонит голову (контроль — `_meta.block.timestamp` через шлюз, возраст < 5 мин): проба
зелёная, подписи нет, `indexedAt` свежий. Это две разные проверки — «починили пробу» и «индекс догнал»,
их нельзя путать: зелёная проба без `indexedAt` в ответе = не сделано.

## Ссылки

* Находка: `qa-workspace/quality/findings/2026-09-20-base-subgraph-froze-a-day-ago-and-the-probe-stays-green.md`
* Предыстория класса: `task_070` (проба зеленела при `indexing_error`), `task_072` (возраст нашего снимка),
  `task_083` (APR по последнему полному дню), `task_120` (отказы ревалидации Base без причины, ветка
  `quality/2026-09-19`).
* Снимки: `qa-workspace/.duty/health-2026-09-{17,18,19,20}.json`, `.duty/pool-8453-2026-09-20.json`,
  `.duty/poolpage-8453-2026-09-20.html`.

## Сделано (2026-09-21)

1. `health.ts`: `SUBGRAPH_PROBE_QUERY` просит `_meta { block { number timestamp } }`; `SUBGRAPH_MAX_LAG_SECONDS = 1800`;
   при `now − timestamp > порога` проба красная (`critical:false`), `detail: indexed to block N, ~X min behind head`.
   Без `timestamp` — как раньше. Вариант со сравнением номера блока с `rpc:<chain>` не понадобился.
2. `pools.ts`: `_meta` в обоих запросах; `fetchHooklessPoolsIndexed()` → `{pools, indexedAt}` (старый
   `fetchHooklessPools` — обёртка); `PoolStats.indexedAt?`; `discoverPools` кладёт `indexedAt` в результат
   для источника `subgraph` → в ответе `/api/pools/<chain>` рядом с `updatedAt`, в `/api/pool/<chain>/<id>` —
   внутри `pool`. `poolDayData` discovery теперь с `date`.
3. `valuation.ts`: `feeAprLast24h(days, tvl, indexedAt = now)` — первая строка, чей день закончился к
   `indexedAt`; без дат — позиционное правило. `resolvePoolApr` и страница пула передают `pool.indexedAt`.
4. `probeDiscovery` дописывает `, index Xh behind` при `indexedAt` за порогом, остаётся зелёной.
5. Страница пула: `indexAgeNotice()` (`poolView.ts`, порог 2 ч) — панель «data as of Sep 19, 09:49 UTC — the
   index is behind» над цифрами (`data-testid="index-age-notice"`).

Тесты: `health.test.ts` (проба красная на 78 615 с, зелёная на 10 с и на границе; `probeDiscovery` с
`indexedAt`), `valuation.test.ts` (замёрзший/живой индекс, одна строка, без дат), `pools.test.ts`
(`indexedAt` из `_meta`, `date` в запросе), `poolView.test.ts` (текст подписи).
