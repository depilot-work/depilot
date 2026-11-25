# task_273 — облачный Исполнитель: релейер ведёт менеджер по стратегии за предоплату x402

**Статус:** этап 1 (ядро) сделан 2026-11-25, в master; в проде выключен до env (`EXECUTOR_ENABLED=1`).

Третья ступень Think Tank («Спросить → Сторож → Исполнитель»), до сих пор не начатая. Для тех, кто не может
поставить локальный `envelop-mcp-lp`, но хочет, чтобы операции подписывались без него.

## Требование владельца (2026-11-25)

> Агент работает на сервере и по x402 берёт оплату за транзакции. Он должен уметь создать менеджера для
> пользователя, проверив адрес, которым тот залогинен, по подписи, и выполнять слежение по выбранной стратегии.
> Почти всё готово, не было облачного агента, который выполняет операции.

## Решения владельца (2026-11-25)

1. **Оплата — предоплата x402.** Пользователь или его агент пополняет баланс (USDC, x402 `exact`), каждая
   отправленная операция списывает «газ + 50 %» (как создание менеджера, task_249). Низкий остаток →
   уведомление, ноль → Исполнитель по этому менеджеру встаёт (не отправляет, только наблюдает).
2. **Ключ — тот же, что у релейера** (`0x2611…779B`). Функции релейера расширяются: кроме
   `createManagerNondeterministic` он подписывает операторские вызовы на менеджерах с действующим мандатом.
3. **Мозг — правила стратегии + LLM-судья** (то, что правила отдают судье: churn recenter, эскалации).
   Модель — серверная (`src/lib/server/llm.ts`: Haiku первым, Kimi запасной), свой суточный бюджет вызовов.
4. **Сети — все четыре, включая Ethereum mainnet.** На mainnet — свой минимум цены операции и своё
   пополнение газа релейера (через очередь devops).

Старый план «router + мандат + Permit2» (task_232, task_243) заменён: отдельный контракт не нужен — роль
оператора менеджера уже даёт ровно эти права и не даёт выводить средства.

## Что уже есть

| Кусок | Где |
|---|---|
| Создание менеджера за USDC, релейер, котировка, x402 + payUrl | task_249 этап 2: `insight/relayer/*`, `insight/agent/relayer.ts` |
| Неподписанные tx владельца: `prepare_set_operator`, `prepare_deposit`, `prepare_withdraw`, `prepare_create_manager` | `insight/agent/prepare.ts` |
| Подпись владельца EIP-712 (ownerOf, ERC-1271/6492, 10 мин, replay) | `insight/watch/auth.ts` |
| x402 с локальной проверкой авторизации до settle, реестр nonce | `insight/watch/payment.ts` (task_247) |
| Стратегии Think Tank: загрузка, sha256, сигналы | `insight/watch/strategies.ts`, `mcp/strategy.ts`, `mcp/thinkTank.ts` |
| Движок: observe → decide → brain → act, бюджет, журнал, nonce, lock | `mcp/engine.*.ts` (`runPass`) |
| LLM-судья через API | `mcp/engine.brain.ts` |
| Writer: propose → simulate → execute, политика | `mcp/runtime.ts`, `mcp/intents.ts`, `mcp/policy.ts` |

## Схема

```
владелец / его агент                        облачный MCP (insight, без ключа)          lp-relayer (ключ)
───────────────────────                     ─────────────────────────────────          ─────────────────
create_manager (есть) ───────────────────────────────────────────────────────────────▶ createManager…
prepare_set_operator(relayer) → подписывает сам
executor_prepare → EIP-712 Mandate ──▶ executor_subscribe(signature) ─────────────────▶ мандат в store
executor_topup → x402 (или payUrl) ──────────────────────────────────────────────────▶ кредит += USDC
                                                                                        цикл: runPass(менеджеры
                                                                                        с мандатом и кредитом)
                                                                                        → сторож подписи
                                                                                        → send → списание
executor_status / executor_cancel(signature) ────────────────────────────────────────▶
```

### Мандат (EIP-712, подписывает `ownerOf(1)` менеджера)

```
Mandate { chainId, manager, strategy (id), strategySha256, maxOpsPerDay, maxUsdcPerDay, expiresAt, nonce }
Revoke  { chainId, manager, nonce }
```

- Проверка — как у Сторожа (`watch/auth.ts`): подпись не старше 10 мин, replay, ERC-1271/6492.
- Мандат недействителен, если: сменился `ownerOf`, истёк `expiresAt`, релейер больше не оператор
  (`isOperator` на chain), стратегия снята с витрины или её sha256 изменился, владелец подписал `Revoke`.
- Владелец всегда может отозвать без нас: `setOperator(relayer,false)`.
- «Логин по подписи» при создании: `create_manager` уже берёт явный `owner`; связка «создать → мандат» —
  это две подписи одного адреса (котировка не требует подписи, мандат требует).

### Кредит (предоплата)

- Ключ кредита — **менеджер** (`chainId:manager`), не плательщик: платить может кто угодно (агент), тратится
  только на этот менеджер. Возврата неиспользованного остатка нет — написать в условиях (`executor_terms`).
- Пополнение: x402 `exact` на Base или Arbitrum (CDP), сумма от `minTopup` (по умолчанию $2) до `maxTopup`
  ($200). Те же правила task_247: своя проверка авторизации до settle, реестр nonce, сериализация по ключу.
- Списание: перед отправкой — оценка `estimateCost × 1.5`, не ниже `minOpUsdc` сети (L2 $0.02, Ethereum $0.50);
  если кредита меньше — операция не отправляется, событие `credit_low`. После receipt — фактическая стоимость
  `gasUsed × effectiveGasPrice (+ L1 fee) × 1.5`, не ниже минимума. Резерв на время отправки снимается.
- Курс ETH/USD — как у котировки (`relayer/price.ts ethUsd`).

### Сторож подписи (расширение `relayer/sign.ts`)

Ключ подписывает операторскую tx, только если:
- `chainId` ∈ {1, 8453, 42161, 130}; `value == 0`; gas ≤ потолка операции; maxFee ≤ потолка сети;
- `to` — менеджер с **действующим** мандатом в store;
- селектор ∈ операторских: `allocate`, `allocateFrom`, `recenter`, `moveLiquidity`, `claimFees`, `reinvest`
  (точный список — из ABI `StableLPManager`/`VolatileLPManager`, как у `mcp/intents.ts`);
- кредит менеджера ≥ резерв операции; суточные лимиты мандата (`maxOpsPerDay`, `maxUsdcPerDay`) не превышены.

Реализация: viem custom account (`toAccount`) поверх ключа релейера, `signTransaction` проверяет всё выше и
только потом подписывает. Так `Writer` из `mcp/` используется без изменений, а граница остаётся одна.

### Nonce

Один ключ — одна очередь на сеть. Отправки Исполнителя идут через тот же `NonceWorker`, что создание
менеджеров (или под его per-chain lock): создание и операция одного блока не берут одинаковый nonce.

### Цикл

- Раз в `intervalMin` (по умолчанию 10 мин) — `runPass` для всех менеджеров с действующим мандатом,
  `mode: "live"`; без кредита — `propose` (наблюдает, пишет журнал, не шлёт).
- Brain: правила; что правила отдают судье — `api`-brain с серверной моделью (Haiku → Kimi), суточный
  потолок вызовов на менеджер и общий. Ошибка модели = hold.
- Уведомления: Telegram-бот Сторожа (если владелец привязан через `watch_bind`), плюс журнал в
  `executor_status`. В WatchDog — только сбои сервиса (не позиции, правило 01.11).
- Состояние движка — отдельный каталог `/data/executor/` (EngineStore), мандаты и кредит —
  `/data/executor-state.json` (+ `.prev`), рядом с `relayer-state.json`.

### Инструменты облачного MCP (insight, прокси к релейеру, как `create_manager`)

| Инструмент | Платно | Что делает |
|---|---|---|
| `executor_terms` | нет | адрес оператора, сети, цены (минимумы, наценка), лимиты пополнения, условия (нет возврата) |
| `executor_prepare` | нет | typed data Mandate/Revoke для подписи владельцем; проверяет, что стратегия подходит менеджеру |
| `executor_subscribe` | нет | мандат + подпись → включить; требует, чтобы релейер уже был оператором |
| `executor_topup` | x402 | пополнить кредит менеджера; `payUrl` — `POST /v2/agent/executor/<chain>/<manager>/topup` |
| `executor_status` | нет | мандат, кредит, последние операции и решения, почему стоит |
| `executor_cancel` | нет | Revoke + подпись |

REST-зеркало под `/v2/agent/executor/*`. `create_manager` получает подсказку «дальше: prepare_set_operator(relayer)
→ executor_prepare → executor_topup».

## Этапы

1. **Ядро в релейере** (эта ветка): store мандатов и кредита, сторож подписи, цикл на `runPass`, LLM-судья,
   API релейера, инструменты/REST в insight, тесты (сторож подписи, списание, мандат, x402 top-up, цикл на
   фейковой сети). Ethereum в `RELAYER_CHAINS` только для Исполнителя (создание на mainnet — нет, как решено
   в task_249).
2. **Выкат**: очередь devops (env, mainnet RPC, газ релейера на Ethereum), `healthz` Исполнителя в синтетику.
3. **Сайт и документация**: блок «Облачный Исполнитель» на странице менеджера (setOperator + мандат + пополнение),
   `/agents`, скилл `envelop-mcp-lp`, описание в Registry. Затем — подача плагина в каталог Anthropic.
4. **Живой прогон** на маленьком менеджере владельца.

## Проверка

`npm run lint && npm run typecheck && npm run coverage && npm run build`; тесты insight; размер бандла
`relayer.mjs`; форк-тест сторожа подписи на Base (env-gated).

## Этап 1 — сделано (2026-11-25)

* `src/lib/executor.ts` — EIP-712 `Mandate` / `Revoke` (домен «Envelop Executor»), лимиты.
* `insight/executor/`:
  * `guard.ts` — сторож подписи: `reserveFor` + `guardedAccount` (viem `toAccount` поверх ключа релейера);
    операторские селекторы из ABI (allocate, allocateFrom, recenter, moveLiquidity ×2, claimFees, reinvest),
    потолки газа/fee по сети, мандат, суточные лимиты, кредит ≥ резерв; `settlePending`/`releasePending`.
  * `mandate.ts` — разбор и проверка подписи владельца (ownerOf(1), ERC-1271 через viem, 10 мин, replay).
  * `store.ts` — `/data/executor-state.json`: мандаты, кредит, журнал, использованные авторизации x402, резервы.
  * `service.ts` — `Executor`: terms/prepare/subscribe/cancel/topup/status; проход: settle по receipt →
    перепроверка мандатов (owner, operator, sha стратегии) → `runPass` на каждый менеджер (live с кредитом,
    propose без). Тип менеджера — по реализации EIP-1167-клона. Think Tank стратегии ставятся в
    `/data/executor/strategies`. Отправки — в очереди `NonceWorker.exclusive` той же сети; nonce = pending.
* `relayer.ts` — Исполнитель за `EXECUTOR_ENABLED=1`; клиенты и для Ethereum (`RELAYER_RPC_URL_1`);
  `rotate` отказывает при активных мандатах (ключ = оператор), `--force` — осознанно.
* `relayer/api.ts` — `/executor/*`; `insight/agent/executor.ts` — инструменты `executor_terms|prepare|subscribe|
  topup|status|cancel` и REST `/v2/agent/executor/*`; инструкции сервера говорят про облачный путь.
* `relayer/price.ts` — `ethUsd` знает Ethereum (Chainlink ETH/USD 0x5f4e…8419).
* Dockerfile — исходники движка `mcp/*.ts` и `mcp/strategies` в сборку, стратегии рядом с `relayer.mjs`.
* Тесты: `insight/executor/executor.test.ts` (19).

Env релейера (host `relayer.env`, через devops): `EXECUTOR_ENABLED=1`, `RELAYER_RPC_URL_1`,
`EXECUTOR_LLM_API_KEY` (Anthropic, судья; без него — только правила), опционально `EXECUTOR_INTERVAL_MIN`,
`EXECUTOR_MARKUP`, `EXECUTOR_MIN_TOPUP_USDC`, `EXECUTOR_MAX_TOPUP_USDC`, `EXECUTOR_MAX_FEE_GWEI_<chain>`,
`EXECUTOR_LLM_MODEL`, `EXECUTOR_LLM_CALLS_PER_DAY`.

## Сделано после (2026-11-25)

* Этапы 2–4: выкат (devops, после «да» владельца), блок на странице Operators, `/agents`, `/privacy`, плагин/скил.
* Судья: Claude Haiku (`ANTHROPIC_API_KEY` из CI → `insight/.env` 0600 → lp-relayer) → Kimi из `llm.env`; на fetch,
  без SDK Anthropic в образе с ключом (сканер секретов insight режет его константы).
* Telegram: бот Сторожа в lp-monitor. Релейер копит заметки для привязанных чатов (`outbox`), монитор каждые 5 мин
  забирает `GET /executor/outbox` по relayer_internal, шлёт и подтверждает `ack`. Привязка — ссылка
  `t.me/<bot>?start=x_<token>`, выдаётся только в ответе `executor_subscribe` (подписавшему владельцу), `/stop`
  отвязывает. В Telegram идут: отправленные операции и их цена, решения на суд, отказы, остановки; «нет кредита» —
  раз в сутки. Плагин 1.10.1 / скил 4.11.1.

Осталось: живой прогон (нужен USDC на кошельке-владельце тестового менеджера), подача плагина в каталог.

## Live run (25.11, Arbitrum, as an LLM agent over the hosted REST twins)

Owner wallet 0xD522…05d2; the relayer created Stable manager 0x9f71338A68B632f09C0e0e6F3F042E0822AB8804
(USDC/USDT0, fee 8) for $0.10 x402 → set_operator → deposit 6 USDC → mandate → top-up $3 → Telegram linked.
Three bugs found and fixed on the way:

1. `executor_subscribe` always refused the owner's signature: the relayer's RPC client had no `verifyTypedData`
   (an `as never` cast hid it) — 66e1cee.
2. A fresh Stable manager never got its first position: `idle_above` only topped up open positions — the
   observer now offers the empty configured pools at their fixed range (salt = poolId) — 47ddcdf.
3. A pass on a Think Tank strategy failed "not installed": runPass read the CLI's strategies dir, not the
   executor's — PassDeps.strategies — a57b900.

Mechanics were checked with a private strategy `think-tank/mechanics-test` (economics off), installed only in
the prod relayer's volume (`/data/executor/strategies/think-tank/mechanics-test`, not on the shelf). Result:
judge (Claude) approved firstOpOnChain → allocate tx 0xfd8f4df4…7280 (status 1, from the relayer) →
reserve 0.090266 → settled next pass to 0.028025 USDC (gas $0.0187 × 1.5), ledger `charge`, notes in
Telegram. Mandate on the test strategy expires 27.11.
