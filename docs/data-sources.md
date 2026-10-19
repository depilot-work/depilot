# Откуда unisafe берёт on-chain данные

Карта источников по двум видам данных — **менеджер и его позиции** (включая доходность) и
**статистика пулов Uniswap v4** — с приоритетом фолбэков и условиями перехода. Сверено по коду
2026-09-17; где проза и код разойдутся — прав код, ссылки `file:line` ниже.

Условные цвета на схемах: синее — чтение цепочки через RPC, фиолетовое — The Graph, зелёное —
внешний HTTP-сервис, оранжевое — наш индекс, серый пунктир — состояние «ничего не получили».
Номер на стрелке — приоритет; подпись на пунктирной стрелке — условие перехода к следующему.

## 1. Менеджер и позиции

```mermaid
flowchart LR
  classDef chain fill:#e8f4ff,stroke:#2b6cb0
  classDef idx fill:#fff4e0,stroke:#c05621
  classDef ext fill:#eefbe8,stroke:#2f855a
  classDef fail fill:#f3f3f3,stroke:#888,stroke-dasharray:3 3

  subgraph Q1["Конфиг менеджера + idle-балансы"]
    C0(["useManagerInfo"]) -->|1| LENS_CFG["UniLens.managerConfig<br/>(owner, fee, treasury, oracle,<br/>managed/extra idle, pools + sqrtPrice/liquidity)"]:::chain
    LENS_CFG -.->|"2: lens нет / ошибка"| DIRECT["прямые чтения контракта<br/>ownerOf, managedStables(i), pools(i),<br/>ERC20.balanceOf, native balance"]:::chain
  end

  subgraph Q2["Позиции + несобранные комиссии"]
    P0(["usePortfolio / MCP list_positions / insight"]) -->|"1 (единственный)"| LENS_POS["UniLens.positions(manager)<br/>salt, key, ticks, liquidity,<br/>amount0/1, fees0/1, sqrtPriceX96"]:::chain
    LENS_POS -.->|нет ответа| NOPOS["позиции undefined →<br/>TVL = только idle"]:::fail
  end

  subgraph Q3["История позиции: lifetime fees, entry-корзина, события → IL, realised yield"]
    H0(["/api/managers/{c}/{m}/history"]) -->|1| INS["lp-insight (каскад)"]
    INS -->|1a| IDX["Индекс: Substreams → Postgres<br/>chains 1 (eth), 130 (uni, с блока 58.125M)<br/>события delta/fees/reinvest/recenter/operators<br/>❗ entry-корзину не даёт → IL нет"]:::idx
    IDX -.->|"нет схемы / lag > 600 с /<br/>менеджер не в manager_deployed"| ORC["Envelop oracle API (api.envelop.is, grabber)<br/>4 мейннета; entry_amount0/1, lifetime_fees, events<br/>time только на 1 и 42161"]:::ext
    ORC -.->|"5xx / timeout (transient)<br/>400/404 = детерминированный «нет»"| SCAN["eth_getLogs с блока фабрики<br/>(RPC, chunks 10k, ≤200)"]:::chain
    INS -.->|"insight недоступен<br/>(fetch/non-2xx/8 с)"| ORC2["напрямую Envelop oracle"]:::ext
    ORC2 -.->|ошибка| LG["lastGood in-process, stale:true"]:::fail
    LG -.->|нет| UNS["source: unsupported →<br/>карточка «—», Earned = только uncollected"]:::fail
    UNS -.->|"кнопка «Load history»<br/>(вручную)"| BSCAN["браузерный log-scan через /api/rpc<br/>+ ≤25 getTransaction для entry"]:::chain
  end

  subgraph Q4["Доходность"]
    A0(["APR позиции"]) -->|"= APR её пула<br/>(см. схему 2)"| POOLAPR[/"pool APR 24h"/]
    A1(["Avg APR менеджера"]) -->|"средневзвешенное по $-стоимости<br/>позиций; нет цен → undefined"| POOLAPR
    A2(["Earned / realised yield менеджера"]) --> LENS_POS
    A2 --> H0
    A2 -.->|"% годовых только для позиций<br/>с entry (оракул/скан), индекс не даёт"| NOTE1["иначе только $ uncollected"]:::fail
  end

  subgraph Q5["USD-цена токена (для TVL и весов)"]
    U0(["usePricesUsd"]) -->|1| GWP["/api/prices ← Explore gateway<br/>ExploreStats price.value<br/>(unstable_cache 1 ч + Cushion lastGood)"]:::ext
    GWP -.->|"нет в карте"| STB["$1 для стейблов<br/>из config/stablecoins"]
    STB -.->|"нет"| SPOT["спот пула через другую ногу<br/>(sqrtPriceX96 из UniLens)"]:::chain
    SPOT -.->|"нет"| UNP["unpriced[] → «≥ $X», не $0"]:::fail
  end
```

Где это в коде:

| Узел | Код |
|---|---|
| конфиг: lens → прямые чтения | `src/hooks/useManagerInfo.ts:40-105` (переключение на `:50`) |
| позиции — только lens | `src/hooks/usePortfolio.ts:20-38`; MCP `mcp/reads.ts:24-33`; insight `insight/service/lens.ts:39-47` |
| маршрут истории и его фолбэки | `src/app/api/managers/[chainId]/[manager]/history/route.ts:59-143` |
| каскад insight | `insight/sources/cascade.ts`; отказы индекса `insight/sources/graphHistory.ts:76-135`; оракул `src/lib/data/positionHistoryOracle.ts:95-101`; скан `insight/sources/chainHistory.ts` |
| индекс: схемы по сетям | `insight/config.ts:17-22` (в проде `INSIGHT_SCHEMAS=1:eth,130:uni`, `tasks/task_090_insight_schemas_replace.md`) |
| lag-бюджет индекса | `insight/config.ts:75,123-134`, `insight/lag.ts` |
| индекс не даёт entry | `insight/sources/graphHistory.ts:208-212` |
| ручной скан в браузере | `src/hooks/usePositionHistory.ts:83-88`, `src/lib/data/positionHistory.ts:124-238` |
| Avg APR менеджера | `src/hooks/useAvgApr.ts:34-75` |
| realised yield | `src/lib/realisedYield.ts:121-189`, `src/hooks/useRealisedYield.ts` |
| USD-цена: gateway → $1 → спот → unpriced | `src/hooks/usePricesUsd.ts:10-49`, `src/lib/valuation.ts:11-23,83-110`, `src/app/api/prices/[chainId]/route.ts` |

## 2. Статистика пулов Uniswap v4

```mermaid
flowchart LR
  classDef chain fill:#e8f4ff,stroke:#2b6cb0
  classDef graphq fill:#f0e8ff,stroke:#6b46c1
  classDef ext fill:#eefbe8,stroke:#2f855a
  classDef fail fill:#f3f3f3,stroke:#888,stroke-dasharray:3 3

  subgraph L["Список пулов (stable / volatile), TVL, APR в списке — /api/pools/{chain}"]
    D0(["discoverPools"]) -->|1| SG["The Graph V4-сабграф<br/>pools(first 200, hooks=0, feeTier ≤ 100000, TVL до 1e10)<br/>TVL = количества токенов × наша карта цен (/api/prices), пол 1k по ней (task_126)<br/>без цены / количество ниже 0 → discovery.tvl.rejected<br/>отрицательные, известные шлюзу → строка шлюза<br/>+ poolDayData(14) вторым запросом для ≤ 50 строк<br/>таймаут 5 с на запрос, ключ сверяется по poolId<br/>fee > 10 % отбрасывается на всех путях (MAX_LP_FEE, task_119)<br/>_meta.block.timestamp → indexedAt: возраст данных, не снимка (task_121)"]:::graphq
    SG -.->|"throw / 0 пулов"| GW1["Explore gateway ExploreStats<br/>TVL, volume1Day, feeTier (эффективная!),<br/>цены токенов; ключ подбирается по хэшу"]:::ext
    GW1 -.->|"0 v4-пулов (Base)"| GW2["Explore gateway GraphQL topV4Pools<br/>только TVL + токены, без APR"]:::ext
    GW2 -.->|"всё пусто / ошибка"| CUSH["Cushion lastGood<br/>(память + SNAPSHOT_DIR) → stale:true"]:::fail
    CUSH -.->|нет| EMPTY["source: empty / none →<br/>«Coming soon» / NoPoolsFound (tried[])"]:::fail
  end

  subgraph A["APR пула 24 ч (headline) — /api/pool/{chain}/{poolId}"]
    A0(["resolvePoolApr"]) -->|1| SGD["сабграф pool.poolDayData<br/>последний полный день: fees/TVL×365"]:::graphq
    SGD -.->|"null / ошибка / TVL=0"| GWA["gateway: volume1Day × effFee / TVL × 365<br/>(unstable_cache 1 ч)"]:::ext
    GWA -.->|"не gateway-сеть / ошибка"| DASH1["«APR —»"]:::fail
  end

  subgraph F["Средняя APR / история комиссий 14 дней"]
    F0(["PoolFeesPanel"]) -->|"1 (единственный)"| SGF["сабграф poolDayData(14)<br/>mean(feesUSD/TVL)×365"]:::graphq
    SGF -.->|"нет id сети"| NS["no-source: «не индексируется»"]:::fail
    SGF -.->|"ошибка"| SE["source-error: «индекс не отвечает»<br/>(PartialPoolCard с gateway-APR)"]:::fail
  end

  subgraph S["Спот-цена и ликвидность пула (allocate, range)"]
    S0(["usePoolSlot0 / usePoolsLiquidity"]) -->|1| SV["StateView.getSlot0 / getLiquidity<br/>через /api/rpc/{chain}"]:::chain
    SV -.->|"StateView нет (1301) / нет ответа"| LP["UniLens PoolInfo.sqrtPriceX96 / liquidity<br/>из managerConfig"]:::chain
    LP -.->|нет| Z["0n → «—», без маркера"]:::fail
  end

  subgraph V["Объём"]
    V0(["Volume"]) --> SGV["сабграф: volumeUSD (all) + по дням"]:::graphq
    V0 -.->|"24 ч отдельно нигде не показывается;<br/>gateway volume1Day идёт только в APR"| NV["фолбэка нет"]:::fail
  end
```

Где это в коде:

| Узел | Код |
|---|---|
| порядок discovery | `src/lib/data/discover.ts:82-147`; сабграф `src/lib/data/pools.ts:236-442`; ExploreStats `src/lib/data/exploreGateway.ts:46-143`; topV4Pools `:248-324` |
| эффективная fee и подбор ключа | `src/lib/data/poolKey.ts` (`resolvePoolKeyParams`, `poolIdMatches`); `config/subgraphs.ts:29-31` (Arbitrum тоже отдаёт эффективную) |
| маршрут `/api/pools`, пустое не кэшируется, Cushion | `src/app/api/pools/[chainId]/route.ts:50-127`; `src/lib/server/cushion.ts` |
| APR 24 ч | `src/lib/data/poolApr.ts:34-64`; формула `src/lib/valuation.ts:127-149`; маршрут `src/app/api/pool/[chainId]/[poolId]/route.ts:62-80` |
| история комиссий и её состояния | `src/lib/charts/poolFees.ts:100-125`, `src/components/manager/PoolFeesPanel.tsx:23-30`; страница пула `src/lib/data/poolView.ts:57-141` |
| спот-цена | `src/hooks/usePoolSlot0.ts`, `src/hooks/usePoolsLiquidity.ts`; фолбэк на lens `src/app/manager/[chainId]/[address]/allocate/page.tsx:84-94` |
| сети источников | `config/discovery.ts:15,34-39` (gateway), `config/subgraphs.ts:9-38` (The Graph), `config/deployments.json` (lens, stateView) |
| TVL витрины (task_126) | оценка `src/lib/data/tvlSanity.ts`; окно и отсев `src/lib/data/pools.ts` (`fetchHooklessPoolsIndexed`); добор отрицательных и лог `src/lib/data/discover.ts` (`negativeTvlBackfill`, `logTvlRejected`); карта цен `src/lib/server/tokenPrices.ts` |

### TVL на витрине — наш, а не сабграфа (task_126)

`totalValueLockedUSD` сабграфа — мнение индекса, а не факт: он оценивает токен по первому попавшемуся
пулу, каким бы тонким тот ни был (USDC/1xUSDC на Ethereum — «$1 000 049 998» при $1 объёма за жизнь,
USDC/RYY на Base — «$3.19B»), и держит отрицательные балансы (USDT/USDS на Ethereum — −51.5T USDT).
Поэтому витрина по сабграфу:

1. берёт окно в 200 строк (порядок — по числу сабграфа, другого он не даёт; комиссия > 10 % отсечена
   прямо в `where`, чтобы ловушки не занимали окно);
2. считает TVL каждой строки сама: `totalValueLockedToken0/1` × цена из той же часовой карты, что
   отдаёт `/api/prices/{chain}` (нативный ETH — по WETH сети, стейбл из allowlist без цены — $1, как
   в `usePricesUsd`); пол $1k, сортировка и обрезка до 50 — по этому числу;
3. строку, где у токена нет цены (`unpriced`) или количество < 0 (`negative`), не показывает — ни
   «$0», ни числом сабграфа — и пишет `discovery.tvl.rejected` с причиной, счётчиками и первыми
   десятью пулами;
4. пулы шлюза, которые сабграф держит с отрицательным балансом (в окне или ниже него — их ищем по
   id), добирает строкой шлюза: его TVL, ключ сверен по poolId. На Ethereum это USDT/USDS 5,
   USDC/USDT 10/8/7, DAI/USDT 68, ETH/USDC 500, ETH/USDT 500. Шлюз ждём не дольше 3 с сверх запроса
   сабграфа; не ответил — витрина без добора и `discovery.tvl.backfill.failed`.

**Цена решения.** Настоящий пул с токеном, которого нет в карте цен (agETH, GOLDX, liquidETH на
Ethereum, cbBTC на Arbitrum), с витрины уходит: продукт и так не оценил бы позицию в нём — «нет цены =
нет числа, не ноль» (task_041/078). На Ethereum это 1–2 строки из 50.

## 3. Что есть в какой сети

| | 1 Ethereum | 130 Unichain | 8453 Base | 42161 Arbitrum | 1301 Unichain Sepolia |
|---|---|---|---|---|---|
| RPC (один upstream; по 429 — опциональный `<VAR>_FALLBACK`, task_176; браузер через `/api/rpc/{chain}`) | `MAINNET_RPC_URL` | `UNICHAIN_RPC_URL` | `BASE_RPC_URL` | `ARBITRUM_RPC_URL` | `UNICHAIN_SEPOLIA_RPC_URL` |
| UniLens | ✅ | ✅ | ✅ | ✅ | ✅ |
| StateView | ✅ | ✅ | ✅ | ✅ | ❌ (0x0) |
| Сабграф The Graph | ✅ `DiYP…` | ✅ `EoCv…` (нестабилен) | ✅ `Gqm2…` | ✅ `EpEZ…` (эффективная fee) | ❌ |
| Explore gateway (пулы, цены, APR) | ✅ | ✅ | ✅ (часто 0 v4 → topV4Pools) | ✅ | ❌ |
| Индекс lp-insight (Substreams) | ✅ `eth`, с блока фабрики | ✅ `uni`, с 58 125 000 | ❌ (выключен в проде) | ❌ (устаревший бэкфилл, выключен) | ❌ |
| Envelop oracle API (история) | ✅ + `time` | ✅ | ✅ | ✅ + `time` | ❌ (400) |
| Пробы `/api/health` | rpc, subgraph, discovery ×2, prices | то же | то же | то же | только `rpc:1301` |

Источники таблицы: `config/chains.ts:34,43-49`, `config/deployments.json`, `config/subgraphs.ts`,
`config/discovery.ts`, `insight/config.ts:17-22` + `tasks/task_090_insight_schemas_replace.md`,
`src/lib/data/positionHistoryOracle.ts:27,95-100`, `src/lib/server/health.ts`.

## 4. Что видно только на схеме целиком

1. **Позиции и несобранные комиссии — один источник без фолбэка** (UniLens по RPC). Упал RPC сети —
   позиций нет, и никакой кэш не подстрахует; TVL менеджера становится «только idle».
2. **IL и «% годовых» зависят от entry-корзины, которую даёт только оракул или скан** — индекс её не
   производит. На 1 и 130 индекс первый в каскаде, поэтому IL там появляется только когда индекс
   *отказал* (нет схемы, lag, менеджер старше индекса) или пользователь нажал «Load history».
3. **Средняя APR и история комиссий — только сабграф**, самый ненадёжный из источников (Unichain
   мигает, mainnet периодически не отвечает). Gateway закрывает только 24-часовую цифру, и та
   считается по эффективной комиссии.
