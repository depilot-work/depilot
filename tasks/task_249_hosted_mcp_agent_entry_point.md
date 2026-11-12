# task_249 — облачный MCP как полная точка входа для сторонних агентов (создание менеджера за USDC, Сторож, действия владельца)

**Статус:** решения приняты 2026-11-12; этап 1 сделан на ветке `task/249-stage1` (не смержен, не задеплоен).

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
