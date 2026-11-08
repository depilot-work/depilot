# task_233 — Сторож следует и статичным стратегиям; плашка знает это до подписи

Продолжение task_232.

## Симптом

2026-11-08 владелец включил Сторожа на менеджере
[8453/0x5934…480d](https://unisafe.envelop.is/manager/8453/0x5934dFf2D3485245fD0Eeb7533DA68Dae8e4480d) со стратегией
`think-tank/static-wide-range--usdc-cbbtc-500-base-static`. После подписи `Watch` в плашке появилось:
`the strategy has no out-of-range rule the Watcher can follow`. До оплаты дело не дошло, деньги не списаны.

## Причина

`loadWatchStrategy` принимал только стратегии, у которых в `actions` есть `recenter`. Сейчас на витрине 9
стратегий, у всех есть `signals.out_of_range.dwellMin`. Но у 5 из них `actions = [notify, hold]`: это
статичные стратегии, диапазон они не двигают. Подписаться на такие стратегии было нельзя.

К тому же отказ становился виден только после подписи: плашка предлагала Сторожа, ничего не зная о стратегии.

## Что сделано

- **`strategies.ts`.** У `WatchStrategy` появилось поле `action: "recenter" | "notify"`. При `recenter` в
  `actions` значение `recenter`, иначе при `notify` значение `notify`. Отказ теперь бывает, только если нет
  ни того, ни другого или нет `dwellMin`. Добавлен `StrategyCache.check`: отвечает из кэша и помнит отказ
  10 минут.
- **`rules.ts`.** Для `notify` текст такой: «out of range, … It earns no fees until the price is back. The strategy
  keeps its range: nothing to sign, the choice is yours». Ссылка «Open the manager» ведёт на страницу менеджера
  без `?recenter`. К ожиданию стратегии `notify` льгота агента не добавляется: агенту нечего делать.
- **`service.ts`.** Для стратегии `notify` режим `agent` отклоняется с ответом 422 «no agent to audit». В
  `WatchView.strategy` добавлено поле `action`, в совете (advice) — `action` и `path` в зависимости от стратегии.
- **API.** Новый эндпоинт `GET /v2/watch/strategy?id=<id>` возвращает
  `{ok, id, title, action, waitSec}` или `{ok:false, reason}`.
- **Приложение:**
  - **`WatchPanel`** до подписи спрашивает `/v2/watch/strategy`. Если стратегия не поддерживается, плашка не
    отрисовывается, а уже включённую подписку видно, чтобы её можно было выключить. Для `notify` выбора «кто
    действует» нет, и текст объясняет, что подписывать нечего.
  - **`WatchAdviceCard`** для `notify` показывает текст без кнопки Recenter.

## Проверка

- **Тесты** в `insight/watch/watch.test.ts`, их теперь 16:
  - правило `notify`;
  - подписка: агент отклоняется, владелец проходит;
  - цикл до сообщения без `?recenter`;
  - совет с `action: notify`;
  - `strategyInfo` с кэшем отказа и защитой формата id.
- **Живой прогон загрузчика** по витрине: 9 из 9 загружаются, 4 `recenter` и 5 `notify` (ожидание от 1 ч до 7 д).
