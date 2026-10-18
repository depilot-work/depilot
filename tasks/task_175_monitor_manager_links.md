# task_175 — lp-monitor: ссылка на страницу менеджера в каждом алерте

**Статус:** done 2026-10-18 · **Severity:** — (запрос владельца) · **Ветка:** `task/175-monitor-manager-links`
**Затрагивает:** `insight/monitor.ts`, `insight/monitor/{checks,alerts,telegram}.ts` + тесты.

## Зачем

Сообщение lp-monitor в Envelop-WatchDog называет менеджера коротким адресом (`volatile 0xd07E…BabD`), но чтобы
посмотреть на него, адрес надо было найти в логах и собрать URL руками. Владелец: «пусть в сообщении приходит
ссылка на менеджера, чтобы можно было легко перейти».

## Что сделано

* `checks.ts`: у условия появилось `links` — короткая метка менеджера → `${SITE_URL}/manager/<chainId>/<address>`
  (та же страница, что в dApp; `SITE_URL` из `config/app.ts`). Ставится на все условия менеджера (`range`, `idle`,
  `spot`, `oracle`, `read`); `mergeConditions` объединяет ссылки всех менеджеров пула. Сетевые `rpc`/`sequencer` — без ссылок.
* `alerts.ts`: `links` хранится в `Entry` (state-файл); `render` выдаёт Telegram HTML — текст экранируется
  (`esc`: символы токенов приходят из чейна), метка менеджера превращается в `<a href>`. Записи из старого state
  без `links` рендерятся простым экранированным текстом до следующего цикла.
* `telegram.ts`: опция `html` → `parse_mode: "HTML"`. Если Telegram отбил разметку (400), тот же текст уходит
  ещё раз без разметки — иначе 400 повторялся бы каждый цикл и алерт не доходил никогда. Sendlog и лог — в plain.

## Проверка

* `vitest insight/monitor` — 45/45; корень: lint, typecheck, coverage 1895/1895; `insight` typecheck + build.
* После выкладки: в WatchDog у следующего 🔴/✅ по менеджеру адрес кликабелен и ведёт на `/manager/<chain>/<addr>`;
  в `monitor.sendlog` нет строк `400`.
