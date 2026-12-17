# task_296 — e2e: открыть созданного менеджера и проверить его страницу

Статус: в работе с 2026-12-17, ветка `task/296-e2e-open-manager`. Продолжение task_293.

## Что проверяет тест

После «Manager deployed» `e2e/wallet/create-manager.spec.js` нажимает **Open manager** и проверяет на
странице менеджера:

- имя `E2E manager #1` (номер NFT добавляет контракт descriptor, у менеджера он всегда 1);
- адрес менеджера — тот же, что в попапе; владелец — подключённый кошелёк;
- «Available pools · 2» и оба выбранных пула;
- «Open positions · 0» и «No open positions yet. Use Allocate to deploy idle balances into pools.»

## Что сделано

- **Page Object'ы:** `ManagerPage`, `ManagerPoolsSection`, `OpenPositionsSection`,
  `ManagerDeployedPopup.openManager()`.
- **Приложение:** `data-testid` на странице менеджера — `manager-name`, `manager-address`,
  `manager-owner`, `manager-pools`, `manager-pool` (с `data-pair`/`data-fee`), `open-positions`.
- **HTTP-моки:** `/api/prices/42161` и `/api/pool/42161/<poolId>` — тоже данные Uniswap, из снимков.

## Найдено по ходу

**Форк переведён с hardfork `shanghai` на `cancun`.** Под `shanghai` `tokenURI` и чтение через lens
откатывались с пустым ответом, и страница показывала «Manager» вместо имени. Ошибка «Excess blob gas
not set», из-за которой в task_293 был выбран `shanghai`, под `cancun` уходит после одного локального
блока: `node.mine(1)` сразу после старта форка. В `insight/relayer/fork.test.ts` остался `shanghai`:
тому тесту эти вызовы не нужны.

**Гонка в `disableTokenAutodetection` (из task_293).** Сразу после импорта кошелька MetaMask иногда сам
уходит с настроек на главный экран посреди клика, и прогон падал. Шаг теперь повторяется, пока
переключатель не окажется выключен.

**Забытый anvil.** Если падала сама подготовка кошелька, форк не останавливался и держал порт 18645.
Следующий прогон молча поднимал форк на соседнем порту, а приложение читало старый и не видело
транзакцию. Теперь форк останавливается всегда (`finally`), а занятый порт — сразу понятная ошибка.

## Проверено

- e2e: 8 прогонов подряд, все прошли; после них не осталось запущенных anvil.
- Занятый порт 18645: прогон падает с понятной ошибкой и не оставляет новый anvil.
- Модульные тесты, `typecheck`, `lint` изменённых файлов, `build`; визуальный набор — 70 из 70.
