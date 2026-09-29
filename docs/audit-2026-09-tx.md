# Аудит транзакционного кода — 2026-09-29

Объём: транзакционный путь `stablelp-ui` — write-хуки и компоненты веб-UI (`src/hooks/*`, `src/components/manager/*`,
страницы `app/manager/...`), планировщики (`src/lib/planner/**`), декодирование ошибок (`src/lib/errors.ts`,
`src/hooks/usePreflight.ts`) и путь записи операторского MCP (`mcp/write.ts`, `mcp/server.ts`, `mcp/reads.ts`,
`mcp/policy.ts`, `mcp/config.ts`). Снимок: ветка `task/133-min-liquidity-leverage` (= master + MR !110), коммит `711ae04`.
Контракты для сверки: `uniswap-smart-wallet/src` (только чтение).

Стек: `wagmi 2.19.5` / `@wagmi/core 2.22.1` · `viem 2.55.17` · `@tanstack/react-query 5` · `vitest 3`.

Как делали: шесть срезов (A1 — write-плумбинг UI, A2 — математика планировщиков, A3 — путь записи MCP,
A4 — декодирование revert и ABI, A5 — pre-swap и оракульные гарды, A6 — тесты tx-пути). На каждый срез работали
аналитик (с uniswap-скилами `v4-sdk-integration`, `lp-integration`, `swap-integration`, `v4-security-foundations`,
`viem-integration`) и критик. Критик перепроверял каждую находку по коду и мог её подтвердить, понизить или отклонить.
Ниже остались только подтверждённые и понижённые находки. Там, где критик дал свою оценку серьёзности или
пересмотренное предложение, взяты они. Числовые утверждения проверены одноразовыми vite-node / node-скриптами
в scratchpad, которые импортируют настоящие модули планировщиков и настоящий viem/wagmi. Файлы репозиториев не менялись.

Серьёзность:
* **money** — деньги могут уйти не туда или без защиты;
* **revert** — план гарантированно или регулярно откатывается, в том числе с оплатой газа;
* **ux** — пользователь или агент получает неверную или пустую информацию;
* **maint** — дублирование или гигиена, которые делают следующую ошибку вероятной.

---

## 0. Резюме

* **Главная находка: «откатившаяся транзакция» в UI — мёртвый код.** Установленный `@wagmi/core 2.22.1`
  *бросает исключение* на receipt со `status: 'reverted'`, поэтому `reverted` в `useTxStatus` и трёх его
  копиях никогда не станет `true`. Никакой `RevertNotice` ни разу не показывался. Форма вывода после revert
  блокируется до перезагрузки. Тест `useTxStatus.test.tsx` мокает форму ответа, которую wagmi не выдаёт.
  Диагноз в task_050 §B описывает viem, а не wagmi, и потому неверен (кластер **R1**).
* **Минимальная ликвидность (`minLiquidity`) через `L·(1−bps)` пережила task_133 в двух местах.** Первое —
  `planRecenter`: UI и MCP откатываются на 1–10 bps цены в зависимости от геометрии. Второе — Stable
  `planAllocLeg`/`planReinvestLeg`: на диапазоне ±100 тиков допускается ~0,5 bps, то есть откат происходит
  от движения на **один тик** (R2).
* **Pre-swap в разных путях собран из разных гардов.** UI Recenter не ограничивает своп собственным price
  limit: recenter владельца в тонком пуле уходит в `SwapSlippage`. MCP recenter и move не ограничивают своп
  спот-допуском оператора. planMove и MCP allocate не передают цену после свопа в полосу `minLiquidity`
  (R3, R4). Одна и та же операция даёт разный план в зависимости от клиента.
* **Operator-allocate центрирует диапазон по пулу, а не по референсу оракула, и в UI, и в MCP.** Отсюда
  `PositionOffReference` по умолчанию. MCP allocate вообще не отличает владельца от оператора. MCP Stable
  allocate считает `minLiquidity` по *выдуманному* диапазону, хотя у контракта есть публичный `rangeOf`
  (R5, R6).
* **MCP не может назвать ошибки, в которые реально упирается оператор:** `SpotPriceOutOfBounds`,
  `PositionOffReference`, `PriceOutOfBounds`, `TickNotMultipleOfSpacing`, v4 `PriceLimitAlreadyExceeded`.
  Агент получает `errorName: undefined` и «попробуйте ещё раз», хотя его плейбук велит на эти ошибки
  *не* ретраить (U1).
* **Пред-симуляция покрывает только 2 из ~15 записей UI** (volatile allocate и move). Recenter, Stable
  allocate/reinvest и withdraw уходят в кошелёк вслепую: «likely to fail» без названия причины (R7).
* **Дублирование умеренное, но оно уже дрейфует:**
  - 4 копии плумбинга «запись + receipt» (фикс R1 пришлось бы вносить четырежды);
  - 2 декодера revert плюс текстовый матчер, три разных набора ошибок;
  - 5 мест с определением владельца;
  - 2 чтения оракульного референса, которые уже разошлись;
  - повторяющиеся хвосты pre-swap-гарда, `?? 50` шесть раз, `Q96` трижды.

  Итого около 12 кластеров **maint**. Каждый из последних task_124/130/132/133 патчил одну копию.
* **Тесты зелёные, но охраняют не то.** 121 тест ошибок проверяет форму строки, которую viem для custom
  errors не выдаёт. Путь revert в MCP-execute не проверяется. `proposeAllocate`, `proposeRecenter`,
  `proposeClaimFees` и `proposeReinvest` не покрыты вовсе. У Recenter/VolatileAllocate нет компонентных тестов.

| Серьёзность | Кластеров |
|---|---|
| money | 0 (два заявленных money понижены критиком, см. §5) |
| revert | 9 |
| ux | 11 |
| maint | 11 |

---

## 1. Кластеры — revert

### R1 — revert — Откат транзакции (mined revert) в UI невидим: wagmi бросает исключение, `reverted` — мёртвый код
*Срезы: A1-1, A1-3 (часть), A4-10, A6-11 и пропущенные пункты критика A1.*

**Где:**
* `src/hooks/useTxStatus.ts:20,22-30`;
* копии: `useDeposit.ts:16,39-40`, `useCreateManagerBase.ts:49,73-76`, `useOperators.ts:50,65,73`;
* `useWithdrawFlow.ts:136-152`;
* `useTxStatus.test.tsx:4-20`;
* `node_modules/@wagmi/core/dist/esm/actions/waitForTransactionReceipt.js:8-26`;
* `src/app/providers.tsx:18`.

**Доказательство:**
```js
// @wagmi/core 2.22.1 actions/waitForTransactionReceipt.js
if (receipt.status === 'reverted') { … const code = await action_call({...txn}); … throw new Error(reason); }
```
```ts
const reverted = receipt.data?.status === "reverted"   // useTxStatus.ts:30 — никогда не true
```
Аналитик прогнал настоящий action wagmi через `custom()`-транспорт, который возвращает `status: 0x0`.
Результат: `THREW: Error "unknown reason"`. `receipt.error`/`receipt.isError` в `src` нигде не читаются.

**Влияние:**
* Любой откат в UI проходит молча: кнопка просто возвращается.
* В `useWithdrawFlow` эффект прерывания зависит от `[idleHook.error, posHook.error, reverted]`, и ни одна из
  этих зависимостей не меняется. `steps` остаётся non-null, поэтому `busy` блокирует форму вывода до
  перезагрузки. Это и есть симптом task_050 («кнопка не вернулась»); механизм в task_050 §B описан неверно.
* `RevertNotice` в deposit, withdraw, idle swap, operators и create не рендерится никогда.
* Глобальный `retry: 1` удваивает ожидание и повторяет replay-вызов именно на откате.
* wagmi делает replay на *latest*-блоке, поэтому текст ошибки может оказаться произвольным hex→string.
  Его нельзя показывать сырым.
* Восемь потоков не рендерят `reverted`, даже если его починить:
  - Stable allocate: `useAllocateFlow.ts:30,77` его отбрасывает;
  - Volatile allocate;
  - Recenter;
  - Move;
  - claim/reinvest;
  - oracle;
  - descriptor;
  - transfer/burn.
* `RevertNotice` советует «worth retrying» даже для fail-closed-гардов.

**Предложение:**
* Сделать `useTxStatus` единственным наблюдателем receipt. Вместо `useWaitForTransactionReceipt` —
  `useQuery` поверх `usePublicClient({chainId}).waitForTransactionReceipt` (viem резолвит, а не бросает),
  с `staleTime: Infinity`, собственным `retry`, пропускающим таймауты, и отдельным состоянием
  `receiptError` («не удалось подтвердить, проверьте эксплорер»), чтобы сбой RPC не выглядел как revert.
* Переписать `useTxStatus.test` так, чтобы он гонял настоящий action через `custom()`-транспорт.
  Это блокер, а не follow-up.
* `useCreateManagerBase` и `useOperators` перевести на `useTxStatus`. Для `useDeposit` — локальная обёртка
  с `sendTransaction`.
* `useAllocateFlow` отдаёт весь `status` целиком, без выборочной деструктуризации.
* Смягчить текст `RevertNotice`: «retry once; if it fails again, open the transaction».
* Дописать поправку в task_050.
* Промежуточная заплатка, если нужна раньше: `reverted = data?.status==='reverted' || (receipt.isError && !!hash)`,
  а `receipt.error` прогонять через `friendlyError`.

**Усилие:** M. **Риск:** меняется ключ кэша receipt (grep не находит зависимостей). Таймаут не должен
рендериться как revert.

### R2 — revert — Минимальная ликвидность через `L·(1−bps)` осталась в `planRecenter` и в Stable `planAllocLeg`
*Срезы: A2-1, A2-2, A3-9, A6-1, A6-2, A5-7 (понижен), A6-12 (понижен), пропущенный пункт критика A3.*

**Где:**
* `src/lib/planner/recenter.ts:153-166`;
* `src/lib/planner/allocate.ts:216-219`, `:235-250` (`planReinvestLeg`);
* потребители в MCP: `mcp/write.ts:321-324`, `:665-673`.

**Доказательство:**
```ts
// recenter.ts:165-166
const est = getLiquidityForAmounts(position.sqrtPriceX96, sqrtA, sqrtB, position.amount0, position.amount1);
const minLiquidity = (est * (10_000n - BigInt(slip))) / 10_000n;
// allocate.ts:217-219
const est = estimateLiquidity(p); const bps = BigInt(p.slippageBps ?? 50);
const minLiquidity = (est * (10_000n - bps)) / 10_000n;
```

**Воспроизведено.**

Recenter, без свопа, по модели контракта (`VolatileLPManager.sol:329-359`: снять старый диапазон по
смещённой цене, заново добавить освобождённые дельты):

| Старый → новый диапазон | Откат на |
|---|---|
| `[-200,200]` → `[-400,400]` | ±2 тика |
| `[-600,600]` → `[-1200,1200]` | ±6–10 тиков |
| `[0,2000]@1500` → `[500,2500]` | +5 bps |
| `[0,2000]@1990` → `[1000,3000]` (у края) | +1 bps |

Stable, диапазон ±100 (spacing 1): L на тике ±1 = 0,9901·L₀, то есть проверка `MinLiquidityNotMet`
проваливается от сдвига на один тик в любую сторону (`StableLPManager.sol:217-218`).

Обратная сторона. Если у recenter есть pre-swap, `est` считается по *несбалансированным* суммам до свопа.
Для односторонней позиции `min(L0,0)=0`, то есть нижней границы нет вовсе.

**Влияние:**
* Recenter владельца и оператора (UI и MCP) без балансирующего свопа откатывается на обычном шуме цены,
  причём в UI без предсимуляции и без причины.
* Каждый top-up Stable и каждый reinvest, где диапазон известен, откатывается при сдвиге на тик.
  На USDC/USDT это рутина.
* Recenter со свопом фактически идёт без нижней границы. Потерей денег это не является: add считается из
  фактических дельт, а своп ограничен limit/minOut. Поэтому critic A5 понизил money до maint.

**Предложение:** один помощник полосы цен вместо третьей копии.
* Экспортировать `minLiquidityForPriceBand` + `shiftSqrtPrice` из `volatileAllocate.ts:81-126`
  (или перенести в `planner/priceBand.ts`).
* `planRecenter`: расширить `RecenterInput` до `tickLower/tickUpper/liquidity` (у `PositionView` они уже
  есть; оба вызывающих держат `PositionView`) и ввести
  `estAt(sq) = getLiquidityForAmounts(sq, newA, newB, ...getAmountsForLiquidity(sq, oldA, oldB, L))`.
  При наличии свопа — с поправкой на своп (−`swapAmountIn`, +`minAmountOut`) и цены `[spot, postSwap]`.
* `planAllocLeg`: `prices=[sqrtPriceX96]`. `planReinvestLeg` и MCP наследуют это автоматически.
* Регрессионные property-тесты по образцу task_133 на двух геометриях, которые откатываются (смещённый
  центр и край диапазона), плюс односторонний recenter с `minLiquidity > 0`.
* Исправить вводящий в заблуждение комментарий `recenter.ts:163-164` («stays conservative»).

**Усилие:** M. **Риск:** граница только ослабевает, до ширины заявленного «price tolerance». Подпись
Stable-слиппажа в Advanced стоит переименовать, как в task_133.

### R3 — revert — Цена после свопа не попадает в полосу `minLiquidity`: planMove и MCP allocate
*Срезы: A2-3, A3-5, A6-3, A6-4 (понижен), пропущенные пункты критика A6.*

**Где:**
* `src/lib/planner/move.ts:235-245`;
* `mcp/write.ts:649-659`;
* `src/lib/planner/volatileAllocate.ts:125,270,298,332`;
* `recenter.ts:141`.

**Доказательство:** `move.ts` вызывает `planVolatileAllocLeg({ key: destination.key, …, preSwap, })` без
`sqrtPriceAtAdd`. Внутри `planVolatileAllocLeg` полоса строится так:
`prices = p.sqrtPriceAtAdd ? [spot, sqrtPriceAtAdd] : [spot]`. При этом pre-swap ограничен
`bound(2*priceLimitBps, 0.9)`, то есть цена может уйти на ~1,8×slip.

Воспроизведено дважды.

A2, dest `[-1200,1200]`, fee 3000:

| Pool L | Движение цены | L после свопа | Результат |
|---|---|---|---|
| 1,2e22 | −83 bps | 797e18 | revert |
| 1,4e22 | −71 bps | 805e18 | revert |
| 1,6e22 | −62 bps | 810e18 | revert |
| 1,8e22 | −55 bps | 815e18 | revert |
| 2,5e22 | −40 bps | — | ок |

Порог `minLiquidity` = 816e18.

A6, fee 500, ±100 тиков, L=1e10: сдвиг −89,6 bps, L после = 5,73e9 при пороге 6,02e9, итог `MinLiquidityNotMet`.

Аналитик A5 счёл planMove чистым на своём сценарии. Два других воспроизведения на тонких пулах это
опровергают. Критик A2: операторов в UI дополнительно ограничивает spot-clamp, так что детерминированный
откат бьёт move владельца в UI и **каждый** MCP move/allocate с pre-swap.

**Влияние:** move в тонкий пул и MCP allocate с pre-swap агента откатываются *собственным* свопом, при
нулевом внешнем движении цены. В task_133 сказано «Касается и move», но это верно только наполовину: полосу
move унаследовал, а прицел на цену после свопа — нет.

**Предложение:**
* Выводить `sqrtPriceAtAdd` внутри `planVolatileAllocLeg`, когда передан необязательный `poolLiquidity`,
  а `sqrtPriceAtAdd` не задан: `net = in·(1e6−fee)/1e6`, затем `sqrtPriceAfterSwap`.
* MCP `buildLeg` передаёт `price.liquidity`, `planMove` — `destination.liquidity`. UI продолжает
  передавать свой `sqrtAdd`.
* Тест: `planVolatileAllocLeg` с `sqrtPriceAtAdd ≠ spot` проверяет `L(atAdd ± slip) ≥ minLiquidity`.
  Ещё один: `buildVolatileAllocRow` / move с тонким `poolLiquidity`, чтобы сработал clamp.
* Балансировать суммы по цене после свопа, а не по споту — отдельный, более крупный шаг (см. M3).

**Усилие:** S. **Риск:** низкий. Граница только ослабевает, и не дальше полосы, которую нога сама объявила.

### R4 — revert — Pre-swap собран из разных гардов: UI Recenter без price limit, MCP без спот-допуска, allocate владельца без clamp
*Срезы: A5-2, A6-10, A3-4, A5-4, A2-5, пропущенные пункты критиков A2, A3 и A6.*

**Где:**
* `src/components/manager/RecenterModal.tsx:77-82`;
* `src/lib/planner/recenter.ts:137-141`;
* `spotGuard.ts:34`;
* `mcp/write.ts:308-318`, `:430-439`, `:649-659`, `:674-682`;
* `mcp/reads.ts:143,209-240`;
* `src/lib/planner/volatileAllocate.ts:283-291`;
* `VolatilePoolTile.tsx:80`.

**Доказательство:**
```ts
// RecenterModal.tsx:79-81 — нет priceLimitBps
recenterPreSwap(position, lower, upper, { poolLiquidity, spotToleranceBps: isOwner ? undefined : ref.maxSpotDeviationBps })
// recenter.ts:141
const priceLimit = bound(2 * (guard?.priceLimitBps ?? 0), 0.9);   // 0 ⇒ maxPreSwapIn → undefined ⇒ без ограничения
// mcp/write.ts:314-317 — нет spotToleranceBps
{ poolLiquidity: price.liquidity, priceLimitBps: input.slippageBps ?? … }
```
`reads.oracleReference` возвращает `{tick, missing, maxMidOffsetBps, oracle}`, хотя `oracleStatus`
(`reads.ts:143`) уже читает `maxSpotDeviationBps`.

`buildVolatileAllocRow` делает clamp только при `p.spotToleranceBps !== undefined`, то есть только для
оператора.

| Путь | spot | priceLimit |
|---|---|---|
| UI Recenter | оператор | **нет** |
| MCP Recenter | **нет** | да |
| UI Move | оператор | да |
| MCP Move | **нет** | да |
| UI Volatile allocate | оператор | **нет** (у владельца) |
| MCP allocate (Volatile и Stable) | **нет** | **нет** |

Воспроизведено (A5 sim2): позиция 1e18 token0, диапазон ±600, L пула 50e18.

| Путь | Размер свопа | Движение цены | Итог |
|---|---|---|---|
| UI | 0,5e18 | −196 bps при лимите ~−100 | частичное исполнение → `SwapSlippage` (`VolatileLPManager.sol:225`) |
| MCP | 0,2265e18 | −89,7 bps | исполняется |

Allocate владельца в тонком пуле (A2) даёт −170…−338 bps и `SwapSlippage` каждый раз.

**Влияние:**
* Recenter владельца в тонком пуле откатывается on-chain без предсимуляции и за газ.
* Recenter/move оператора через MCP с autoBalance откатываются `SpotPriceOutOfBounds` на симуляции,
  причём имя ошибки не декодируется (U1).
* Stable pre-swap в MCP применяется без clamp и с `minLiquidity: 0n`.

**Предложение (поэтапно, без нового модуля):**
1. `RecenterModal`: `priceLimitBps: Number(slippage) || 50` (одна строка) и отрисовка `preSwap.clamped`.
2. Сделать `priceLimitBps` **обязательным** в типе гарда `recenterPreSwap`, чтобы компилятор ловил
   таких вызывающих.
3. `buildVolatileAllocRow`: всегда ограничивать `maxPreSwapIn({toleranceBps: 2*slip, use: 0.9})`, а для
   оператора — ещё и спот-допуском. Вынести `bound()` как `preSwapLimit(guard)` в `spotGuard.ts`.
4. MCP: `oracleReference` возвращает `maxSpotDeviationBps` (и `maxDeviationBps`). `rangeFor` / приватный
   `operatorContext` отдают его, и `proposeRecenter` (`:314`), `proposeMove` (destination, `:432`) и
   allocate передают `spotToleranceBps` только для не-владельца. В summary выводить `clamped`.

**Усилие:** шаг 1 — S, всё вместе — M. **Риск:** своп после clamp балансирует меньше; планировщик это
уже умеет (короткая сторона остаётся idle).

### R5 — revert — Новый диапазон оператора в allocate центрируется по пулу, а не по референсу (UI и MCP)
*Срезы: A5-1, A3-2, пропущенные пункты критиков A5 и A3.*

**Где:**
* `src/components/manager/VolatilePoolTile.tsx:97-99`;
* `mcp/write.ts:201-229,633-636`;
* `mcp/ticks.ts:20-25`;
* `tasks/task_130…md:100-101`;
* `VolatileLPManager.sol:290`;
* `ChainlinkPriceOracle.sol:375-378`.

**Доказательство:**
```ts
const seed = useMemo(() => (tick !== undefined ? rangeAroundTick(pc.key.tickSpacing, tick) : undefined), …) // UI
const band = rangeAroundTick(li.tickSpacing, price.tick); const tickLower = li.tickLower ?? band.tickLower; // MCP
```
Контракт на каждом add вызывает `_guardOp(byOwner, key, true, 0, 0, tl, tu)` →
`int24 mid = (tickLower+tickUpper)/2; … > maxMidOffsetBps ⇒ PositionOffReference`. На Arbitrum
`maxMidOffsetBps` = 10.

Чётное число spacing ставит середину на кратное spacing рядом с тиком *пула*. Даже при pool == ref на
spacing 60 середина уходит до 30 тиков. В task_130 сказано, что `defaultRecenterRange` обслуживает
propose_allocate, но это неверно: allocate его не вызывает.

MCP `proposeAllocate` не читает ни владельца, ни референс, и не имеет отказа `operator_no_oracle_feed`.

**Влияние:**
* Оператор, открывающий новую volatile-позицию (dApp или агент), по умолчанию получает диапазон, который
  контракт отвергает.
* В UI preflight покажет причину, но в Lite-режиме нечем её исправить. В MCP — анонимная ошибка симуляции.
* Пропущено аналитиками (critic A5): **top-up или adoption дрейфнувшей позиции** оператором тоже
  отвергается (`_guardOp` проверяет *существующий* диапазон). Ни UI (`VolatilePoolTile.tsx:141` topUps,
  SAME_BAND adoption), ни MCP (`positionOnRange`) не проверяют mid-offset. В плитке нет предупреждения о
  mid-offset, которое есть в модалках.
* Stable operator allocate в MCP тоже не проверяет спот (`StableLPManager.sol:214`).

**Предложение:**
* Для оператора засевать диапазон через `defaultRecenterRange(tick, 0, 200*spacing, spacing, ref.tick)`:
  в UI (`ref` уже загружен в `:79`) и в MCP `buildLeg` через существующий `Writer.rangeFor`. Отказы
  `operator_no_oracle_feed` / `operator_range_off_reference` получаются бесплатно.
* Ввести приватный `Writer.operatorContext(manager,key)` → `{byOwner, ref}` для allocate, recenter и move.
  Владелец читается одним способом: `managerOwner` и `cfg.owner` семантически совпадают, оба — это
  `ownerOf(1)`.
* Владелец остаётся на `rangeAroundTick`.
* Добавить предупреждение о mid-offset для topUps и adoption. Отказ `operator_spot_off_reference` в MCP.
  Clamp pre-swap агента для оператора.
* Исправить абзац «Where it is used» в task_130.
* Перед слиянием проверить, что SAME_BAND-adoption с перекрытием 0,9 не подхватит смещённую позицию.

**Усилие:** M. **Риск:** меняется дефолтный диапазон allocate для оператора; промпты агента могли на это
рассчитывать. Путь владельца не затронут.

### R6 — revert — MCP Stable allocate считает `minLiquidity` по выдуманному диапазону; `rangeOf` читаем
*Срезы: A2-6, A3-3 (money→revert), A5-8, пропущенные пункты критиков A2 и A3.*

**Где:**
* `mcp/write.ts:633-636,663-673,257-258`;
* `src/lib/planner/allocate.ts:176-183`;
* `src/lib/types.ts:57-62`;
* `src/lib/planner/rangeGuard.ts:5-9`;
* `StableLPManager.sol:60,184,217`;
* `abi/StableLPManager.ts:738`;
* `UniLens.sol:184-194`.

**Доказательство:**

Для Stable-ноги в `planAllocLeg` подаются тики `rangeAroundTick(spacing, price.tick)`. Контракт их
игнорирует и чеканит по `rangeOf[poolId]`, зафиксированному на init. Сам планировщик говорит, что так
делать нельзя: «the floor below is left at zero rather than derived from a guessed range»
(`allocate.ts:178-181`).

Комментарии «internal mapping with no getter» устарели: `mapping(PoolId => Range) public rangeOf;` и
`UniLens.stableRanges(manager)` есть в ABI.

Воспроизведено: реальный `[-100,100]`, tick 20 → угаданный `[-80,120]`, minLiq 996,5e9 > realL 835e9,
итог revert. Tick 5 — тоже revert. На `[-50,50]` порог равен 0,498 от реального L.

**Влияние:**
* Агент не может сделать allocate в Stable-пул, цена которого сдвинулась на несколько тиков: получает
  `MinLiquidityNotMet` на propose.
* В узком случае защита фиктивна. Money критик отклонил: для оператора `_guardSwap` проверяет спот.
* Summary MCP показывает выдуманный диапазон как диапазон ноги.
* UI из-за ложного комментария тоже работает без диапазона (порог 0, раскладка пополам, без детекции
  выхода из диапазона), хотя диапазон доступен одним чтением.

**Предложение:**
* Ввести `Reader.stableRange(manager, poolId)`: сначала `UniLens.stableRanges`, затем `rangeOf(poolId)`
  в try/catch для старых клонов, затем открытая позиция с `salt == poolId`, иначе `undefined` (порог 0,
  как в UI).
* Тики агента для Stable отвергать с `stable_range_fixed`. В summary — реальный диапазон.
* Исправить `types.ts:57-62` и `rangeGuard.ts:5-9`.
* Follow-up: `useStableRanges` на странице allocate (task_030 §3). Он же снимает ограничение R2
  «диапазон известен только при top-up».
* Сначала проверить, что задеплоенный lens отдаёт `stableRanges`.

**Усилие:** S–M. **Риск:** для старых менеджеров остаётся fallback с порогом 0.

### R7 — revert — Пред-симуляция покрывает 2 из ~15 записей UI
*Срезы: A1-4, A4-3 (понижен), A4-5 (понижен), пропущенный пункт критика A6.*

**Где:**
* `src/hooks/usePreflight.ts:13-17,47-68`;
* единственные потребители: `useVolatileAllocate.ts:15-34`, `useMove.ts:24-50`;
* без предсимуляции: `useAllocate.ts:13-27`, `useFeeActions.ts:18-21`, `useRecenter.ts:13-16`,
  `useWithdraw.ts:12-21`, `useCreateManagerBase.ts:51-60`;
* `node_modules/viem/_esm/actions/wallet/sendTransaction.js:92-126`.

**Доказательство:**
* Для json-rpc-аккаунта viem сразу шлёт `eth_sendTransaction`, без estimate или simulate.
* wagmi `writeContract` тоже не симулирует.
* Оракульные ошибки есть только в `abi/ChainlinkPriceOracle.ts`. `TickNotMultipleOfSpacing` нет ни в
  одном ABI.
* Stable operator pre-swap откатывается *внутри* оракула (`BaseLPManager.sol:351-357`).
* Шаблон слияния в хуках дословно повторяется:
  ```ts
  isPending: status.isPending || pre.simulating, error: pre.error ?? status.error,
  reset: () => { pre.clear(); status.reset(); }
  ```

**Влияние:** откаты R2 (Stable, recenter), R4 (`SwapSlippage` в recenter) и операторские гарды приходят
пользователю как «likely to fail» без имени, а после отказа — как «User rejected». Если транзакция всё же
смайнилась, откат ещё и молчаливый (R1).

Критик A4 уточнил: обёртка, которая заново декодирует `.raw` в `useTxStatus`, *не* заменяет предсимуляцию.
Большинство браузерных кошельков возвращают только отказ, без revert data.

**Предложение:**
* Перенести preflight в `useTxStatus`: `guard(to, data)` поверх `client.call` от аккаунта с декодированием
  по общему `REVERT_ABI` (U1), `isSimulating` отдельно от `isPending`, общий `reset`.
* Раскатывать по риску: recenter, Stable `allocate`/`allocateFrom`/`reinvest`, `withdrawTo`/idle swap.
  Claim, setOperator и create — позже или никогда.
* Форма «call → writeContract»: `sendTransaction` с теми же байтами терял бы типизированные `variables`,
  на которые опирается `useFeeActions`.

**Усилие:** M. **Риск:** +1 `eth_call` на запись (~100–300 мс). При отсутствии client или account
preflight пропускает запись (fail-open, задокументировано).

### R8 — revert — RecenterModal: CTA игнорирует собственные гарды; `reset()` в эффекте по `centreOn`
*Срез: A1-6 (понижен по вероятности, severity revert сохранена).*

**Где:** `src/components/manager/RecenterModal.tsx:56-68,101-108,212-216`; ср. `MoveModal.tsx:88-108`.

**Доказательство:**
```ts
useEffect(() => { … setSlippage("50"); reset(); }, [open, position?.salt, centreOn]);
disabled={!preview || busy}   // не учитывает ref.isLoading / noOracle / offsetTooFar
```

**Влияние:**
* Оператор может подписать recenter, про который модалка сама уже пишет, что он откатится
  (`PositionOffReference`, `OperatorSwapGuardRequired`). Предсимуляции у recenter нет, так что это
  платный и предсказуемый откат.
* Гонка с `reset()`: клик в первую секунду, пока грузится референс, сбрасывает мутацию и теряет hash;
  появляется возможность отправить второй recenter. Вероятность низкая: у `useOracleReference` нет
  `refetchInterval`.

**Предложение:**
* Вынести `reset()` в отдельный эффект по `[open, position?.salt]`, как в `MoveModal.tsx:88-94`.
  Пересев по `centreOn` намеренный, его оставить.
* Добавить в `disabled` условие `|| (!isOwner && (ref.isLoading || noOracle || offsetTooFar))`.
  То же в MoveModal как страховка.
* Добавить спот-уведомление `spotBlocked` (см. U6).

**Усилие:** S. **Риск:** низкий.

### R9 — revert — Спот-clamp не учитывает, где пул уже стоит относительно референса
*Срез: A5-3.*

**Где:**
* `src/lib/planner/spotGuard.ts:17-50`;
* `volatileAllocate.ts:287-291`;
* `recenter.ts:137-138`;
* `VolatilePoolTile.tsx:82-85`;
* `RecenterModal.tsx:104-108`;
* `MoveModal.tsx:153-157`;
* `ChainlinkPriceOracle.sol:387-406`.

**Доказательство:** бюджет `maxPreSwapIn` = `frac(toleranceBps)*use` (use 0,5) и отсчитывается от
*текущей* цены пула. Комментарий это признаёт: «the pool may already be part of the way there». Контракт
сравнивает цену *после* свопа с референсом (`_deviationBps(poolPrice, refPrice) > maxSpotDeviationBps`).

Пример: допуск 45 bps, пул уже на 30 bps в сторону свопа, clamp разрешает ещё 22,5, итог 52,5 и откат.
RecenterModal и MoveModal вообще не показывают, что пул уже вне спот-границы.

**Влияние:** recenter, move и allocate оператора откатываются `SpotPriceOutOfBounds` после правильно
подобранного свопа. Касается только оператора; у allocate и move есть предсимуляция.

**Предложение:**
* Добавить знаковый `spotOffsetBps(sqrtPriceX96, refTick)` в `lib/oracleReference.ts` рядом с
  `midOffsetBps` (заменит inline-формулу в `VolatilePoolTile.tsx:84`).
* Сделать бюджет `maxPreSwapIn` направленным: tolerance − offset (в сторону свопа), 0 если уже за границей,
  запас ≥1–2 bps.
* Добавить уведомление `spotBlocked` в модалки.

**Усилие:** M. **Риск:** запас зависит от свежести референса (см. U6).

---

## 2. Кластеры — ux

### U1 — ux — Декодирование revert: MCP не называет оракульные, PositionMath- и v4-ошибки; два декодера на трёх наборах ошибок
*Срезы: A3-1 (revert), A4-1, A6-8, A4-2 (maint), A4-4, A4-7, A4-8, A4-11, A1-5, A4-6 (часть), пропущенные пункты критика A4. Два из трёх критиков поставили ux: симуляция на propose, газ не тратится. Ставим первым в ux, потому что это UI↔MCP-расхождение, которое питает R4–R6.*

**Где:**
* `mcp/write.ts:52-61,131-133`;
* `src/hooks/usePreflight.ts:13-32`;
* `src/lib/errors.ts:16-20,31,36,47-49`;
* `mcp/plugin/skills/envelop-mcp-lp/references/errors.md:13-15,36,45-72`;
* `mcp/server.ts:111-112`.

**Доказательство:**
```ts
// write.ts:57
errorName = revert.data?.errorName ?? (typeof revert.reason === "string" ? revert.reason : undefined);
// abiFor: StableLPManagerAbi | VolatileLPManagerAbi — без оракульных и библиотечных ошибок
```

Прогон на viem 2.55.17: `ContractFunctionRevertedError({abi: VolatileLPManagerAbi, data: SpotPriceOutOfBounds})`
даёт `{errorName: undefined, reason: undefined, signature: '0x165145bb'}`, а `friendlyError` — «Something
went wrong».

Прочие дефекты:
* `Error("STF")` превращается в `errorName: "Error"` с потерей причины. Пустые данные дают
  `errorName: "execution reverted"`. Селектор отбрасывается.
* `preflightError` возвращает `new Error(…${errorName})` без `cause`: теряются args
  (`MinLiquidityNotMet(got,min)`) и `Error(string)`.
* `REVERT_ABI` включает только `TickNotMultipleOfSpacing`, хотя `requireValidTickRange` бросает ещё
  `InvalidTickRange` и `TickOutOfRange`.
* v4 `PriceLimitAlreadyExceeded` (0x7c9c6e8f, `Pool.sol:322-336`) нет нигде.
* `/Unauthorized/` ловит OZ `OwnableUnauthorizedAccount` оракула и советует «connect an operator».
* Комментарий `errors.ts:47-49` («MCP still hands its agent the decoded errorName») ложен и ссылается на
  устаревшие строки.
* `errors.md` перечисляет несуществующий `Unauthorized` и не перечисляет `SpotPriceOutOfBounds`,
  `PositionOffReference`, `OperatorOpsPerTx` и тройку тиковых ошибок.
* 121 тест (`errors.test.ts`, `usePreflight.test.ts`) зелёный, но проверка «declared in a synced ABI»
  объединяет четыре ABI и поэтому не ловит пробел в ABI, по которому идёт декодирование.

**Влияние:** агент получает `errorName: undefined` и «try again» ровно на тех ошибках, где плейбук говорит
«Never retry in a loop». UI и MCP расходятся в ответе на один и тот же revert.

**Предложение:**
* Один модуль `src/lib/revertAbi.ts`, без `"use client"`: `REVERT_ABI` = объединение ошибок Stable и
  Volatile, ошибки `ChainlinkPriceOracleAbi`, тройка PositionMath, `PriceLimitAlreadyExceeded`,
  `CurrencyNotSettled`. Использовать его в `usePreflight` и в MCP-декодере.
* В MCP `simulateContract` оставить ABI менеджера (типизация), а при `data === undefined` заново
  декодировать `revert.raw` по `REVERT_ABI`.
* `decodeRevert` возвращает `{errorName (кроме Error/Panic), selector, reason}`. `SimulateError` и
  `handle()` пробрасывают `selector` и `reason`.
* `preflightError`: `new Error(msg, {cause: e})` плюс текст `Error(string)` и `Panic`.
* `FRIENDLY`: добавить `PriceLimitAlreadyExceeded` в строку `SwapSlippage`; сузить `/Unauthorized/` до
  `/\bUnauthorized\(|NotAuthorized|NotOwnerNFT/`.
* Поправить `errors.ts:47-49` (без номеров строк) и таблицу в `errors.md`.
* Тест реальной формы: `encodeErrorResult`, затем `ContractFunctionRevertedError` с тем ABI, который
  действительно используется, затем `friendlyError` не падает в fallback. По тесту на каждую оракульную и
  PositionMath-ошибку и один MCP-тест `SimulateError.errorName === 'SpotPriceOutOfBounds'`.
* Кодогенерацию `abi/errors.ts` из `sync-abi` и переписывание FRIENDLY на `Record<name,…>` — **не делать**
  (см. §5).

**Усилие:** S. **Риск:** низкий. Декодирование не меняет calldata и `computeIntentId`.

### U2 — ux — MCP execute: коды отказов и «залипший» intent
*Срезы: A3-6, A4-9, пропущенные пункты критика A4.*

**Где:** `mcp/server.ts:578-583,106-115`; `mcp/write.ts:536-537,571-588,700-713`.

**Доказательство:**
* `if (!intent) throw new Error(`No proposed intent …`)` в `handle()` превращается в `internal_error`.
  Документированный `intent_not_found` (`write.ts:537`) недостижим.
* `intent.broadcast = { at: Date.now() }` выставляется *до* `signer.writeContract`. С локальным аккаунтом
  revert на pre-send estimateGas доказывает, что ничего не ушло в сеть. Тем не менее intent остаётся
  помеченным broadcast без hash, и следующий execute отвечает `intent_already_broadcast` («check that
  transaction») для несуществующей транзакции.
* Сам revert приходит как `internal_error` с сырым дампом viem.
* `simulate()` глотает сбой `estimateContractGas` (`catch { gas = undefined }`).

**Влияние:** агента отправляют разбираться с конфигом, RPC или keystore, а после залипшего intent — ждать
транзакцию, которой нет.

**Предложение:**
* `server.ts:581`: заменить на `PolicyError("intent_not_found")`.
* Обернуть send: если в дереве ошибок есть `ContractFunctionRevertedError` или
  `EstimateGasExecutionError` (с локальным аккаунтом это доказанно до broadcast), декодировать как в U1,
  бросить `SimulateError`/`send_reverted` и сделать `store.delete(intent.id)`. Прочие ошибки сохраняют
  текущую логику маркера.
* Предупреждение в plan, если gas estimate упал.
* Серверный тест.

**Усилие:** S. **Риск:** нельзя трогать порядок «маркер до отправки» для прочих ошибок.

### U3 — ux — Claim/Reinvest: ошибка рисуется за собственной модалкой
*Срез: A1-3 (ценная половина по мнению критика).*

**Где:** `src/app/manager/[chainId]/[address]/page.tsx:53-55,87-91,275`;
`src/components/manager/ClaimFeesModal.tsx:24,35,72,146`; `Modal.tsx:17`.

**Доказательство:** модалка — `fixed inset-0 z-[80]`, единственный показ ошибки —
`page.tsx:275 {fees.error && …friendlyError(fees.error)}` под ней. `ClaimFeesModal` получает `busy`, но не
`error`. «Confirm in wallet…» показывается на весь `busy`.

**Влияние:** отказ кошелька или ошибка декодирования невидимы, пока модалка открыта. Старый `fees.error`
переживает повторное открытие.

**Предложение:**
* Передавать в модалку `error`, `isPending`, `isConfirming` и рисовать ошибку внутри.
* Подписи: «Confirm in wallet…» против «Collecting…».
* Вызывать `fees.reset()` при смене `claimTarget`.
* Общий `<TxFeedback>` (error | RevertNotice | receiptError) вводить только вместе с R1, иначе он рендерит
  флаг, который никогда не бывает true.

**Усилие:** S. **Риск:** нет.

### U4 — ux — Устаревшие ошибки при повторе
*Срез: A1-9.*

**Где:** `src/hooks/useWithdrawFlow.ts:153,159-168`; `VolatileAllocate.tsx:146,293`; `usePreflight.ts:61-66`.

**Доказательство:** `if (idleHook.reverted) idleHook.reset(); if (posHook.reverted) posHook.reset();`.
Поскольку `reverted` никогда не true (R1), этот код сейчас не сбрасывает ничего. `VolatileAllocate` никогда
не вызывает `reset`, а ошибка preflight живёт до следующего `preflight()`.

**Влияние:** уведомление описывает прошлую попытку ровно в тот момент, когда пользователь решает, повторять
ли.

**Предложение:**
* `startSequence` безусловно вызывает `idleHook.reset(); posHook.reset();`.
* `VolatileAllocate` вызывает `reset()` в обработчиках суммы и строки, когда есть `error`.
* Ждать R7 не нужно.

**Усилие:** S.

### U5 — ux — Create manager: `createdAddress` — это предсказанный адрес, а не доказанный receipt'ом
*Срез: A1-7 и пропущенный пункт критика A1.*

**Где:** `src/hooks/useCreateManagerBase.ts:25-44,76`; `CreateManagerModal.tsx:159-166,511-514,546`;
`LPManagerFactory.sol:100-108,168,173-177`.

**Доказательство:** `createdAddress: receipt.data?.status === "success" ? predictedAddress : undefined`.
Nonce читается живым запросом (staleTime 30 с), при этом кто угодно может его сдвинуть (natspec фабрики).
`useOnConfirmed(isConfirmed && !!createdAddress, …)` не сработает, если `predictQ` в этот момент
перезапрашивается.

**Влияние:** редко, но на экране успеха можно скопировать или открыть неверный адрес (пустой или чужой
клон). Деньги, отправленные на недеплоенный адрес, застрянут.

**Предложение:**
```ts
parseEventLogs({abi:[ENVELOP_DEPLOYMENT_EVENT], logs: receipt.data.logs})
  .find(l => isAddressEqual(l.address, factory))?.args.proxy
```
Константа уже есть в `managers.ts:28`. `predictedAddress` остаётся только для превью.

**Усилие:** S.

### U6 — ux — Гарды оператора, которые клиент не моделирует: свежесть фида, `maxDeviationBps`, спот-предупреждение для Stable
*Срезы: A5-5, A5-6, A5-9 (все понижены с revert).*

**Где:**
* `src/hooks/useOracleReference.ts:67-77`;
* `mcp/reads.ts:225-239`;
* `ChainlinkPriceOracle.sol:300-302,327-351,420-445`;
* `allocateRow.ts:124-127`;
* `StableLPManager.sol:186-194,214-215`.

**Доказательство:**
* `answer = r.result[1]`: `updatedAt` игнорируется, хотя `FeedInfo.heartbeat` есть. Контракт отвечает «no
  opinion» при устаревшем, будущем или приколоченном circuit-breaker'ом ответе и при лежащем sequencer'е,
  а оператор в этом случае получает `OperatorSwapUnverified`.
* `maxDeviationBps` (100 bps на деплое) нигде не используется при планировании. На пуле с комиссией 1%
  сама комиссия съедает весь бюджет.
* В Stable allocate нет ни `isOwner`, ни `useOracleReference`, ни `maxPreSwapIn`.

**Влияние:** откат нельзя предотвратить на клиенте, но можно заменить непрозрачный revert ранним понятным
отказом.

**Предложение:**
* Проверка свежести (по времени цепи) в общем помощнике референса. `rangeFor` бросает
  `operator_oracle_stale`, модалки показывают уведомление в духе `noOracle`.
* Нести `maxDeviationBps` в гарде оператора и предупреждать, когда fee + |pool−ref| + ~slip ≥ бюджета.
  Свопы из-за этого *не* уменьшать.
* Stable: `spotToleranceBps` в `buildAllocLeg` для оператора и `spotBlocked` на странице allocate. Низкий
  приоритет: стейбл-пулы глубокие.

**Усилие:** S–M.

### U7 — ux — Stable allocate отдаёт каждой строке весь idle
*Срез: A2-7.*

**Где:** `src/app/manager/[chainId]/[address]/allocate/page.tsx:256-257`; `idleBudget.ts:5-17`;
`allocateRow.ts:100-113`.

**Доказательство:** `idle0={idle[pc.key.currency0.toLowerCase()] ?? 0n}` передаётся в каждую `AllocRow`.
`splitIdleAcrossRows` используется только в `VolatileAllocate.tsx:139`.

Пример критика: USDC 60 / USDT 60, по $60 на USDC/USDT и на USDT/DAI. Строка A расходует 29 USDT,
строка B — 59 USDT, итого 88 > 60, и пакет блокируется, хотя финансируемый план существует.

**Влияние:** кнопка заблокирована с «Planned amounts exceed idle». Плохой транзакции не будет.

**Предложение:** `splitIdleAcrossRows` с `price: 1` для стейблов. Проверить совпадение модели «доля по
сторонам» с 97%-ным буфером `buildAllocLeg` и написать тест на двух пулах с общим токеном.

**Усилие:** S.

### U8 — ux — Move срезает освобождённые суммы на фиксированные 50 bps, а withdraw документирует 150 bps
*Срез: A2-8 (revert→ux, не воспроизведено).*

**Где:** `src/lib/planner/move.ts:93-95,161-162`; `withdraw.ts:54-84`.

**Доказательство:** `const FREED_MARGIN_BPS = 50n` — «the same figure the other planners use for
slippage». В withdraw объяснено, что состав позиции смещается с плечом (~5× на ±20%), и заложено 150.

**Влияние:** move из узкого исходного диапазона незаметно доплачивает из idle (H-6) или откатывается на
settle, если idle не хватает.

**Предложение:** общая именованная константа `COMPOSITION_DRIFT_BPS` с обоснованием. Точный вариант —
минимум `getAmountsForLiquidity` по полосе; для него нужны тики источника в `MoveSource` (M).

### U9 — ux — Optimize взвешивает пулы по сырому L между разными парами и decimals
*Срез: A2-13. Известно из task_048, задача так и не заведена.*

**Где:** `src/lib/planner/waterfill.ts:44-52`; используется из `optimizeAllocate.ts:41,56` и из volatile.

**Доказательство:** `pools.map((p) => Number(p.liquidity > 0n ? p.liquidity : 0n) / t)`. L растёт как
√10^(dec0+dec1): у DAI/USDC он примерно в 1e6 раз больше, чем у USDC/USDT, при той же глубине.

**Предложение:** минимум — нормировать L на 10^((dec0+dec1)/2). Лучше — вес по USD-стоимости активной
ликвидности.

**Усилие:** S–M. **Риск:** меняется вывод Optimize, снапшоты нужно обновить.

### U10 — ux — MCP: явные тики не валидируются; одиночный тик в allocate смешивается с полосой
*Срез: A3-10.*

**Где:** `mcp/write.ts:300-303,419-422,635-636`; `src/lib/types.ts:30-36`;
`references/tools.md:103,110-111`.

**Доказательство:** `li.tickLower ?? band.tickLower` — половина диапазона от агента, половина по
умолчанию, без предупреждения. Recenter и move одиночный тик молча игнорируют. Проверки `lower < upper` и
кратности spacing нет. Некратный тик даёт `TickNotMultipleOfSpacing`, который не декодируется (U1).

**Предложение:** хелпер `explicitRange(lower?, upper?, spacing)` → `PolicyError('invalid_range')` в трёх
propose.

**Усилие:** S.

### U11 — ux — TTL intent задан одним числом блоков для всех сетей
*Срез: A3-11 (money-формулировка отклонена).*

**Где:** `mcp/config.ts:79-83,210`; `mcp/write.ts:558-565,728-729`.

**Доказательство:**
```ts
chains[chainId] = { …, intentTtlBlocks: data.intentTtlBlocks }
```
200 блоков — это ~40 мин на mainnet и ~50 с на Arbitrum. Блок `createdBlock` читается *после* simulate.

**Влияние:** на Arbitrum intent истекает посреди цикла одобрения человеком.

**Предложение:** необязательный per-chain `intentTtlBlocks` в `ChainSchema` (для mainnet ~10). Читать блок
до simulate. TTL по времени — по желанию.

**Усилие:** S.

---

## 3. Кластеры — maintenance

### M1 — maint — Плумбинг записи: 3 рукописные копии `useTxStatus`, 2 одинаковых fee-хука, 2 сборщика Transfer-результатов
*Срезы: A1-2, A1-10, A1-8.*

**Где:**
* `useDeposit.ts:12-46`, `useCreateManagerBase.ts:48-77`, `useOperators.ts:49-87`;
* `useFeeActions.ts:10-29` против `useVolatileFeeActions.ts:10-21`;
* `page.tsx:53-55,87-102`;
* `useAllocateFlow.ts:29,35-64` против `useWithdrawFlow.ts:33,50-71`.

**Доказательство:**
* `const hash = erc20.data ?? send.data` без взаимного `reset`: устаревший hash или ошибка ERC-20
  перекрывает нативный депозит.
* `claimFees(bytes32)` объявлен в `StableLPManager.sol:249` и `VolatileLPManager.sol:151` с одинаковым
  селектором, но страница монтирует оба хука.
* `usePublicClient()` вызывается без `chainId` в обоих сборщиках.

**Предложение:**
* Копии перевести на `useTxStatus` (вместе с R1).
* `useDeposit`: две строки `reset` сейчас и обёртка с `sendTransaction`.
* Удалить `useVolatileFeeActions`, сохранив `pendingFn` для выбора toast.
* `usePublicClient({ chainId })` в обоих flow; после R1 брать `receipt.data.logs` из `useTxStatus`.

**Усилие:** S.

### M2 — maint — Три значения одного `slippageBps` и магическое `2 *`
*Срезы: A2-4, A5-10.*

**Где:** `allocate.ts:201-210`; `volatileAllocate.ts:80-84`; `recenter.ts:139-141`; `spotGuard.ts:4-5`.

**Доказательство:**
* `swapPriceLimit` масштабирует √P: «50» ≈ 100 bps цены.
* `shiftSqrtPrice` масштабирует цену.
* `minAmountOut` — это выход.
* `recenterPreSwap` склеивает их вручную литералом `bound(2 * priceLimitBps, 0.9)`.

По отдельности всё согласовано, но знание живёт только в комментариях. R4 — прямое следствие: UI Recenter
просто забыл передать параметр.

**Предложение:** модуль `planner/priceBand.ts`: `shiftSqrtPrice`, `swapPriceLimit` (параметр
переименовать в `sqrtBps`), `marginalPriceMoveBps(slip)=2*slip` вместо литерала, unit-тест на соотношение
~2×. **Ни одного числового изменения.**

**Усилие:** S.

### M3 — maint — Константы и хвост pre-swap-гарда копируются
*Срезы: A2-10, A2-5 (шаг 2).*

**Где:**
* `?? 50` / `= 50`: `allocate.ts:218,238`, `allocateRow.ts:60`, `volatileAllocate.ts:121`,
  `recenter.ts:159`, `move.ts:189`;
* `"50"` как локальный state в 5 компонентах;
* `Q96`: `allocate.ts:8`, `volatileAllocate.ts:33`, `spotGuard.ts:12`;
* `97n` литералом в `allocateRow.ts:75-76` против `LP_NUM`;
* блок `priceLimit + minAmountOut` дословно в `volatileAllocate.ts:132-138` и `recenter.ts:172-178`;
* балансирующий своп считается тремя способами (`buildVolatileAllocRow`, `recenterPreSwap` на float,
  Stable — полный `need1` вместо дефицита).

**Предложение:**
* `planner/constants.ts`: `DEFAULT_SLIPPAGE_BPS`, `LP_BUFFER`.
* `guardPreSwap(...)` для volatile allocate, recenter и Stable-override (`allocateRow.ts:124-128`,
  `write.ts:674-682`).
* `v4math.ts` не делать (лишний churn).
* Общий `planBalancingSwap` и своп только дефицита в Stable — позже и по желанию (L).

**Усилие:** S.

### M4 — maint — Оценщики выхода свопа и haircut withdraw с фиксированными +15 bps
*Срезы: A2-9, A5-11 (revert→maint).*

**Где:** `withdraw.ts:29-47`; `volatileAllocate.ts:52-58`; `idleSwap.ts:96-105`.

**Доказательство:** `otherToStable` ≡ `estimateSwapOut(sqrtP, !sIs0, x, 0)`.
`withdrawHaircutBps = slippageBps + 15` — «0.3%-pool assumption». `idleSwap` уже использует реальную
`fee/100`. На пулах 0,3% и 1% недостачу молча поглощает запас дрейфа в 150 bps.

**Предложение:** `withdrawHaircutBps(slip, feePips)` = slip + ceil(fee/100) по ключу каждой позиции;
`otherToStable` через `estimateSwapOut`. In-tick quote — отдельная фича.

**Усилие:** S. **Риск:** MAX/Available уменьшается на 15–85 bps на дорогих пулах.

### M5 — maint — Контекст оператора и чтение оракульного референса продублированы между UI и MCP
*Срезы: A3-7 (понижен, посылка частично неверна), A5-12, пропущенный пункт критика A5.*

**Где:**
* `mcp/write.ts:157-198,291-295,414`;
* `useOracleReference.ts:33-89` против `mcp/reads.ts:209-240`;
* `RecenterModal.tsx:56-62,106-108`, `MoveModal.tsx:74-75,105,155-157`;
* `VolatilePoolTile.tsx:83-84`;
* `oracleReference.ts:37,47`.

**Доказательство:**
* Одна цепочка lens → feeds → `latestRoundData[1]` → `referenceTick` написана дважды и уже разошлась:
  MCP теряет `maxSpotDeviationBps`, а хук не фильтрует нулевой aggregator, как `reads.ts:216`.
* Формула спот-отклонения записана inline.
* Mid-offset на клиенте считается как float от округлённого ref-тика, а контракт делает trunc и floor.
  Погрешность ≤1 bps.

**Предложение:**
* Чистая `oracleReferenceFromStatus(...)` в `lib/oracleReference.ts` для хука и Reader. Это общий шов для
  R4, R9 и U6.
* `spotOffsetBps` рядом с `midOffsetBps`.
* Для решения «принять/отвергнуть» в `rangeFor` — floor и неокруглённый ref.
* React-хук `useOperatorContext` отложить.

**Усилие:** M.

### M6 — maint — Учёт spend в MCP: пять рукописных литералов и три разных смысла
*Срез: A3-8.*

**Где:** `mcp/write.ts:237-247,328-337,458-467,487-496,514-523`; `policy.ts:163-192`.

**Доказательство:**
* Recenter подаёт основную сумму *до* свопа и ещё прибавляет `swapAmountIn`, то есть проданная сторона
  считается дважды.
* Move подаёт сжатые суммы назначения после свопа.

**Влияние:** recenter бывает строже по `amount_exceeds_cap`, чем эквивалентный move. Это консервативно,
не дыра.

**Предложение:**
* В `proposeRecenter` — `swapAmountIn: 0n`.
* В `proposeMove` — освобождённые суммы источника.
* Тест «recenter ≡ полный move».
* Строку в CHANGELOG.

**Усилие:** S.

### M7 — maint — MCP execute: тройная симуляция и оценка газа
*Срез: A3-12.*

**Где:** `mcp/write.ts:571,580-587,687-715`.

**Доказательство:** `simulate()` вызывает `simulateContract` + `estimateContractGas`, газ отбрасывается,
потом `writeContract` оценивает газ ещё раз. Всё это внутри per-chain lock на лимитированном провайдере.

**Предложение:** флаг `simulate({estimate:false})` в execute, либо передавать найденный `gas` с запасом.

**Усилие:** S.

### M8 — maint — Мёртвый код планировщиков
*Срез: A2-12.*

**Где:** `withdraw.ts:240-274` (`planWithdrawSimple`), `:294-302` (`sumSide`), `:98,114`
(`void dec; // kept for API compatibility`); `volatileAllocate.ts:370-372` (`rangeMatchesPosition`).

**Предложение:** удалить вместе с тестами; убрать `dec` из аргументов и двух вызовов в `withdraw/page.tsx`.

**Усилие:** S. **Риск:** нет (grep по `mcp/` чист).

### M9 — maint — `tickFromSqrtPriceX96` на float
*Срез: A2-11 (ux→maint).*

**Где:** `src/lib/format.ts:135-147`.

**Доказательство:** `Math.floor(Math.log(price)/Math.log(1.0001))` ошибается на 1 тик ровно на границах
тиков (8109 из 16217 точных границ). На практике это редкость.

**Предложение:** там, где под рукой есть `slot0.tick`, брать его. Bigint-бинпоиск по
`getSqrtRatioAtTick` — низкоприоритетная уборка.

### M10 — maint — Тестовая сеть tx-пути охраняет не то
*Срезы: A6-4, A6-5, A6-6, A6-7, A6-9, A6-10, A6-11, A4-6.*

**Где:**
* `mcp/write.test.ts:31-62,160-209,301-356,401-446`;
* `useWithdrawFlow.test.tsx:9-21`;
* `MoveModal.test.tsx:9-13,34,76`;
* `src/test/fixtures.ts`;
* `errors.test.ts:161-178`.

**Доказательство:**
* Все четыре MCP-обвязки заглушают `simulateContract: async () => ({ request: {} })` и приводятся через
  `as never`. `moveWriter.managerConfig()` не возвращает `owner`, хотя `write.ts:414` его читает.
* Ветка «повторная симуляция на execute падает → `writeContract` не вызван, маркер не выставлен, лимит не
  списан» не покрыта (порядок сейчас верный: `:571` раньше `:577-578`).
* `proposeAllocate`, `proposeRecenter`, `proposeClaimFees` и `proposeReinvest` не покрыты.
* У RecenterModal и VolatileAllocate тестов нет. MoveModal проверяется только с `isOwner: true`.
* В `useWithdrawFlow` поле `reverted` всегда false, а `usePublicClient` всегда undefined.
* Адрес `0xfd08…` называется FRAX в одном файле и USDT в другом; регистр смешан.

**Предложение:**
* Один execute-тест с падающей повторной симуляцией; `owner` в обвязке.
* Тесты owner/operator для recenter и allocate поверх `writerFor` (после R4 и R5).
* Два revert-кейса в `useWithdrawFlow`.
* Тесты `sqrtPriceAtAdd` (R3).
* ARB-константы в `fixtures.ts`, миграция по мере касания.
* Большой `chainSim` и lint-правило не делать (см. §5).

**Усилие:** M, распределённо.

### M11 — maint — Неиспользуемые записи FRIENDLY и устаревшие перекрёстные ссылки
*Срезы: A4-6 (a–c), A4-11. Остаток после U1.*

**Где:** `errors.ts:19,33,36,39`; `references/errors.md`.

**Доказательство:**
* `OwedExceedsDesired` мёртв, пока тип 3002 не поддержан (намеренно оставлен, task_043).
* `CurrencyNotSettled` помечен как EXTERNAL.
* `/Unauthorized/` ловит не то (см. U1).

**Предложение:** держать как есть с комментарием. Реверсивный тест ABI → (FRIENDLY | IGNORED) только для
ABI менеджера и оракула.

**Усилие:** S.

---

## 4. Приоритет

Порядок: money → revert → ux → maint. Внутри уровня расхождения UI↔MCP идут раньше чистого дублирования.

| # | Кластер | Сев. | UI↔MCP | Усилие |
|---|---|---|---|---|
| 1 | R4 Pre-swap собран из разных гардов | revert | **да** | S→M |
| 2 | R5 Operator allocate по тику пула | revert | **да** (оба) | M |
| 3 | R6 MCP Stable по выдуманному диапазону | revert | **да** | S–M |
| 4 | R3 Цена после свопа не в полосе (move / MCP allocate) | revert | **да** | S |
| 5 | R2 `minLiquidity` через L в recenter/Stable | revert | общий планировщик | M |
| 6 | R1 Откат в UI невидим, форма вывода блокируется | revert | нет | M |
| 7 | R7 Предсимуляция 2/15 | revert | нет | M |
| 8 | R8 CTA RecenterModal | revert | нет | S |
| 9 | R9 Направленный спот-запас | revert | оба | M |
| 10 | U1 Декодирование revert | ux | **да** | S |
| 11 | U2 Коды отказов MCP execute / залипший intent | ux | MCP | S |
| 12 | U10 Валидация тиков MCP | ux | MCP | S |
| 13 | U11 TTL intent | ux | MCP | S |
| 14 | U6 Свежесть фида / `maxDeviationBps` | ux | оба | S–M |
| 15 | U3 Ошибка в ClaimFeesModal | ux | нет | S |
| 16 | U4 Устаревшие ошибки при повторе | ux | нет | S |
| 17 | U5 `createdAddress` из события | ux | нет | S |
| 18 | U7 Stable idle split | ux | нет | S |
| 19 | U8 Сжатие в move | ux | общий | S |
| 20 | U9 Веса Optimize | ux | нет | S–M |
| 21 | M5 Референс оракула и контекст оператора | maint | **да** | M |
| 22 | M6 Spend MCP | maint | MCP | S |
| 23 | M7 Execute sim/estimate | maint | MCP | S |
| 24 | M1–M4, M8–M11 | maint | — | S–M |

Практическая оговорка. U1 по серьёзности стоит в ux, но он самый дешёвый и **разблокирует** R7 (общий
`REVERT_ABI` для preflight) и диагностику R4–R6. Поэтому в плане он идёт первым. R8 и шаг 1 из R4 —
однострочники, их стоит сделать сразу.

---

## 5. План задач

Одна задача = одна ветка `task/NNN-<slug>` и один MR. Номера следуют за task_133 (task_134 зарезервирован
за текущей веткой или соседней работой).

**Порядок и зависимости:**
```
135 ─┬─> 139
     └─> 142, 144
136 (независима)
137 ─┬─> 138
     └─> 139
140 ─> 141 ─> 142 ─> 145
143, 146, 147, 148 — независимы
149 — после 141/142
```

* **task_135 — Общий `REVERT_ABI` и имена ошибок в MCP** (U1, M11 частично; S).
  - Вынести `REVERT_ABI` в `src/lib/revertAbi.ts`: объединение Stable и Volatile, оракул, PositionMath ×3,
    `PriceLimitAlreadyExceeded`, `CurrencyNotSettled`.
  - `usePreflight`: `cause`, `Error(string)` и `Panic`.
  - MCP `decodeRevert`: повторное декодирование `raw`, поля `selector`/`reason`, проброс в `handle()`.
  - FRIENDLY: `PriceLimitAlreadyExceeded`, сузить `/Unauthorized/`.
  - Поправить `errors.ts:47-49` и `references/errors.md`.
  - Тесты реальной формы viem-ошибок.

  Механическая задача, не меняет ни одной транзакции, разблокирует 139 и диагностику всего остального.
* **task_136 — RecenterModal: price limit, гарды CTA, гонка `reset`** (R4 шаг 1, R8, спот-часть R9; S).
  - `priceLimitBps: Number(slippage)||50`, обязательный `priceLimitBps` в типе гарда `recenterPreSwap`,
    отрисовка `clamped`.
  - `disabled` для оператора при `ref.isLoading || noOracle || offsetTooFar`; `reset()` в отдельном
    эффекте.
  - Уведомление `spotBlocked` в Recenter и Move.
  - Первый компонентный тест RecenterModal (owner/operator).

  Хотфикс, независим.
* **task_137 — Наблюдатель receipt: revert действительно виден** (R1, M1 частично, U5; M).
  - `useTxStatus` на viem `waitForTransactionReceipt` + `receiptError`, свой `retry`.
  - Перевести `useDeposit`, `useCreateManagerBase` и `useOperators` (со взаимным `reset` в депозите).
  - `useAllocateFlow` отдаёт `reverted`.
  - `createdAddress` из `EnvelopV2Deployment`.
  - `usePublicClient({chainId})` в сборщиках результатов.
  - Переписать `useTxStatus.test` на настоящий action; revert-кейсы `useWithdrawFlow`.
  - Поправка в task_050 и текст `RevertNotice`.
* **task_138 — Показ ошибок и откатов во всех потоках** (U3, U4, R1 часть 8 потоков, M1 fee-хуки; M;
  после 137).
  - `<TxFeedback>` (error | RevertNotice | receiptError) на ~17 местах.
  - Ошибка и статусы внутри `ClaimFeesModal`, `reset` при смене цели.
  - Безусловный `reset` в `startSequence`, `reset` в `VolatileAllocate` при правке.
  - Слияние `useFeeActions` и `useVolatileFeeActions`.
* **task_139 — Предсимуляция для recenter, Stable allocate/reinvest и withdraw** (R7; M; после 135 и 137).
  - `guard(to,data)` и `isSimulating` в `useTxStatus`.
  - Раскатка на `useRecenter`, `useAllocate` (оба метода), `useFeeActions.reinvest`, `useWithdraw`,
    `useWithdrawIdle`.
  - `useVolatileAllocate` и `useMove` переходят на общий путь и теряют по ~8 строк.
  - renderHook-тесты: «preflight упал → `writeContract` не вызван», fail-open без аккаунта.
* **task_140 — Нижняя граница ликвидности по полосе цен в recenter и Stable** (R2; M).
  - Экспортировать `minLiquidityForPriceBand`/`shiftSqrtPrice` (`planner/priceBand.ts`, туда же M2 без
    числовых изменений).
  - `planRecenter` с репроекцией старой позиции (расширить `RecenterInput`) и с учётом свопа.
  - `planAllocLeg`/`planReinvestLeg` с `prices=[spot]`.
  - Property-тесты по task_133, включая откатывающиеся геометрии и односторонний recenter.
  - Подпись «price tolerance» для Stable.
* **task_141 — Прицел на цену после свопа и единые clamp'ы pre-swap** (R3, R4 шаги 2–4, M3; M;
  после 140 — те же файлы).
  - `planVolatileAllocLeg` сам выводит `sqrtPriceAtAdd` из `poolLiquidity`.
  - Потребители: MCP `buildLeg`, `planMove`.
  - `preSwapLimit(guard)` в `spotGuard.ts`.
  - Allocate владельца всегда ограничен price limit'ом.
  - MCP: `oracleReference` отдаёт `maxSpotDeviationBps`/`maxDeviationBps`; `spotToleranceBps` оператора
    в recenter, move и allocate; `clamped` в summary.
  - `DEFAULT_SLIPPAGE_BPS`, `guardPreSwap`.
* **task_142 — Диапазон оператора в allocate: центр по референсу** (R5, M5 частично; M; после 141).
  - UI `VolatilePoolTile` и MCP `buildLeg` через `rangeFor`/`defaultRecenterRange` для оператора.
  - `Writer.operatorContext` (один способ определить владельца).
  - Предупреждение о mid-offset для новой позиции, top-up и adoption.
  - Спот-отказ для Stable-оператора в MCP.
  - Поправка task_130.
* **task_143 — MCP Stable: настоящий диапазон и валидация тиков** (R6, U10; S–M).
  - `Reader.stableRange`: `stableRanges` → `rangeOf` → позиция → `undefined`.
  - `stable_range_fixed`, `invalid_range`, `explicitRange`.
  - Реальный диапазон в summary; поправить `types.ts`/`rangeGuard.ts`.
  - Follow-up: `useStableRanges` в UI (отдельно).
* **task_144 — Гигиена MCP execute** (U2, U11, M6, M7; S–M).
  - `intent_not_found`; send-time revert → `SimulateError` + удалить intent.
  - Предупреждение при упавшей оценке газа; блок до simulate.
  - Per-chain TTL.
  - Spend для recenter/move.
  - `simulate({estimate:false})` на execute.
  - Тест с падающей повторной симуляцией; `owner` в обвязке.
* **task_145 — Общий оракульный референс, направленный спот-запас, свежесть фида** (R9, U6, M5; M;
  после 142).
  - `oracleReferenceFromStatus` для хука и Reader; `spotOffsetBps`.
  - Направленный бюджет в `maxPreSwapIn`.
  - `updatedAt`/`heartbeat` → `operator_oracle_stale`.
  - Floor mid-offset для решений.
  - Предупреждение по `maxDeviationBps`; Stable `spotBlocked`.
* **task_146 — Уборка в планировщиках** (M4, M8, M9, U8; S).
  - `withdrawHaircutBps(slip, fee)`, `otherToStable` через `estimateSwapOut`.
  - Именованный `COMPOSITION_DRIFT_BPS` в move.
  - Удалить `planWithdrawSimple`/`sumSide`/`rangeMatchesPosition`/`dec`.
  - `slot0.tick` вместо float там, где он есть.
* **task_147 — Stable allocate: делёж idle между строками** (U7; S). `splitIdleAcrossRows` на странице
  Stable allocate и тест с двумя пулами и общим токеном.
* **task_148 — Optimize: веса пулов, сопоставимые между парами** (U9; S–M). Нормировать L по decimals
  (минимум) и обновить снапшоты; закрывает хвост task_048.
* **task_149 — Страховочная сеть тестов tx-пути** (M10 остаток; M; после 141/142).
  - Табличный набор owner/operator для `proposeAllocate`/`proposeRecenter`/`proposeMove`.
  - `proposeClaimFees`/`proposeReinvest` (spend).
  - MoveModal для оператора.
  - ARB-фикстуры и переименование FRAX/USDT.

---

## 6. Отклонённое и понижённое

Ни одна находка не отклонена целиком. Ниже — утверждения и предложения, которые фильтр **не** пропустил.

* **A5-7 / A3-3 / A6-7 «money».** Нулевая граница recenter не ведёт к потере денег: add считается из
  фактических дельт, а своп ограничен limit и minOut. Выдуманный Stable-диапазон для оператора прикрыт
  `_guardSwap`. Порядок execute сейчас верен, не хватает только теста. Все три понижены.
* **A6-12 как новая находка.** Stable L-граница явно отложена в task_133. Пересчёт «один тик на ±100»
  (A2-1) поднял её обратно в R2, но формулировка «тесты фиксируют ошибку» отклонена: фиксируется
  задокументированное поведение.
* **A4-2 кодогенерация `abi/errors.ts` из v4-core и переписывание FRIENDLY на `Record<name>`.** Расширяет
  поверхность вендоринга и трогает ~32 места ради малого. Хватает ручного `REVERT_ABI`.
* **A4-3 «обёртка в `useTxStatus` чинит 12 хуков».** Браузерные кошельки обычно не возвращают revert data,
  только отказ. Настоящее лечение — предсимуляция (R7).
* **A4-4 «самый вероятный откат устаревшей котировки».** Частичное исполнение даёт уже сопоставленный
  `SwapSlippage`. `PriceLimitAlreadyExceeded` бывает только если цена уже за лимитом на старте.
* **A4-6(d) «все тесты используют форму `Error(string)`».** Неверно: есть тест с вложенным
  `cause.data.errorName`, а строковая форма — это ровно то, что выдаёт `preflightError`.
* **A2-4 «minAmountOut срабатывает раньше лимита».** Не воспроизведено. Остаётся только переименование (M2).
* **A2-11 «пул часто стоит ровно на границе тика».** Редко: пересечение обычно идёт дальше.
* **A5-12 «окно ложного отказа 10,0–11,5 bps».** Реальная погрешность ≤1 bps.
* **A3-7 «владелец определяется из разных источников».** `UniLens.managerConfig.owner` = `ownerOf(1)`,
  тот же источник. Модуль `operatorGuard` для UI и MCP и новый React-хук сейчас не нужны.
* **A3-8 три именованных построителя spend.** Лишняя церемония, хватает двух точечных правок.
* **A3-11 money-риск 40-минутного TTL.** Параметры защиты заморожены и одобрены человеком, как у любой
  Uniswap-транзакции без deadline.
* **A3-12 «оценка газа на другом блоке».** Несущественно: revert между ними валит send.
* **A6-5 полный `chainSim`, A6-6 lint-правило на `const ZERO`.** Регрессии фиксируются существующими
  math-хелперами за ~15 строк; фикстуры можно чинить по мере касания.
* **A6-4 «тесты почти тавтологичны».** Сетка проверяет и ±slip/2, то есть не только точки реализации.
* **A6-1 геометрия `[-1000,1000]→[-500,1500]`.** Не воспроизвелась у критика в пределах ±10 bps. Откат
  зависит от геометрии: хуже всего у края и при смещённом центре.
* **Аналитик A5: «planMove чист».** Опровергнуто воспроизведениями A2 и A6 на тонких пулах (R3).
* **A1-6: пересев диапазона по `centreOn` как баг.** Намеренное поведение (`MoveModal.tsx:98-100`),
  ошибочен только `reset()` в этом эффекте.
* **A1-2 генерализация `useTxStatus` трекером `last: 'write'|'send'`.** Локальная обёртка в `useDeposit`
  проще.
* **A2-5 немедленная унификация `planBalancingSwap` (L).** Для остановки откатов хватает clamp'а (task_141).
* **A2-10 `v4math.ts` с реэкспортом из `allocate.ts`.** Churn без выгоды.
* **task_050 §B (диагноз «isSuccess на revert»).** Неверен для установленного wagmi. Нужна поправка, а не
  код (R1).

---

## 7. Что проверено и чисто

* **Математика v4:**
  - `getSqrtRatioAtTick` (константы, округление);
  - `getLiquidityForAmount0/1`, `getLiquidityForAmounts`, `getAmountsForLiquidity` совпадают с
    v4-periphery `LiquidityAmounts`;
  - `poolIdOf` ≡ `PoolKey.toId`;
  - `maxPreSwapIn` совпадает с тождествами `SqrtPriceMath` в пределах одного тика.
* **Граница `minLiquidityForPriceBand`** верна для фиксированных сумм: `min(L0,L1)` унимодален, минимум на
  краях полосы. Для ног без свопа всё корректно.
* **`swapPriceLimit` и `minAmountOut` согласованы между собой:** на √P-лимите средняя цена ≈ slip. Проблема
  только в документировании (M2).
* **Планировщик withdraw:**
  - exact-output, cap по доступному и дрейф 150 bps внутренне согласованы;
  - idle swap берёт комиссию один раз и по реальной ставке пула;
  - `usdToUnits` округляет вниз;
  - `splitIdleAcrossRows` (max-flow) никогда не перераспределяет больше, чем есть;
  - `fillBalanced` ограничен.
* **Salt и adoption:** `positionOnRange`/`freeSaltForRange` согласованы с правилом salt/`RangeMismatch`
  контракта и общие для UI и MCP.
* **Прочая геометрия:**
  - OpenVolatile-пулы (dynamic fee) отфильтрованы в `product.ts`, `feePips` никогда не видит `0x800000`;
  - логика нечётного и чётного числа spacing в `defaultRecenterRange` (task_130) верна для recenter и
    move в UI и MCP;
  - путь владельца везде центрируется по тику пула, как задумано.
* **ABI:** все 7 файлов `abi/*.ts` байт-в-байт совпадают с `uniswap-smart-wallet/out`. Единственный
  последующий коммит в контракты (6062d2e) меняет только комментарии. Набор ошибок Volatile — надмножество
  Stable. Коллизий селекторов в предлагаемом объединении нет.
* **Порядок FRIENDLY** (`SpotPriceOutOfBounds` выше `PriceOutOfBounds`) верен; ложных совпадений на дампе
  вызова viem нет.
* **Смена сети:** viem `writeContract` проверяет `chain` → `ChainMismatch` → `friendlyError` и
  `ChainMismatchNotice`.
* **approve/allowance отсутствуют намеренно:** депозит — прямой transfer, менеджер ничего не тянет.
* **Двойная отправка:** CTA закрыты по `isPending || isConfirming`, пакетные обновления состояния. Шаговая
  машина withdraw держит `busy` на время `plan()`. `useOnConfirmed` срабатывает один раз на фронте
  false→true.
* **MCP-execute:**
  - per-chain lock;
  - порядок «маркер broadcast + `recordOp` после повторной симуляции»;
  - intent id привязан к chainId, manager, calldata и block;
  - смена кошелька чистит intents;
  - cap и rate limit перепроверяются;
  - viem nonceManager сбрасывается при сбое send;
  - slippage ограничен zod 1..5000;
  - дефолт 50 совпадает с UI.
* **Сознательные копии:** `mcp/ticks.ts` (размер бандла, с guard `usableSpacing`) и Stable pre-swap
  override `minLiquidity: 0n` (зеркало `allocateRow.ts:127`) — задокументированы.
* **Прогон тестов:** 298 тестов среза A6 и 121 тест ошибок и preflight проходят. Это подтверждает, что
  найденные проблемы тестами не ловятся, а не то, что их нет.
