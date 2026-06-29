# План: фронтенд для StableLPManager (`stablelp-ui`, отдельный репозиторий)

## Context

`StableLPManager` — завершённый, протестированный продукт в `uniswap-smart-wallet`
(factory-клон, NFT-owned, V4 LP-менеджер для набора hookless stable-пулов; смержен в `master`).
UI нет — репозиторий чисто Solidity/Foundry. Нужен dApp полного цикла: создать менеджер →
депозит стейблов → allocate в пулы → мониторинг портфеля (live-цены и fee через UniLens) →
withdraw / reinvest / claimFees, плюс делегирование операторам (бот).

Read-слой уже frontend-friendly (`UniLens` — stateless-агрегатор, весь портфель одним вызовом),
деплой через `StableLPFactory`, ABI компилируются в `out/`.

### Подтверждённые решения

| Ось | Решение |
|---|---|
| Размещение | **Отдельный репо `/home/devops/codex-work/ev2/stablelp-ui/`** (сиблинг uniswap-smart-wallet) — Foundry-репо остаётся Solidity-only (без node_modules, без правок `forge fmt --check`/`AGENTS.md`). Этот план переносится в `stablelp-ui/docs/PLAN.md`. |
| Стек | **viem + wagmi + Next.js (App Router) + TypeScript**. |
| Объём v1 | **Полный manage UI**. |
| Сети | **Unichain** (тест — **Unichain Sepolia**), **Ethereum**; позже **Arbitrum**, **Base**. |
| Кошелёк | **Только injected** (MetaMask/EIP-1193) в v1; **WalletConnect отложен**. |
| Аудитория/UX | **Retail-friendly по умолчанию** + переключаемый **Advanced-режим** (см. ниже). |
| Навигация | **Multi-manager hub**: главная = список менеджеров юзера с агрегатами → клик → страница менеджера. |
| Тема | **Dark DeFi terminal** (тёмная, плотные таблицы, monospace-цифры, акцент на P&L/fees). |
| Устройство | **Responsive** (десктоп + мобайл равноприоритетно). |

### Два режима (app-level toggle, не per-form)

Глобальный переключатель **Retail ⇄ Advanced** (в шапке, persisted в localStorage; URL-флаг `?mode=advanced`
для шаринга). Не отдельные приложения — одни и те же контракт-вызовы, разная глубина UI.

- **Retail (default):** dark-terminal эстетика, ведомые формы, спрятанная V4-механика — никаких сырых
  тиков/`sqrtPriceLimit`/`minLiquidity` в основном потоке; пресеты пулов; агрегированные карточки.
- **Advanced — максимум информативности и полный апдейт состояния:**
  - **Просмотр:** на каждую позицию — полный `PoolKey` (currency0/1, fee, tickSpacing, hooks), `poolId`,
    `salt`, tickLower/tickUpper, raw `liquidity`, `sqrtPriceX96`/tick, principal amount0/1 и fees0/1
    (raw + human), `openedAt`; на пул — live `sqrtPrice`/tick/`getLiquidity`, feeGrowth, диапазон позиции
    относительно текущего тика (in/out of range). По менеджеру — `managedStables[]`+`idleBalances[]`,
    `protocolFeeBps`/`treasury`, ERC-6909 protocol-fee claims (через `FeeRedeemer.claimable`).
  - **Апдейт:** прямое редактирование сырых структур — `AllocLeg[]` (вкл. pre-swap `swapAmountIn`/
    `swapPriceLimit`, `amount{0,1}Desired`, `minLiquidity`), `WithdrawToParams` (ручные `pulls`+`swaps`,
    exactOut), `reinvest(AllocLeg)`, `claimFees(salt)` по конкретному salt; **calldata-preview** энкодинга
    перед отправкой; `executeEncodedTxBatch` (escape hatch) как raw-консоль; ручной `setOperator`.
  - **Источник данных Advanced:** UniLens + прямые `StateView`/`StateLibrary` чтения пула (feeGrowth, tick),
    логи операций (`Allocated`/`WithdrawnTo`/`Reinvested`/`ProtocolFeeTaken`/`PositionOpened/Closed/Decreased`/
    `FeesCollected`) лентой по менеджеру.

## Data-слой (бесплатный, по выбранным сетям)

**Pool discovery** (найти hookless stable-пулы: PoolKey, poolId, sqrtPriceX96/tick, liquidity):
- Мейннеты (Ethereum, Unichain; позже Arbitrum, Base) — **официальный Uniswap V4 subgraph**
  на The Graph, **free 100K запросов/мес**. Фильтр `hooks == 0x0` + стейбл-пары. Unichain ID:
  `EoCvJ5tyMLMJcTnLQwWpjAtPdn74PcrZgzfcT5bYxNBH`, Ethereum: `6XvRX3WHSvzBVTiPdF66XSBVbxWuHqijWANbjJxRDyzr`
  (Base/Arbitrum — через The Graph Explorer).
- **Unichain Sepolia (пробел — decentralized network не индексит тестнеты):** индекс `Initialize`-логов
  PoolManager через **Ponder** (self-host, free) + гидрация состояния через **`StateView`** (v4-periphery:
  `getSlot0`/`getLiquidity` по известному poolId). Альтернатива — self-host v4-subgraph в Studio / Goldsky free.

**Индексация менеджеров** (`StableLPManagerCreated` → список инстансов юзера):
- **Ponder** — один self-hosted инстанс, multichain-конфиг покрывает все 5 сетей **включая Unichain Sepolia**
  (chain-agnostic, любой RPC; HyperSync как источник для быстрого backfill). Это единственный инструмент,
  одинаково покрывающий мейннеты + тестнет.
- **Fallback:** paginated `eth_getLogs` по `StableLPManagerCreated` (учитывать лимиты диапазона free-RPC:
  ~5–10K блоков; для широкого backfill пагинировать).

**Quote/routing для свопов внутри allocate/withdraw:** опционально Uniswap Trading API (free key,
`x-api-key`) — для расчёта pre-swap; не для энумерации пулов.

## Контрактный интерфейс (что потребляет фронт)

Источник: `uniswap-smart-wallet/src/`. Vendored ABI: `StableLPManager`, `StableLPFactory`, `UniLens`,
`FeeRedeemer`, `WalletPositionDescriptor`.

- **Read (через `UniLens`):** `managerInfo(addr)→ManagerView` (owner, protocolFeeBps, treasury,
  managedStables[], idleBalances[], pools[]); `positions(addr)→PositionView[]` (на позицию: salt, key,
  ticks, liquidity, openedAt, sqrtPriceX96, amount0/1 principal@live, fees0/1); `position(addr,salt)`.
  С менеджера напрямую: `ownerOf(1)`, `operators(addr)`, `tokenURI(1)`.
- **Write — `onlyOwnerNFT`:** `withdrawTo(WithdrawToParams)`, `setOperator`, `setPositionDescriptor`,
  `executeEncodedTxBatch` (escape hatch). **`onlyAuthorized` (owner|operator):** `allocate(AllocLeg[])`,
  `allocateFrom(stable,amount,AllocLeg[])`, `reinvest(AllocLeg)`, `claimFees(salt)`.
- **Депозит:** обычный `IERC20.transfer(manager, amount)` (+approve где нужно) — wallet-функции нет.
- **Деплой:** `StableLPFactory.predictManagerAddress(owner,nonce)` (превью адреса) →
  `createManager(InitParams{owner,PoolConfig[]})` → событие `StableLPManagerCreated(manager,owner,nonce)`.
- **Энкодинг-структуры** (точные поля — из ABI): `AllocLeg{poolId, zeroForOne, swapAmountIn,
  swapPriceLimit, amount0Desired, amount1Desired, minLiquidity}`; `WithdrawToParams{recipient,
  requestedStable, amount, WithdrawStep[] pulls, WithdrawSwap[] swaps, reinvestRemainder}`.

## Архитектура `stablelp-ui`

```
stablelp-ui/
  abi/                       # vendored JSON ABI (5 контрактов) + viem-типы
  config/
    chains.ts                # wagmi chains: Unichain, Unichain Sepolia, Ethereum (+Arbitrum/Base позже)
    deployments.json         # per-chainId: factory, lens, feeRedeemer, descriptor (выход деплоя!)
    subgraphs.ts             # V4 subgraph endpoints + IDs per chain
  scripts/sync-abi.ts        # копирует нужные ../uniswap-smart-wallet/out/<C>.sol/<C>.json → abi/
  indexer/                   # Ponder: StableLPManagerCreated (5 сетей) [+ Initialize для Sepolia pools]
  src/
    lib/
      wagmi.ts               # createConfig, injected-коннектор (без WalletConnect в v1)
      contracts.ts           # typed адреса+abi на chain
      data/
        pools.ts             # pool discovery: subgraph (мейннеты) | Ponder+StateView (Sepolia)
        managers.ts          # список менеджеров: Ponder | fallback getLogs
      planner/
        allocate.ts          # AllocLeg[] из user-сумм: amountXDesired + minLiquidity (slippage)
        withdraw.ts          # WithdrawToParams: pulls + swaps (v1 — упрощённый режим)
      format.ts              # decimals, USD, sqrtPriceX96 → human price
    hooks/
      useManagers / useManagerInfo / usePortfolio
      useCreateManager / useAllocate / useWithdraw / useReinvest / useClaimFees / useOperators
    app/
      page.tsx               # HUB: менеджеры юзера + агрегаты (TVL, fees), "+ Create"
      create/page.tsx        # выбор пулов (retail: пресеты) → InitParams → predict → createManager
      manager/[chain]/[address]/
        page.tsx             # портфель (UniLens), idle-балансы, fees, NFT-карточка (tokenURI)
        deposit / allocate / withdraw / operators   # формы; "Advanced"-тоггл для сырых параметров
    mode/                    # ModeProvider (Retail⇄Advanced), persisted + ?mode=advanced
    components/advanced/     # raw position/pool inspectors, AllocLeg/WithdrawToParams редакторы,
                             #   calldata-preview, executeEncodedTxBatch raw-консоль, events-лента
    theme/                   # dark terminal: токены цвета, monospace-числа, shadcn/ui (dark)
```

### Стратегия ABI/адресов
- **ABI** vendored через `scripts/sync-abi.ts` (коммитятся; фронт собирается без Foundry-репо).
- **Адреса:** ⚠️ `script/chain_params.json` даёт только `poolManager`+`initialOwner`, **не** factory/lens/treasury/descriptor —
  это выход деплоя (`broadcast/`). Фронт держит свой `config/deployments.json`, заполняемый после деплоя
  инфраструктуры на каждую сеть. Сеть без записи в `deployments.json` гейтится в UI как «не развёрнуто».

### Самые сложные части (заложить время)
1. **withdraw planner** — `WithdrawToParams` требует собрать `pulls` (позиции+liquidity) и `swaps` (конверсия в
   `requestedStable`, exactOut). v1: простой режим «снять из одного пула, без свопа, когда requestedStable уже в паре»;
   multi-pool маршрутизация — отдельным шагом.
2. **allocate planner** — `amountXDesired` + `minLiquidity` из введённых сумм; опц. pre-swap. Использовать
   логику v4-periphery `LiquidityAmounts` на клиенте.
3. **Sepolia pool discovery** — нет subgraph; Ponder(`Initialize`)+`StateView`.

## Этапы реализации

0. **Создать репо** `/home/devops/codex-work/ev2/stablelp-ui/`, `git init`, перенести этот план в
   `docs/PLAN.md` (источник истины для реализации).
1. **Скаффолд** `stablelp-ui`: Next.js (App Router, TS) + wagmi/viem + injected-коннектор; dark-terminal тема
   (shadcn/ui dark, monospace-числа); `chains.ts` (Unichain, Unichain Sepolia, Ethereum); `deployments.json`
   для первого тест-чейна (Unichain Sepolia).
2. **Sync ABI**: `scripts/sync-abi.ts`, vendored `abi/`.
3. **Read-слой + HUB**: `useManagers` (Ponder/getLogs) → главная со списком менеджеров и агрегатами;
   `useManagerInfo`/`usePortfolio` (UniLens) → страница менеджера: портфель, idle, fees, NFT-карточка.
4. **Create-flow**: выбор пулов (retail-пресеты hookless stable-пар через pool discovery) → `predict` → `createManager`.
5. **Депозит**: ERC-20 approve+transfer на адрес менеджера.
6. **allocate / allocateFrom**: формы + `planner/allocate.ts` (сырьё под «Advanced»).
7. **withdrawTo**: planner (v1-упрощённый) + форма.
8. **reinvest / claimFees / операторы**: формы (operator-доступные ops — лента для бота).
9. **Ponder-индексер**: multichain-конфиг (5 сетей вкл. Sepolia); подключить как источник для `useManagers`.
10. **Advanced-режим**: `ModeProvider` + глобальный тоггл; raw-инспекторы позиций/пулов (полный PoolKey/poolId/
    тики/feeGrowth/range через UniLens+StateView); редакторы `AllocLeg[]`/`WithdrawToParams` с calldata-preview;
    `executeEncodedTxBatch` raw-консоль; events-лента операций по менеджеру.
11. **Responsive-полировка** + гейтинг сетей по `deployments.json`; задел под Arbitrum/Base.

## Verification

- `pnpm dev` + injected-кошелёк → read-слой на тестовом менеджере (адрес из локального anvil-деплоя контракт-репо
  или Unichain Sepolia): `useManagerInfo`/`usePortfolio` рисуют существующий менеджер.
- **E2E (anvil/форк):** `forge script` в контракт-репо деплоит factory+impl+lens → адреса в `deployments.json` →
  через UI: createManager → депозит → allocate → портфель обновился (UniLens) → claimFees → withdrawTo;
  сверить с событиями менеджера и Ponder-индексом.
- **Юнит-тесты planner'ов** (allocate/withdraw энкодинг) против известных `AllocLeg`/`WithdrawToParams` —
  байт-в-байт со структурой, ожидаемой тестами контракта (`test/StableLP*.t.sol`).
- **Advanced-режим:** тоггл переключает обе поверхности на одном менеджере; raw-инспектор показывает
  полный PoolKey/poolId/тики/feeGrowth/range, совпадающие с on-chain (`StateView`/UniLens); calldata-preview
  для `AllocLeg`/`WithdrawToParams` совпадает с тем, что реально уходит в TX и проходит на контракте.
- `pnpm tsc --noEmit` зелёный; ABI типизированы через viem.
- Pool discovery: проверить subgraph-запрос на Unichain мейннете (free key) и Ponder+StateView на Sepolia.

## Открытые вопросы (по ходу)
- The Graph free API-key (Subgraph Studio) и RPC-провайдеры (env) для каждой сети.
- Хостинг Ponder-индексера (self-host) — где крутить для v1 (локально/в облаке).
- Retail-пресеты пулов: ручной кураторский список hookless stable-пар на старте vs полностью динамический discovery.

## Backlog (UX)

### B1 — Переключатель режима: сегмент-контрол вместо одиночной пилюли ✅ в работе
**Проблема:** контрол режима (`Retail ⇄ Advanced`) — одиночная пилюля справа в табах
(`src/components/ManagerNav.tsx`). Стоит «в стороне», а одна надпись не передаёт on/off-состояние:
непонятно, включён ли advanced.
**Решение (выбрано):** двухсегментный контрол `Lite | Advanced` на том же месте в навбаре; активный
сегмент залит `accent` → состояние очевидно. Надпись «Retail» → **«Lite»** (понятнее криптоюзеру);
внутренний ключ режима остаётся `retail|advanced` (localStorage `stablelp.uiMode`, `?mode=` —
без изменений). Реализация: `src/components/ModeSwitch.tsx` (переиспользуемый), клик по сегменту →
`setMode(...)` напрямую. Токены: активный `bg-accent-soft/text-accent/border-accent-line`,
неактивный `text-tx2`; контейнер `rounded-[9px] border-line2 bg-s2` (метрики как у старой пилюли).

### B2 — AI-планировщik пути allocate/withdraw (стаб «coming soon») ✅ стаб сделан
**Проблема:** Allocate/Withdraw очень вариативны — отчёт `tasks/ui-mode-test-report.ru.md` фиксирует
5 режимов allocate (A1–A5) и 10 withdraw (W1–W10). Оптимальный путь зависит от размера и состава
idle и от открытых позиций; пользователь не всегда выберет оптимально.
**Решение (выбрано, пока без логики):** компактный чип `✨ Optimize · Soon` в зоне действий —
на Allocate в ряду «From» (справа, напротив `All idle / USDC / USDT0`), на Withdraw — рядом с
получателем/суммой. Клик → поповер-тизер (читает idle размер+состав+позиции → советует пулы,
swap/без, open/top-up, одна/несколько TX), заканчивается «Coming soon». Переиспользуемый
`src/components/ai/OptimizeChip.tsx` с `context: "allocate" | "withdraw"`. Это будущий якорь для
реального планировщика поверх `lib/planner/{allocate,withdraw}.ts`. Статус: **UI-стаб реализован**
(чип + поповер-тизер «Coming soon»; логики нет). На Allocate — в ряду «From» (`ml-auto`), на
Withdraw — в шапке формы справа.
