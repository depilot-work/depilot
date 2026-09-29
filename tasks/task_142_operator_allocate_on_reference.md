# task_142 — диапазон оператора в allocate: центр по референсу

**Статус:** done · **Ветка:** `task/135-tx-audit-fixes`

## Зачем

Аудит `docs/audit-2026-09-tx.md`, кластер **R5** и часть **M5** (контекст оператора).

* **R5:** дефолтный диапазон новой volatile-позиции в allocate (плитка `VolatilePoolTile` и MCP
  `buildLeg`) строился `rangeAroundTick` вокруг тика **пула**. Контракт на каждом add оператора
  сравнивает середину диапазона с оракульным референсом (`maxMidOffsetBps`, на Arbitrum 10 bps). Чётное
  число spacing'ов ставит середину на кратное spacing рядом с тиком пула — на spacing 60 до 30 тиков
  мимо даже при pool == ref. Итог: оператор по умолчанию получал `PositionOffReference`. Top-up и
  adoption дрейфнувшей позиции отвергаются так же, и ни UI, ни MCP этого не видели. MCP allocate не
  знал ни владельца, ни референса: не было отказа `operator_no_oracle_feed`, не было спот-отказа.
* **M5:** владелец в MCP определялся двумя путями (`managerOwner` в recenter, `cfg.owner` в move).
* Абзац «Where it is used» в task_130 утверждал, что `rangeFor` обслуживает allocate. Это неверно.

## Что сделано

* **UI `VolatilePoolTile`:** оператор засевает open-new диапазон через
  `defaultRecenterRange(tick, 0, 200·spacing, spacing, ref.tick)`. Пока референс грузится, стоит
  полоса вокруг пула. Владелец остаётся на `rangeAroundTick`.
* **UI, предупреждение о mid-offset:** для оператора плитка перечисляет строки (top-up'ы, adopted-строку
  и новую позицию), чья середина дальше `maxMidOffsetBps`, и советует сначала recenter. Это только
  предупреждение: preflight всё равно назовёт ревёрт, а сумму строки можно оставить нулевой.
* **`lib/oracleReference.rangeOffReference`** — общий предикат «середина за допуском»; на нём UI и MCP.
* **MCP `Writer`:**
  * `signerOwns(manager)` — единственный способ определить владельца (`managerOwner`); move больше не
    читает `cfg.owner`.
  * `operatorContext(manager, key, byOwner?)` → `{byOwner, ref}` и отказ `operator_no_oracle_feed`.
    Это общий вход для allocate, recenter и move.
  * `rangeFor(ctx, …)` стал синхронным и принимает частичный `explicit` (allocate разрешает задать
    один тик).
  * `buildLeg`: у volatile-оператора дефолтный диапазон считается через `rangeFor`. Если нога
    усыновила дрейфнувшую позицию, сервер отказывает с новым кодом `operator_position_off_reference` и
    советует сделать recenter. Новый отказ `operator_spot_off_reference` для **обоих** продуктов (у
    Stable спот проверяет `_addLiquidity`) срабатывает, если pre-swap ноги не толкает цену к
    референсу. Своп к референсу пропускается: решает симуляция.
  * `spotToleranceFor` удалён. Спот-допуск берётся из того же `ref`.
* Документация скилла: `errors.md` (два новых кода, раздел теперь покрывает и allocate), `tools.md`,
  `SKILL.md`, описание `propose_allocate` в `server.ts`. Скил поднят до **4.3.4**, запись sha256
  закоммичена. `check:skill` зелёный.
* В task_130 добавлена поправка к абзацу «Where it is used».
* Тесты: `write.test.ts` (центр по референсу, в том числе вне сетки на spacing 60; владелец не читает
  оракул; нет фида; явные тики; adoption дрейфнувшей и ровной позиции; спот-отказ Stable и Volatile;
  pre-swap к референсу и от него), `recenter.test.ts` (полоса allocate шириной 200 spacing'ов против
  `rangeAroundTick`; без референса они совпадают), `oracleReference.test.ts` (`rangeOffReference`).

## Что НЕ сделано и почему

* **Не всякий референс достижим.** На spacing 60 середина попадает только на сетку полу-spacing'а, и
  худший случай — 15 тиков, больше 10 bps. Тогда MCP отказывает `operator_range_off_reference` с
  объяснением, а плитка показывает предупреждение. Это ограничение контракта и spacing'а, не баг
  (task_130).
* **Clamp pre-swap агента для оператора** не добавлялся. Явный `preSwap` по-прежнему принимается как
  есть или отвергается `pre_swap_too_large` (task_141): молча урезанный своп оставил бы add без
  нужной стороны.
* **Спот-отказ в MCP recenter/move** не добавлялся, в §5 он заявлен только для allocate. Там pre-swap
  считается позже, а симуляция и так называет `SpotPriceOutOfBounds`.
* Хук `useOperatorContext`, общий `oracleReferenceFromStatus`, решение по floor и неокруглённому
  референсу — это M5-остаток, task_145. Реальный Stable-диапазон в MCP — task_143.
* В UI у плитки нет компонентного теста (для `VolatileAllocate` нет обвязки). Логика вынесена в
  протестированные `defaultRecenterRange` и `rangeOffReference`.
* Версия пакета `@envelop/mcp-lp` не поднималась, ничего не публиковалось. Живой сервер получит
  изменения со следующим релизом.
