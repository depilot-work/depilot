# task_103 — MCP центрировал операторский диапазон по цене пула, а не по референсу оракула

**Репозиторий:** `stablelp-ui` · **Ветка:** `master` (по указанию владельца)
**Найдено:** 2026-09-11 владельцем: агент не может выполнить `move` на Unichain
(менеджер `0x7C77e35F…`). Исходная гипотеза указывала на секвенсер — она оказалась неверной.

## Секвенсер ни при чём

`sequencerUptimeFeed` на оракуле Unichain действительно `address(0)`, а `sequencerGracePeriod` = 3600.
Но `ChainlinkPriceOracle._sequencerUp()` (`src/oracle/ChainlinkPriceOracle.sol:446`) начинается с:

```solidity
if (seq == address(0)) return true;
```

Нулевой адрес **выключает** проверку, а не «направляет её в никуда»; `sequencerGracePeriod` при этом
не читается вообще. Это задокументированное решение (`:136` — «Zero on L1 or on L2s Chainlink does not
publish one for (e.g. Unichain)»). Мёртвая настройка одинакова во всех сетях, включая L1:

```
chain 1      dev=100  spot=40   mid=10  seqFeed=0x0        grace=3600
chain 130    dev=100  spot=185  mid=10  seqFeed=0x0        grace=3600
chain 42161  dev=100  spot=45   mid=10  seqFeed=0xFdB631F5…  grace=3600
chain 8453   dev=100  spot=50   mid=10  seqFeed=0xBCF85224…  grace=3600
```

`maxMidOffsetBps = 10` тоже не выброс Unichain.

## Что на цепи

Прогон `oracle.checkOp(key, false, 0, 0, tick−1000, tick+1000)` по всем пулам менеджера:

```
ETH/USDC   fee=500   [пул позиции]  REVERT PositionOffReference  mid=2.4578e3   ref=2.4528e3   off=20.4 bps
ETH/USD₮0  fee=500   [назначение]   FALSE
WBTC/USDC  fee=3000  [назначение]   true
ETH/WBTC①  fee=500   [назначение]   REVERT PositionOffReference  mid=3.1878e-2  ref=3.1935e-2  off=17.7 bps
USDC/HYPE  fee=500   [назначение]   FALSE
USDC/WBTC② fee=3000  [назначение]   FALSE
ETH/WBTC②  fee=500   [назначение]   FALSE
```

Две независимые причины.

**① Нет фидов.** В оракуле Unichain прописаны ETH, USDC и WBTC `0x0555E3…`. Для **USD₮0**, **HYPE** и
второго **WBTC `0x927B51…`** — `address(0)`. `_spot()` возвращает `ok=false`, `checkOp` → `false`,
менеджер трактует это как отказ для оператора. Оператор отрезан от четырёх пулов и от второй открытой
позиции целиком (она в ETH/USD₮0). **Чинится транзакциями владельца (`setFeed`), не кодом** — в этой
задаче не сделано.

**② Диапазон строился вокруг цены пула.** Пул отошёл от референса на 17–20 bps при допуске 10 bps.
Сдвиг центра на ~20 тиков к референсу принимается (проверено на цепи).

## Причина ②

```
MoveModal.tsx:83      defaultRecenterRange(destTick, 0, width, destSpacing, centreOn)
RecenterModal.tsx:62  defaultRecenterRange(curTick, …, spacing, centreOn)
mcp/write.ts:341      defaultRecenterRange(price.tick, …, spacing)      ← пятого аргумента нет
mcp/write.ts:232      defaultRecenterRange(curTick,  …, spacing)        ← и здесь
```

task_091 завёл правило в интерфейсе и пропустил сервер. Бьёт по обоим операторским путям MCP —
`propose_move` и `propose_recenter`.

## Что сделано

* **`Reader.oracleReference(manager, key)`** — референсный тик из фидов, к которым оракул подключён;
  переиспользует `referenceTick` из `src/lib/oracleReference.ts` (то же, что у UI-хука). Возвращает
  `missing` — валюты пула, для которых фида нет.
* **`Reader.managerOwner(manager)`** — держатель NFT; оракул его не измеряет.
* **`Writer.rangeFor`** — единственное место, где решается диапазон. Владельцу остаётся цена пула
  (смещать его диапазон от цены, по которой он и будет торговать, — чистый убыток), оператору —
  референс.
* Два отказа **до** симуляции, вместо ревёрта:
  * `operator_no_oracle_feed` — у валюты пула нет фида, оператор в этом пуле бессилен;
  * `operator_range_off_reference` — середина диапазона дальше допуска.

## Известное ограничение

Середина диапазона всегда попадает на кратное `tickSpacing`. При спейсинге 60 это ±30 тиков ≈ 30 bps,
что **больше** допуска в 10 bps: на 0.30%-пулах операторский диапазон проходит только при удачном
положении референса. Контрактная натяжка (`maxMidOffsetBps` против спейсинга), не дефект планировщика;
`operator_range_off_reference` теперь называет это прямым текстом вместо непрозрачного ревёрта.

## Проверка

```bash
npm run lint && npm run typecheck && npm run coverage && npm run build
cd mcp && npm run typecheck && npm run check:skill
```

Новые тесты в `mcp/write.test.ts`: диапазон оператора строится вокруг референса; диапазон владельца —
вокруг цены пула; отказ при отсутствии фида; отказ на заданных вручную тиках вне допуска; приём тиков,
лежащих на референсе.

## Что этим не закрыто

* **Фиды USD₮0 / HYPE / WBTC `0x927B51…` на Unichain** — нужны транзакции владельца `setFeed`.
  Пока их нет, оператору доступен только переход в **WBTC/USDC 0.30%**.
* `sequencerGracePeriod = 3600` при нулевом фиде — мёртвая настройка на chain 1 и 130. На поведение не
  влияет; обнулять не стали.
* Есть ли у Chainlink сегодня фид аптайма секвенсера для Unichain — не проверялось. Если появился, его
  стоит подключить отдельной задачей.
