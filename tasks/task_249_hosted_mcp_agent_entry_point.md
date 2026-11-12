# task_249 — облачный MCP как полная точка входа для сторонних агентов (создание менеджера за USDC, Сторож, действия владельца)

**Статус:** решения приняты 2026-11-12; этап 1 сделан (`task/249-stage1`, в master); этап 2 сделан на ветке `task/249-stage2` (не смержен, не задеплоен).

## Требование владельца (2026-11-12)

> Серверный MCP должен быть полноценной точкой входа для других агентов. Если агент под управлением пользователя
> нашёл облачный MCP и захотел создать себе менеджера — облачный MCP должен дать такую возможность. Фабрика
> позволяет создавать менеджера для третьего адреса. Подумать над аутентификацией и оплатой: реальная стоимость
> газа + 50 %. Сторонний агент должен иметь возможность получить все услуги, которые есть у нас.

## Что есть сейчас

* `envelop-lp-insight` 0.6.0 (`https://unisafe.envelop.is/mcp`, в MCP Registry) — 6 инструментов только на чтение:
  `get_position_history`, `list_managers`, `list_operators`, `rank_pools`, `suggest_move`, `get_prices`. Обещание
  в описании пакета и Registry: «Holds no keys and signs nothing».
* Сторож (task_232–241, 247) — только REST `/v2/watch/*`, оплата x402 на REST. Агент через MCP о нём не знает,
  хотя режим `agent` ждёт именно агента.
* Фабрика `uniswap-smart-wallet/src/LPManagerFactory.sol` permissionless: `createManager(impl, expectedOwner,
  initData)` / `createManagerNondeterministic(...)`, NFT уходит `expectedOwner`, `OwnerMismatch` если `initData`
  говорит иное. Кто угодно уже сейчас может создать менеджер на чужой адрес за свой газ.
* Исполнитель (третья ступень Think Tank, Permit2) — не построен.

## Предложение (stack-advisor, 2026-11-12; источники в его отчёте — спецификация x402 MCP transport v2,
`@x402/mcp` 2.30.0, CDP x402 docs)

### Услуги для агента

| Услуга | Инструмент(ы) | Платно | Кто подписывает |
|---|---|---|---|
| Чтение (есть) | 6 текущих | нет | — |
| **Создать менеджер** | `quote_create_manager` → `create_manager(quoteId)` | газ + 50 %, не ниже минимума | наш релейер (газ), агент — платёж EIP-3009 |
| Сторож | `watch_terms`, `watch_prepare` (typed data) → `watch_subscribe(signature)`, `watch_status`, `watch_cancel` | 2 USDC / 30 дн. (как в UI) | владелец — EIP-712 `Watch`, агент — платёж |
| Стратегии Think Tank | `list_strategies`, `get_strategy` | нет | — |
| Действия владельца (setOperator, депозит, вывод, оракул, bind) | `prepare_*` → unsigned `{chainId,to,data,value}` + `eth_call`-симуляция / typed data | нет | агент сам, своим кошельком |
| Операторские действия | — (остаются в локальном `envelop-mcp-lp` с ключом оператора) | — | оператор |

### Оплата внутри MCP

* Основной путь — **x402 MCP transport**: оплата в `_meta["x402/payment"]` вызова `tools/call`, без неё — `isError`
  с `PaymentRequired` в `structuredContent`; после — `_meta["x402/payment-response"]`. Пакет `@x402/mcp@2.30.0`
  (та же версия, что `@x402/core/evm`, совместим с SDK 1.32.1). `paymentFlow: "upfront"` — settle **до**
  действия, как у Сторожа. Цена `create_manager` зависит от котировки, поэтому тонкая своя обвязка на экспортах
  `@x402/mcp` и нашей логике из `watch/payment.ts` (с проверкой авторизации из task_247).
* **Запасной путь обязателен:** Claude и Cursor `_meta`-оплату сами не шлют. В `PaymentRequired` отдавать
  `payUrl` — REST `POST /v2/agent/create/{quoteId}` с обычным HTTP-402 (как `/v2/watch`); кошельки-MCP умеют
  платить по 402. Статус — бесплатный `get_operation(quoteId)`.
* Клиент `@x402/mcp` по умолчанию не платит больше **$1** за вызов: цену писать в описании инструмента и в
  котировке; создание на Ethereum mainnet может выйти дороже.

### Аутентификация

* Платёж EIP-3009 доказывает только плательщика и не покрывает параметры вызова. Параметры фиксирует
  **котировка**: сервер сам собирает `initData` из проверенных параметров (implementation из allowlist, пулы
  ≤ MAX_POOLS, оператор, оракул), хранит `{chainId, implementation, owner, keccak(initData), amount, expiresAt}`,
  `quoteId` входит в `resource.url`. Платный вызов принимает только `quoteId`; одна котировка исполняется
  один раз, повтор возвращает статус.
* `owner` — **явный параметр**. Подставлять плательщика можно только если он EOA (пустой `getCode` или
  делегация EIP-7702 `0xef0100…`): смарт-аккаунт плательщика на Base может не существовать на Ethereum/Unichain,
  и NFT уйдёт в никуда. Итоговый owner повторяется в котировке.
* Согласие получателя не нужно — фабрика и так permissionless. Лимит частоты по payer и по owner.
* Сторож — подпись владельца EIP-712 (как сейчас, `watch/auth.ts`); платёж владение не доказывает.

### Цена «газ + 50 %»

* `eth_estimateGas` от адреса релейера на точном calldata; на Base/Unichain + L1 data fee (`viem/op-stack`);
  на Arbitrum L1 уже в оценке. Курс ETH/USD — Chainlink на сети исполнения (staleness-проверка). USDC = $1.
* Котировка фиксирует сумму в USDC, TTL 60–120 с. **Минимальная цена** (~$0.05–0.10): на L2 газ+50 % — доли
  цента, меньше накладных.
* Перед settle — повторная симуляция и пересчёт: дороже оплаченного → settle не делаем, новый `PaymentRequired`
  (денег не взяли). После settle — отправка за секунды, повтор при сбое идемпотентен по `quoteId`; ручной возврат
  только при постоянной причине (implementation снят с allowlist) — описать в условиях.
* Оплата идёт на Base/Arbitrum (CDP не работает на Ethereum и Unichain), исполнение — на любой из 4 сетей;
  писать в котировке.

### Релейер

* **Отдельный процесс со своим ключом**, insight остаётся без ключей (обещание в Registry). Insight передаёт
  только `quoteId`.
* Белый список в коде: `to == factory[chainId]`, селектор `createManagerNondeterministic`, `value == 0`,
  implementation из allowlist, потолок gasLimit. Адрес менеджера — из события, а не из предсказания CREATE2.
* Отдельный ключ (минимум — отдельный для mainnet), баланс на 10–20 созданий на сеть, алерт в WatchDog на остаток,
  пополнение и ребалансировка USDC→ETH вручную через очередь devops. Nonce — последовательная очередь на сеть.
* Альтернатива — CDP Server Wallet + Policy Engine (ключ в TEE Coinbase), если подтвердится Unichain.

## Решения владельца (2026-11-12)

1. **Релейер — свой** (отдельный процесс с горячим ключом на Hetzner, через devops). Его возможности обсуждаются
   отдельно, до этапа 2.
2. **Без Ethereum mainnet на старте** (Base, Arbitrum, Unichain); минимальная цена создания — около $0.10, точное
   значение после замера газа на этапе 2.
3. **Этап 1 первым:** Сторож, стратегии и `prepare_*` в MCP — без ключей и без новой оплаты.

## Этапы

1. `prepare_*`, `list_strategies/get_strategy`, Сторож в MCP (REST-поток Сторожа переиспользуется). insight 0.7.0.
2. Котировка + `create_manager` + REST-fallback + релейер в отдельном контейнере; форк-тест на каждую сеть;
   замер газа `createManagerNondeterministic` на типичном и на 32-пульном `initData`.
3. Документация для агентов: `/agents`, скилл, описание в Registry; живой прогон сторонним агентом с x402-кошельком.

## Проверка (для каждого этапа)

* Unit: котировка (газ, L1 fee, минимум, TTL), один `quoteId` = одно создание, settle не прошёл → релейер не вызван,
  дороже оплаченного → новый 402, повтор/подделка авторизации (как task_247), owner-смарт-аккаунт отклонён.
* Форк: создание на каждой сети, адрес из события, `ownerOf(1) == owner`.
* Живой: агент на `@x402/mcp` и агент через `payUrl` создают менеджер на Base Sepolia, затем в проде на Arbitrum.

## Этап 1 — сделано (2026-11-12, ветка `task/249-stage1`)

envelop-lp-insight **0.7.0** (server.ts `VERSION`, `insight/package.json`, `insight/server.json`), 19 инструментов
(6 прежних + 13 новых). Ключей по-прежнему нет, подписи — только у владельца/отправителя.

**Новые модули** — `insight/agent/`:

| Файл | Что |
|---|---|
| `strategies.ts` | `list_strategies` (витрина через `getShelf` из `src/lib/data/thinkTank` — тот же парсер и правила свежести), `get_strategy` (запись + `strategy.json`/`STRATEGY.md` только при совпадении `hashStrategy` с sha256 витрины, иначе `rules.ok: false` без содержимого; шаблон менеджера через `getStrategyTemplate`) |
| `watch.ts` | прокси к REST Сторожа в lp-monitor (`WATCH_API_URL`, дефолт `http://lp_monitor_prod:8788`, добавлен в compose): `watch_terms`, `watch_strategy`, `watch_status`, `watch_subscribe`/`watch_cancel`/`watch_bind`; `watch_prepare` — EIP-712 typed data (`watchDomain` + типы из `src/lib/watch.ts`, `issuedAt` = сейчас, `EIP712Domain` включён для `eth_signTypedData_v4`), `signer` = `ownerOf(1)` |
| `prepare.ts` | `prepare_set_operator`, `prepare_deposit` (transfer без approve, как `useDeposit`), `prepare_withdraw` (idle через `encodeIdleWithdrawBatch` → `executeEncodedTxBatch`), `prepare_create_manager` (`createManagerNondeterministic`, `initData` из `buildInitData`; `strategy` → пулы из шаблона Think Tank, либо `product`+`pools`). Ответ `{chainId, to, data, value, description, simulation, warnings, next}`; `simulation` — `eth_call` от `from`, revert декодируется по `REVERT_ABI` + ошибки фабрики/ERC-20 |
| `tools.ts` | регистрация 13 инструментов в McpServer и REST-двойники: `GET /v2/strategies`, `GET /v2/strategies/<slug>`, `POST /v2/prepare/{set_operator,deposit,withdraw,create_manager,watch}` (тело = аргументы инструмента, та же zod-схема). REST Сторожа уже есть у монитора (`/v2/watch/*`, Traefik) — дублировать не стали |

**Оплата Сторожа в MCP (x402 MCP transport v2).** `_meta` запроса в SDK 1.32.1 доступен в обработчике
инструмента как `extra._meta` (= `request.params._meta`, `RequestMetaSchema` — `looseObject`, чужие ключи не
режутся; проверено и по исходнику, и тестом через настоящие `McpServer` + `Client` на `InMemoryTransport`).
`_meta["x402/payment"]` проверяется `parsePaymentPayload` (`@x402/core/schemas`, только v2) и уходит в REST
заголовком `PAYMENT-SIGNATURE` (`encodePaymentSignatureHeader`). 402 → `isError: true`, `structuredContent` =
PaymentRequired (из заголовка `PAYMENT-REQUIRED`, иначе тело) + `payUrl`/`payBody`/`payHow`, то же JSON-строкой в
`content[0].text` (парсится `parsePaymentRequired` — так читает клиент `@x402/mcp`). Успех с `PAYMENT-RESPONSE`
→ `_meta["x402/payment-response"]` (декодированный SettleResponse). Платёж к `watch_cancel`/`watch_bind` не
пересылается.

**`@x402/mcp` не ставили.** Нужны были только две строки-ключа; они сверены с `dist` пакета 2.30.0
(`MCP_PAYMENT_META_KEY = "x402/payment"`, `MCP_PAYMENT_RESPONSE_META_KEY = "x402/payment-response"`) и заведены
константами в `agent/watch.ts`. Без новой зависимости — без нового пункта audit-gate. Понадобится на этапе 2
(`createPaymentWrapper` для `create_manager`) — тогда ставить с точной версией.

**Скилл 4.8.0** (`references/tools.md` — строки новых инструментов и абзац «hosted никогда не подписывает, prepare_*
— для кошелька владельца»; SKILL.md — абзац про hosted; `public/skills/envelop-mcp-lp-4.8.0.zip.sha256`;
`mcp/CHANGELOG.md` — Unreleased). `insight/skill.ts` `instructions` перечисляют все группы инструментов.

**Чего нет на этапе 1:** вывод ликвидности из позиций (`withdrawTo` требует плана по живым ценам — остаётся в
приложении), оракул/фиды владельца, `/agents`-страница (этап 3), релейер и котировка (этап 2).

**Проверка:**
* vitest `insight/agent/*.test.ts` — 29 тестов: стратегии (витрина-фикстура приложения, sha256 ок/не совпал/не
  загрузился, 404), prepare_* (calldata декодируется обратно в аргументы, initData → `initialize` с owner/oracle/
  descriptor/пулами, стабильные диапазоны, revert `NotOwnerNFT`/`OwnerMismatch` по имени, отказы), Сторож
  (фейковый монитор на сокете: прокси GET, 402 → PaymentRequired + payUrl, `_meta` → `PAYMENT-SIGNATURE` и
  `PAYMENT-RESPONSE` → `_meta`, битый `_meta`, 403, недоступный монитор → 503; typed data подписывается viem-аккаунтом
  и проходит `parseWatchMessage` + `verifyTypedData` Сторожа), REST-двойники.
* `cd insight && npm run typecheck && npm run build` — зелёные (bundle 4.76 MB, secret scan clean);
  корень: `npm run lint`, `npm run typecheck`, `npm run coverage -- --testTimeout=20000` — 178 файлов / 2457 тестов
  зелёные; `cd mcp && npm run check:skill` — ok.
* Живой smoke (локально, `PORT=8799`, публичные RPC Base/Arbitrum, без индекса, `WATCH_API_URL` = прод через
  Traefik): `tools/list` = 19; `list_strategies` — 12 стратегий, свежая витрина; `get_strategy` — правила
  сверены по sha256; `watch_terms` — прод (2 USDC/30 дн., x402 на Base); `watch_strategy` — честный отказ для
  стратегии без out-of-range; `prepare_create_manager` на Base (по стратегии) и Arbitrum (явный пул) —
  `eth_call` ok, адрес из симуляции; `prepare_set_operator` на реальном менеджере Arbitrum от чужого адреса →
  `NotOwnerNFT` + предупреждение с владельцем; `watch_subscribe` со старой подписью → 400 Сторожа; битый `_meta` →
  ошибка без запроса к Сторожу. REST `GET /v2/strategies` 200, `POST /v2/prepare/set_operator` 200, кривое тело → 400.

**Перед деплоем:** выкат обоих контейнеров (insight получает `WATCH_API_URL` из compose); MCP Registry получит
0.7.0 через CI-джобу `mcp-registry`. Описание в Registry больше не «Read-only» — проверить, что обещание «No keys»
по-прежнему верно (верно).

## Этап 2 — схема релейера (владелец + stack-advisor, 2026-11-12)

Предложение владельца: маленький сервис рядом с бэкендом, который уже собирает calldata; ключ EOA генерируется
на сервере при первом старте и никуда не передаётся; адрес и баланс нативной монеты по сетям с запасом «на N
созданий» публикуются в подвале рядом с Treasury и отдаются агенту в котировке. stack-advisor: хорошо как есть,
с пятью поправками (отмечены ★).

* **Контейнер `lp_relayer_prod`** — образ insight, третий entrypoint (`node relayer.mjs`), как lp-monitor. Без
  Traefik и портов. ★ Сеть — отдельная `relayer_internal` (`internal: true`: relayer, lp-insight, lp-monitor) +
  egress-bridge для RPC/facilitator; **не** общая `hostenv_oracle`. `read_only`, `cap_drop: [ALL]`,
  `no-new-privileges`, non-root, `core: 0`, без debug/heap-эндпоинтов.
* **Ключ** — самогенерация (`generatePrivateKey`, CSPRNG) в `relayer_keys:/keys/relayer.key`, 0600, tmp+fsync+
  rename O_EXCL; в лог только адрес; никогда не в env/образ/CI. Без шифрования (пароль на том же хосте ничего не
  даёт) и без бэкапа. Один ключ на Base/Arbitrum/Unichain; для mainnet в будущем — отдельный (или CDP Server
  Wallet). ★ Потеря volume = потеря баланса **и смена опубликованного адреса** → предупреждение в compose и
  DEPLOY.md против `down -v` / `volume prune`. Ротация — только CLI через `docker exec` (новый ключ + перевод
  остатка на него), не HTTP.
* **Поток.** insight `quote_create_manager` → `POST relayer/quote` (релейер хранит котировку, пересобирает
  `initData` через `buildInitData`, считает цену и запас N) → `create_manager(quoteId, _meta payment)` или REST
  `payUrl` → insight проксирует payload → ★ **settle делает релейер** (как lp-monitor у Сторожа; оплата и есть
  аутентификация вызова): re-sim → проверка запаса → проверка авторизации EIP-3009 (task_247) → settle →
  `signCreate` → отправка → адрес менеджера из события. `GET /op/{quoteId}` — статус; повтор по `quoteId`
  идемпотентен. API релейера: `GET /status`, `POST /quote`, `POST /create/{quoteId}`, `GET /op/{quoteId}`.
* **Подпись только разрешённого** — одна функция `signCreate`: `to == factory[chainId]`, селектор
  `createManagerNondeterministic`, **`value == 0`** (функция payable и пересылает value менеджеру), impl из
  allowlist и `isImplementation` на цепочке, `initData` декодируется (owner, oracle/descriptor деплоя, пулов
  ≤ 32), потолки gasLimit и maxFeePerGas. Сырые to/data/value API не принимает.
* **Nonce** — один последовательный воркер на сеть, in-flight (nonce, hash, raw) в `/data`, после рестарта
  сначала досмотреть его; замена той же nonce с большей комиссией. Не дефолтный nonceManager viem.
* **Лимиты** — созданий в час на сеть, дневной газовый бюджет, на owner и payer в сутки, circuit breaker (3 revert
  подряд или gasUsed выше потолка → пауза сети и алерт).
* **Запас и цена.** `N = floor((balance − reserve) / cost)`, `cost = gasUsed_typ × 1.2 × maxFeePerGas + L1fee`
  (Base/Unichain — `estimateTotalFee` viem op-stack, учитывает operator fee; Arbitrum — L1 уже в estimateGas).
  ★ Котировка **отказывает** при N < 1 + резерв, и запас перепроверяется перед settle — исчерпание баланса даёт
  «временно недоступно», а не деньги без исполнения. Мощность под котировку не резервируется (иначе спам
  котировками её блокирует); газ кэшируется по (chain, product, число пулов).
* **`payTo` ≠ адрес релейера** — USDC не копится на горячем ключе; пополнение газа — вручную через devops.
* ★ **Алерт** «N < 5 на сети» шлёт lp-monitor (опрос `/status`, `alerts.ts` + гистерезис) в Envelop-WatchDog — у
  релейера нет Telegram-токена. `/healthz` релейера — в синтетику.
* **Публикация** — task_250: подвал из снимка релейера через insight `GET /v2/relayer` (CF-кэш 120 с), ноль RPC
  из браузера (урок task_235).

Проверить на этапе 2: замер `gasUsed` на 1/4/32 пулах по сетям; `estimateTotalFee` против реальных receipts;
что серверный fetch в подвале корневого layout не делает все страницы динамическими.

## Этап 2 — сделано (2026-11-12, ветка `task/249-stage2`)

envelop-lp-insight **0.8.0** (server.ts `VERSION`, `insight/package.json`, `insight/server.json`, package-lock),
23 инструмента (+4). Скилл **4.9.0**. insight по-прежнему без ключей: ключ — только у нового контейнера
`lp_relayer_prod`.

### Замер газа `createManagerNondeterministic` (2026-11-12, v2.2.0, `eth_estimateGas`)

`insight/relayer/measure.ts` (перезапуск: `npx tsx --tsconfig insight/tsconfig.json insight/relayer/measure.ts`,
RPC из `BASE_RPC_URL`/`ARBITRUM_RPC_URL`/`UNICHAIN_RPC_URL`, без них — публичные). Пулам не нужно существовать в
PoolManager (`initialize` хранит ключи и объединение валют, состояние пула не читает), поэтому наборы — пары
оракульных токенов сети × fee-тиры (`TOKENS_FOR_MEASURE`, 32 различных ключа набираются на всех трёх сетях;
на Unichain всего 7 токенов, поэтому часть ключей — неинициализированные пулы). «32 adv» — 32 пула на 64
различных валютах: худшее, что может прислать произвольный `product + pools`. Стоимость = gas × 1.2 ×
maxFeePerGas + L1; цена — при ETH = $2045 (Chainlink в момент замера), × 1.5, не ниже $0.10.

| Сеть (maxFee) | Продукт | Пулов | gas | L1 fee, ETH | cost, ETH | Цена |
|---|---|---|---|---|---|---|
| Base (0.007 gwei) | stable | 1 | 444 629 | 1.1e-9 | 3.7e-6 | $0.10 |
| | stable | 4 | 830 014 | 1.4e-9 | 7.0e-6 | $0.10 |
| | stable | 32 | 3 781 018 | 2.6e-9 | 3.18e-5 | $0.10 |
| | stable | 32 adv | 6 545 190 | 8.0e-9 | 5.50e-5 | $0.17 |
| | volatile | 1 / 4 / 32 / 32 adv | 415 782 / 720 527 / 2 927 288 / 5 624 390 | ≤ 8.5e-9 | ≤ 4.73e-5 | $0.10 … $0.15 |
| Arbitrum (0.024 gwei) | stable | 1 | 445 050 | в gas | 1.28e-5 | $0.10 |
| | stable | 4 | 824 882 | в gas | 2.38e-5 | $0.10 |
| | stable | 32 | 3 657 416 | в gas | 1.053e-4 | $0.33 |
| | stable | 32 adv | 6 484 314 | в gas | 1.867e-4 | $0.58 |
| | volatile | 1 / 4 / 32 / 32 adv | 416 192 / 716 145 / 2 798 355 / 5 624 853 | в gas | ≤ 1.62e-4 | $0.10 … $0.50 |
| Unichain (0.0016 gwei) | stable | 1 | 444 653 | 1.0e-9 | 8.5e-7 | $0.10 |
| | stable | 4 | 830 040 | 1.3e-9 | 1.6e-6 | $0.10 |
| | stable | 32 | 3 584 965 | 2.3e-9 | 6.9e-6 | $0.10 |
| | stable | 32 adv | 6 545 214 | 7.3e-9 | 1.26e-5 | $0.10 |
| | volatile | 1 / 4 / 32 / 32 adv | 415 794 / 720 539 / 2 727 522 / 5 624 403 | ≤ 7.2e-9 | ≤ 1.08e-5 | $0.10 |

Выводы: на L2 газ + 50 % почти всегда ниже минимума — цена де-факто **$0.10**; дороже только крупные наборы на
Arbitrum. L1 fee на Base/Unichain — доли цента. Константы в `insight/relayer/chains.ts`: `GAS_CEILING` = худший
замер + 25 % (Base/Unichain 8.2 M; Arbitrum 12 M — его оценка включает L1-постинг в L2-газе и растёт с газом L1),
`TYPICAL_GAS` = 830 000 (4 пула Stable; по нему считается публикуемый запас N), `MAX_FEE_CEILING_WEI` = 2 gwei
(≈100× от обычного). Форк Arbitrum: 4 пула Stable — `gasUsed` 749 713 при оценке 766 011.

### Релейер — `insight/relayer/` + `insight/relayer.ts` → `dist/relayer.mjs`

| Файл | Что |
|---|---|
| `chains.ts` | сети 8453/42161/130 (mainnet нет), потолки газа и fee, Chainlink ETH/USD (адреса и heartbeat из `uniswap-smart-wallet/script/oracle_feeds.json`: Base `0x7104…Bb70` 2100 с, Arbitrum `0x639F…a612` 2655 с, Unichain `0xBcE7…8CCa` 87 300 с, 18 знаков) |
| `key.ts` | самогенерация (`generatePrivateKey`), tmp O_EXCL 0600 + fsync + `link` (EEXIST — не перезаписывает) + fsync каталога; `readKey` отказывает при правах шире 0600; ротация: `relayer.next.key` (переиспользуется при повторе), старый → `retired-<время>-<адрес>.key` |
| `sign.ts` | **`signCreate` — единственная подпись сервиса.** Инварианты: сеть релейера, `to == factory[chainId]` из deployments.json, селектор и каноническое ABI-кодирование `createManagerNondeterministic`, `value == 0`, impl = ТЕКУЩИЙ Stable/Volatile сети (прошлые отклоняются) **и** `isImplementation` на цепочке, `initData` декодируется (owner == expectedOwner ≠ 0, oracle и descriptor деплоя, 1..32 пула, каноничная), gas ≤ потолка, maxFee ≤ потолка, priority ≤ maxFee |
| `price.ts` | `estimateCost` (estimateGas от адреса релейера на точном calldata, L1 + operator fee на OP-stack, лимит = gas × 1.2 до потолка, выше — отказ), `priceUsdcAtomic` (× 1.5, вверх до цента, ≥ $0.10), `ethUsd` (Chainlink со staleness; иначе `insight /v2/prices` — цена WETH; иначе котировки нет), `errText` (сообщения без URL — в URL RPC ключ провайдера) |
| `worker.ts` | последовательный nonce-воркер на сеть: `pending`-nonce → подпись → запись in-flight `{nonce, txs[hash, raw, fees]}` в `/data` **до** отправки → ожидание квитанции любого хэша; через 30 с — замена той же nonce с +25 % (до потолка, до 3 раз); после рестарта `recover()` досматривает in-flight (повторная отправка raw, квитанция или «nonce занят чужой транзакцией») прежде новой nonce |
| `service.ts` | котировка (resolveCreate → buildInitData, симуляция, цена, запас N, лимиты, предупреждение про owner-контракт; owner = релейер — отказ), создание (повтор quoteId → статус; истёкшая → 410; re-sim → дороже → новый 402 через `gate.demand` без settle; запас; реестр авторизаций и лимит payer до settle; `gate.charge` (x402Gate из `watch/payment.ts`: verify + `authorizationProblem` + `inFlight` + balance + settle); операция `paid` → воркер → `sent` → `done` (адрес из `EnvelopV2Deployment` в квитанции) / `failed` + `refund: manual`), лимиты (час/сеть 20, owner/сутки 5, payer/сутки 10, газ/сутки 0.01 ETH), circuit breaker (3 revert подряд или gasUsed > 1.5 × оценки → пауза 6 ч), снимок `/status` |
| `api.ts` | `GET /healthz`, `GET /status`, `POST /quote`, `POST /create/{quoteId}` (оплата — заголовок PAYMENT-SIGNATURE или PaymentPayload в JSON-теле), `GET /op/{quoteId}`; сырых to/data/value нет |
| `store.ts` | `/data/relayer-state.json` (tmp + fsync + rename): котировки, операции, использованные авторизации, breaker, in-flight |
| `rotate.ts` | `node relayer.mjs rotate`: lock `/data/rotating` (сервис перестаёт котировать/создавать) → 90 с grace → ждать пустого in-flight → новый ключ → перевод остатка ETH на всех сетях (единственная подпись вне signCreate: перевод без data только на новый ключ) → переименование; сервис видит новый адрес и перезапускается |
| `client.ts`, `measure.ts`, `fixtures.ts` | viem-клиент с op-stack L1; замер газа; тестовые фейки |

`x402Gate` (`watch/payment.ts`) обобщён, а не скопирован: `charge(headers, resource, {amount, description})` и
`demand(resource, opts, error)` — 402 на произвольную сумму без чтения платежа. Сторож работает как прежде.
`agent/watch.ts`: `request` и `paidResult` (402 → `isError` + PaymentRequired + payUrl; успех →
`_meta["x402/payment-response"]`) — общие для Сторожа и create. `agent/prepare.ts`: `resolveCreate` — единый
источник calldata для `prepare_create_manager` и котировки. **`@x402/mcp` не ставили** — хватило этих двух
функций, новой зависимости и пункта audit-gate нет.

CLI: `node relayer.mjs` (сервис), `rotate`, `unpause <chainId>` (флаг-файл, сервис снимает паузу на ближайшем
тике), `address`.

**Compose** (`insight/docker-compose.yaml`): сервис `lp-relayer` (`lp_relayer_prod`, тот же образ,
`command: node relayer.mjs`), тома `relayer_keys:/keys` и `relayer_data:/data` (каталог `/keys` 0700 в образе),
сети `relayer_internal` (`internal: true`; туда же lp-insight и lp-monitor) и `relayer_egress` (bridge), без
Traefik и портов, `read_only` + tmpfs `/tmp`, `cap_drop: [ALL]`, `no-new-privileges`, `user: 1001:1001`,
`ulimits.core 0`, `NODE_OPTIONS=--disallow-code-generation-from-strings` (бандл с ним проверен), healthcheck на
`/healthz`. Предупреждение против `down -v` / `volume prune` — в compose и DEPLOY.md («4. Релейер»).

**`/home/devops/hostenv/relayer.env`** (создаёт devops; подробно — DEPLOY.md): обязательные `BASE_RPC_URL`,
`ARBITRUM_RPC_URL`, `UNICHAIN_RPC_URL`, `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `RELAYER_PAY_TO` (≠ адрес
релейера); необязательные `RELAYER_RPC_URL_<chainId>`, `RELAYER_X402_NETWORKS`, `RELAYER_MIN_USDC`,
`RELAYER_MARKUP`, `RELAYER_QUOTE_TTL_SEC`, `RELAYER_RESERVE_CREATIONS`, `RELAYER_MAX_PER_HOUR`,
`RELAYER_MAX_PER_OWNER_DAY`, `RELAYER_MAX_PER_PAYER_DAY`, `RELAYER_DAILY_GAS_ETH`, `RELAYER_BREAKER_REVERTS`,
`RELAYER_PAUSE_SEC`, `RELAYER_MAX_FEE_GWEI_<chainId>`. Telegram-токена нет. Без PAY_TO/CDP — котировки есть,
создания 503.

### insight 0.8.0

* MCP: `quote_create_manager` (бесплатно; quoteId, цена, сети оплаты, expiresAt, owner, баланс и запас релейера
  на сети, payUrl, next), `create_manager(quoteId)` (платный: `_meta["x402/payment"]` → PAYMENT-SIGNATURE к
  релейеру; без оплаты — `isError` + PaymentRequired в `structuredContent` и в `content[0].text` + payUrl/payHow),
  `get_operation`, `relayer_status`.
* REST: `POST /v2/agent/quote`, `POST /v2/agent/create/{quoteId}` (HTTP 402 с PAYMENT-REQUIRED / PAYMENT-RESPONSE),
  `GET /v2/agent/op/{quoteId}`, **`GET /v2/relayer`** — ровно `{address, updatedAt, chains:[{chainId, name,
  balanceWei, balance, symbol, costWei, costUsd, capacity, status}]}` (причины пауз не публикуются),
  `Cache-Control: public, s-maxage=120`; 503 `{error}` без релейера. Маршруты под существующим `/v2` lp-insight —
  Traefik не меняли; CF rate-limit `/v2` на них распространяется.
* `RELAYER_URL` (дефолт `http://lp_relayer_prod:8790`) в compose у lp-insight и lp-monitor.
* `instructions` (skill.ts) и скилл 4.9.0 (tools.md — 3 строки инструментов и абзац «релейер — единственное
  исключение из "hosted не подписывает"»; SKILL.md; CHANGELOG; `public/skills/envelop-mcp-lp-4.9.0.zip.sha256`).
  `description` в server.json (Registry): «…owner txs, create for USDC.» вместо «No keys.» — у insight ключей
  по-прежнему нет, но сервис в целом теперь их держит.

### lp-monitor

Каждый цикл — `GET relayer/status` (`monitor/relayer.ts`): условия kind `relayer` (ops-класс, как rpc/sequencer →
Envelop-WatchDog; не POSITION_KINDS): запас < 5 созданий (гистерезис: гаснет от 7) с адресом для пополнения,
пауза сети, сеть unavailable (dwell как у rpc), релейер не отвечает (`relayer:down`, dwell 15 мин). Молчащий
релейер не «закрывает» алерты сетей. `/healthz/relayer` монитора пересылает `/healthz` релейера (200, пока снимок
свежее трёх интервалов); Traefik-правило lp-monitor дополнено `Path(/healthz/relayer)`. **Синтетику на CI-боксе
(`ops/monitoring/unisafe-synthetic.sh`, qa-workspace) нужно дополнить этим URL — не сделано.**

### Проверка

* Unit (vitest): `relayer/key` 4, `sign` 14 (каждое нарушение инварианта), `price` 5, `worker` 6 (запись до
  отправки, последовательные nonce, замена той же nonce, рестарт с in-flight, чужая nonce, отказ узла), `service` 15
  (котировка: газ/L1/минимум/TTL/запас; отказ N<1 без 402; create: 402 → оплата → done, повтор quoteId → статус;
  settle не прошёл → не подписывали; дороже → 402 без settle, старая сумма не проходит, новая проходит; повтор
  авторизации на другой котировке → 409 до settle; 410/404/нет газа; без оплаты 503; лимиты owner/payer/час/газ;
  breaker 3 revert → paused → unpause; impl отозван на цепочке → failed без отправки; формат `/status`), `api` 2,
  `agent/relayer` 7 (настоящий API релейера на сокете + McpServer/Client InMemoryTransport: 4 инструмента, quote →
  create без оплаты → PaymentRequired → `_meta` → done; битый `_meta`; `/v2/relayer` ровно нужные поля + кэш + 503;
  HTTP-402 путь), `monitor/relayer` 5.
* Форк (`relayer/fork.test.ts`, env `RELAYER_FORK_RPC` или `ARBITRUM_RPC_URL` + anvil, иначе skip): anvil-форк
  Arbitrum (`--hardfork shanghai` — иначе anvil 1.8 на форке Arbitrum отвечает «Excess blob gas not set»), настоящий
  релейер с ключом, фабрика и v2.2-impl; котировка → оплата (фейковый фасилитатор) → `done`, менеджер из события,
  `ownerOf(1) == owner`. Прогнан с публичным RPC Arbitrum — зелёный.
* Живой локальный запуск бандла (`node --disallow-code-generation-from-strings dist/relayer.mjs`, публичные RPC):
  ключ создан 0600, `/healthz` ok, `/status` по трём сетям (баланс 0 → `empty`, typical cost Base $0.014,
  Arbitrum $0.049, Unichain $0.003), котировка → 503 «out of gas, nothing is charged», кривое тело → 400.
* Сводка прогонов — в отчёте ветки.

**Не сделано / перед деплоем:** создать `relayer.env` (devops) **до** выката — иначе после деплоя WatchDog получит
«релейер не видит сеть»; пополнить адрес релейера ETH на трёх сетях; добавить `/healthz/relayer` в синтетику;
живой прогон агентом с x402-кошельком (этап 3); форк-тесты Base/Unichain не писали (anvil-форк OP-stack не
считает L1 fee как сеть — Arbitrum-форк покрывает поток, L1 покрыт unit-тестами и живым `/status`).
