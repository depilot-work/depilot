# task_266 — архивная стратегия Think Tank: Сторож замолчал, ссылка 404

## Симптом (15.11, от владельца)

Пользователь оплатил Сторожа на менеджер `42161/0x0dc6d808edf2a57c14ddaef56ecdf3949ce5be26`
(стратегия `think-tank/eth-usdc-fee500-wide-recenter--eth-usdc-fee-500-ts-10`, режим owner, Telegram
привязан, оплачено до 2026-12-11). Уведомления о recenter в Telegram перестали приходить. Ссылка
`/strategies/eth-usdc-fee500-wide-recenter--eth-usdc-fee-500-ts-10` отдаёт 404.

## Доказательство

* `catalog.json` фабрики: релиз `status: "archived"`, `archived: {at: 2026-11-12T13:23:47Z, reason: breached,
  detail: "NAV drawdown 10.233% exceeded the 10.0% limit"}`, `path: archive/…/1.0.0`. На `shelf.json` его нет.
* `GET /v2/watch/42161/0x0dc6…` — watch `active`, `telegram: true`, но `title` = id, `version: ""`,
  `advice: []` — стратегия не загружена.
* `GET /v2/watch/strategy?id=…` → `"… is not on the Think Tank shelf"`.
* Архивные `manager.json`, `envelop/strategy.json`, `STRATEGY.md` доступны (200), хеш пары =
  `envelop.sha256` из каталога (`2d4a9324…`).

## Причина

1. `StrategyCache.get` держал последнюю копию стратегии **только в памяти**. Выкладка insight 14.11
   (после архивации 12.11) перезапустила процесс, загрузка с витрины падала, `cycle()` молча делал
   `if (!s) continue` — оплаченный watch не оценивался, Telegram молчал.
2. `/strategies/[slug]` искал только по витрине; архивные релизы `releaseToStrategy` отбрасывал.

## Что сделано

* `thinkTank.ts`: `releaseToStrategy(…, {archived:true})`, `parseArchived`, `fetchArchived`
  (`catalog.json`, revalidate 300), поле `ShelfStrategy.archived`.
* `offerBlocker`: архивная стратегия никогда не предлагается (страница и `/api/strategies/<slug>` →
  `ok:false`).
* Страница: архивная стратегия рендерится из каталога с плашкой «Archived by Envelop Think Tank on …»
  и причиной, бейдж Archived, `robots: noindex`, кнопки «Use this strategy» нет.
* Сторож: `loadWatchStrategy(id, {allowArchived})` для идущих watch читает архив (с той же проверкой
  sha256); `StrategyCache.check`/`fresh` (подписка, продление) архив не принимают. Владельцу один раз
  уходит уведомление «стратегия архивирована, Сторож продолжает по её правилам до <until>»
  (`Watch.archivedNoticeAt`). Незагруженная стратегия теперь пишет `[watch] … not evaluated` в лог.
* insight 0.8.2.

## Проверка

* Тесты: `watch.test.ts` (рестарт + архив + уведомление один раз + отказ в подписке),
  `thinkTank.test.ts` (`parseArchived`), `strategyTemplate.test.ts` (offerBlocker).
* Локальная прод-сборка: страница 200 с плашкой и noindex, API `{ok:false, reason: archived}`,
  неизвестный slug — 404.
* После выкладки: `GET /v2/watch/42161/0x0dc6…` — `title` настоящий, `advice` не пуст при выходе из
  диапазона; в Telegram пользователя — уведомление об архивации.
