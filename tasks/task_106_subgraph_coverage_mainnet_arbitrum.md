# task_106 — mainnet и Arbitrum: сабграфы v4 появились, комментарий в конфиге устарел

## Что изменилось

`config/subgraphs.ts` говорит про Ethereum (1) и Arbitrum (42161):

> Their official V4 *analytics* subgraphs were not served by a healthy indexer when probed
> ("indexer unavailable") … Both discover fine through ExploreStats, so there is nothing to fix there
> — worth re-probing if that ever changes.

Проверено 2026-09-13 — изменилось:

| Сеть | Сабграф | Состояние |
|---|---|---|
| Ethereum (1) | `DiYPVdygkfjDWhbxGSqAQxwBKmfKnkWQojqeM2rkLb3G` — **официальный, опубликован в доках Uniswap** | блок 25 967 542, `hasIndexingErrors: false`, полная аналитическая схема |
| Arbitrum (42161) | `EpEZyTnADuwvqpMh7vcTPFHDN3MwqiUN9QHapCBPbRWW`, `G5TsTKNi8yhPSV7kycaE23oWbqv9zzNqR49FoEQjzq1r`, `A2DkcATeBfLNL3s96r5RQkTdu6BsQxBDRLKoXHAosK3M` | все три на голове цепи, без ошибок индексации |
| Unichain Sepolia (1301) | — | в децентрализованной сети тестнетов нет; `Ponder(Initialize) + StateView` остаётся |

## Что это даёт

Шлюз **не отдаёт истории по дням** (`poolApr.ts:19`: «Absent on the gateway, which has no per-day
history at all»). Сейчас на mainnet и Arbitrum мы показываем APR только за скользящие 24 часа, без
окна. Сабграф даёт `poolDayData`, то есть APR-окно на двух сетях, где его нет.

Плюс сабграф находит пулы, которых шлюз не показывает: на mainnet по паре USDC/ETH он отдаёт восемь
пулов, включая `fee 1003/1004/1005` при `tickSpacing 20` и динамические (`8388608`) — такие наш
перебор по «обычным» тирам не найдёт никогда.

## Порядок

**Ethereum (1) можно включать сразу, не дожидаясь task_105** — проверено 2026-09-14: 12 из 12 пулов
сабграфа воспроизводят свой `poolId`, эффективной комиссии там нет. Более того, **это лечит боевую
деградацию**: с 13 сентября `discovery:1` падает каждый цикл, потому что восстановление ключа из
данных шлюза перестало сходиться вообще (см. обновление в task_105). Сабграф этот шаг обходит.

**Arbitrum (42161) — строго после [task_105](./task_105_subgraph_poolkey_unverified.md).** Там у
сабграфа ровно тот же дефект эффективной комиссии (`feeTier 625` при настоящем `fee 500`), так что
включение сети до проверки ключа просто разнесёт неверные `PoolKey` на ещё одну сеть.

## Что сделать

1. Добавить `1` и `42161` в `V4_SUBGRAPH_IDS`, переписать устаревший комментарий.
2. Для Arbitrum выбрать один из трёх: сравнить по свежести, `hasIndexingErrors` и полноте `poolDayData`.
3. Проверить, что `/api/health` видит обе сети (`src/lib/server/health.ts:222`).
4. Помнить про мусор в сортировке по TVL: на mainnet сверху ETH / `1xETH` с TVL $2,3 трлн, на Arbitrum
   он же с $230 млрд. `minTvlUsd` от этого не спасает — нужен либо потолок, либо отсев по символу.

## Сделано 2026-09-16 (ветка `task/105-poolkey-verified`, вместе с task_105)

1. `config/subgraphs.ts`: добавлены `1` (`DiYPVdyg…`) и `42161` (`EpEZyTnA…`; из трёх — `G5Ts…`
   отброшен: рисует синтетический USDC/1xUSDC на $1B в вершине, `A2Dk…` — тот же деплой);
   комментарий переписан. Arbitrum включён в одной ветке с проверкой ключа из task_105, порядок
   соблюдён.
2. `/api/health` подхватывает обе сети сам (`subgraphChainIds()` читает конфиг) — проб стало 13,
   `subgraph:1` и `subgraph:42161` некритичные; тест `health.test.ts` обновлён.
3. Мусор в сортировке: в запрос сабграфа добавлен потолок `totalValueLockedUSD_lt: 1e10` — режет
   класс $2,3 трлн (Arbitrum ETH/1xETH) и $23 трлн (Base ETH/mmETH, **уже в проде**). Остаток
   класса «$1B от одного тонкого пула» потолком не ловится — если всплывёт в UI, следующий шаг —
   отсев по символу (`1x*`, `mm*`), не здесь.
4. Запрос к сабграфу получил таймаут 10 с (`AbortSignal.timeout`): фолбэк на шлюз в `discoverPools`
   работает, только если вызов вообще заканчивается.

**Наблюдение при включении:** вечером 16.09 официальный mainnet-сабграф отдаёт `_meta`, но на
запрос `pools` шлюз The Graph отвечает `bad indexers` (indexing_error / too far behind) — тот же
режим, что у `subgraph:130` сегодня. Это стоит некритичной красной пробы и фолбэка на explore-шлюз
(который с task_105 снова находит все восемь пулов), не доступности.
