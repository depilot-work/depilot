# task_239 — «Turn off» у платного Watcher сжигает оплаченный период: повторное включение снова берёт 2 USDC

**Ветка:** `task/239-watch-paid-period` · **Статус:** открыта
**Находка:** `qa-workspace/quality/findings/2026-11-09-watcher-turn-off-forfeits-paid-period.md`
**Severity:** S3 (домен D; деньги пользователя, сумма малая, нужен его клик)

## Симптом

Оплата Watcher в проде включена: `curl -s https://unisafe.envelop.is/v2/watch/terms` возвращает `"priceUsdc":2,"periodDays":30`,
x402, USDC на Base. Владелец оплатил 30 дней, через день нажал «Turn off», потом включил снова. Сервис отвечает 402 и
берёт ещё 2 USDC, а новый срок считает от сегодняшнего дня. Остаток первого периода теряется. UI у «Turn off» об этом не
предупреждает.

## Корень (подтверждён чтением кода `master` `fb7ab65`, `insight/watch/service.ts`)

* `cancel()` `:331`: `w.status = "cancelled"`. Запись остаётся с `until` и `payments`.
* `siblings()` `:197–201` учитывает только `status === "active" && until > now`.
* `subscribe()` `:140–147`:
  * `active` требует `prev.status === "active"`;
  * `paidUntil` берётся только из `siblings`;
  * `payments = active ? prev.payments : []`;
  * `charged = priceUsdc > 0 && payment && (paidUntil <= now || extend)`.

  Для отменённой записи получается `paidUntil = 0`, значит `charged = true`.

## Что сделать

1. В `service.ts` оплаченный срок менеджера считать по всем записям этого владельца на этом менеджере (`chainId`,
   `manager`, `owner`), у которых `until > now` и непустые `payments`, **независимо от `status`**. Отдельный хелпер
   `paidUntil(chainId, manager, owner, now)` рядом с `siblings`. `siblings` для продления `until` активных записей
   (`:155`) оставить как есть.
2. При повторном включении в оплаченный срок: `charged = false` (если нет `extend`), `until = paidUntil`, история
   `payments` переносится в новую запись, чтобы следующий пересчёт её видел.
3. `src/components/strategies/WatchPanel.tsx`: у «Turn off» при `t.priceUsdc > 0` строка вида «Paid until <дата>: turning
   back on before then is free». Текст в стиле соседних строк панели.
4. Тест в `insight/watch/watch.test.ts` с `priceUsdc > 0` и фейковым `deps.payment` (счётчик вызовов `charge`):
   * subscribe → charge ×1, `until = T`;
   * cancel;
   * subscribe того же менеджера при `now < T` → 201, charge по-прежнему ×1, `until === T`;
   * subscribe после `T` → charge ×2.

## Как проверить

* Тест из п.4 зелёный. `npm run lint && npm run typecheck && npm run coverage && npm run build` зелёные.
* Владелец, если хочет проверить вживую: на тестовом менеджере Watch (оплата) → Turn off → Watch. Второго 402 нет,
  «On until» показывает прежнюю дату.

## Рядом, не в этой задаче

Ревью нашло ещё один биллинговый путь, не подтверждённый воспроизведением (`qa-workspace/quality/hygiene.md` п.47.1).
После неопределённого `settle` (таймаут у фасилитатора) сервер отвечает 502 «if your USDC left, the watch will be
activated on retry». Но `WatchPanel.pay()` на повтор подписывает **новую** авторизацию EIP-3009 с новым nonce, а не
повторяет старую. Если первая всё же прошла, возможна вторая оплата. Разбирать отдельно.
