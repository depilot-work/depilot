# task_145 — общий оракульный референс, направленный спот-запас, свежесть фида

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит `docs/audit-2026-09-tx.md`, кластеры **R9** (спот-clamp не знает, где пул уже стоит относительно
референса), **U6** (свежесть фида, `maxDeviationBps`, Stable без спот-предупреждения) и **M5**
(цепочка lens → feeds → `latestRoundData` → тик написана дважды и разошлась).

Главный симптом R9: допуск 45 bps, пул уже на 30 bps в сторону свопа, clamp разрешал ещё 22,5 bps от
текущей цены — итог ~52 bps и `SpotPriceOutOfBounds` после «правильно» урезанного свопа. U6: устаревший
фид даёт оператору безымянный `OperatorSwapUnverified`, а на пуле 1% комиссия одна съедает весь
`maxDeviationBps` (100 bps).

## Что сделано

* **M5 — один разбор.** В `lib/oracleReference.ts`: `pairFeeds` (нулевой aggregator = нет фида, как в
  `_read`), `feedStale` (три проверки контракта: нет времени, время в будущем, старше heartbeat; по
  времени цепи), `oracleReferenceFromStatus` → `{ tick, tickExact, missing, stale, три границы }`.
  На нём и `useOracleReference` (плюс `useBlock` ради `timestamp`), и `Reader.oracleReference`
  (`getBlock`; не прочитался блок — возраст не судим). Хук теперь отдаёт и `maxDeviationBps`.
* **Вердикты — арифметикой контракта.** `rangeOffReference`: середина через `trunc`, неокруглённый
  референс (`referenceTickExact`), bps с `floor`. Спот — по `sqrtPriceX96` (`sqrtPriceTick`), а не по
  округлённому вниз `slot0.tick`. Модалки Recenter/Move решают по `rangeOffReference`.
* **R9 — направленный бюджет.** `maxPreSwapIn({ offsetBps })`: расстояние от текущей цены до края, к
  которому идёт своп, минус `SPOT_MARGIN_BPS` (2), × 0,9. Уже за краем в сторону свопа → `0n`. Без
  офсета — прежняя слепая половина. `preSwapLimit({ spotReferenceTick })` протянут через
  volatileAllocate, recenter, move, `VolatileAllocRow`/`VolatilePoolTile`, обе модалки и MCP
  (`rangeFor` → `spotReferenceTick`; `requirePreSwapFits` меряет спот-край так же, без запаса).
* **U6 — свежесть.** MCP: `operatorContext` отказывает `operator_oracle_stale` на всех операторских путях.
  UI: `StaleOracleNotice`; кнопка Recenter/Move для оператора заблокирована, как при `noOracle`.
* **U6 — `maxDeviationBps`.** `oracleSwapShortfallBps` (комиссия + средняя цена одного тика + знаковый
  офсет пула; без ликвидности — худший случай по slippage; dynamic fee → нет ответа) и
  `swapOverOracleBudget`. Только предупреждение: `SwapDeviationNotice` в модалках, строка в
  `VolatileAllocRow`, `warnings` в ответе propose (allocate/recenter/move). Свопы из-за этого не режутся.
* **U6 — Stable.** `StableOracleNotice` на странице Stable allocate для оператора: устаревший фид и пул
  за спот-границей. Для владельца хук выключен.
* Скил: `operator_oracle_stale` в errors.md, `warnings` в tools.md, версия 4.3.7 + sha256; CHANGELOG.
* Тесты: `oracleReference.test.ts` (trunc/floor/неокруглённый реф, `feedStale`, `oracleReferenceFromStatus`),
  `spotGuard.test.ts` (пример аудита: слепой бюджет выводит пул за границу, направленный — нет; `0n` за
  краем; shortfall), `reads.test.ts` (Reader: stale по времени цепи, нулевой aggregator),
  `write.test.ts` (`operator_oracle_stale`, предупреждение на пуле 1%), `RecenterModal.test.tsx`.
  В фикстуре `write.test.ts` цена теперь согласована с тиком: проверка спота читает √P, а фикстура
  давала каждому тику цену 1.

## Что НЕ сделано и почему

* **Бюджет к референсу стал шире.** Своп, идущий обратно к референсу, получает путь до дальнего края
  (раньше — слепая половина допуска от текущей цены). Это ослабление clamp'а, но не денежных гардов:
  `swapPriceLimit`, `minAmountOut`, `minLiquidity` и оракульная проверка самого свопа не менялись, а
  ценовой лимит по-прежнему ограничивает своп для всех.
* **Вердикт по середине диапазона** стал ровно контрактным (floor/trunc) — на доли bps мягче прежнего
  float; это и было целью M5.
* **Не моделируются:** ответ фида на circuit-breaker (`minAnswer`/`maxAnswer` — lens их не отдаёт) и
  лежащий sequencer / grace period. Оба дают тот же «no opinion»; их называет симуляция.
* **`spotBlocked` не блокирует кнопку** (как в task_136): своп к референсу может вернуть пул в границу.
* **`useOperatorContext`** (React-хук) отложен, как и предлагает аудит; UI-проверки остались по месту.
* Stable UI pre-swap по-прежнему не clamp'ится (task_141: урезанный своп недофинансирует add).
* Нет компонентных тестов для MoveModal/VolatilePoolTile/Stable-страницы — у них нет обвязки; логика в
  протестированных помощниках. Версия пакета `@envelop/mcp-lp` не поднималась, ничего не публиковалось.
