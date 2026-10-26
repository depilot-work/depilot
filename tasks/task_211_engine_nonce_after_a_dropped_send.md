# task_211 — движок mcp-lp: дыра в nonce после выпавшей отправки и `pending`, засчитанный как успех

**Статус:** сделано (26.10), mcp-lp 1.6.2, скил 4.6.3.

Находка: `qa-workspace` `quality/findings/2026-10-26-autopilot-counts-a-dropped-send-as-sent-and-skips-its-nonce.md`
(S3, weekly 2026-10-26, ревью диффа `0878a90..a495025`, подтверждено дежурным по коду). Сделать **до** включения `live`
по task_207.

## Симптом

Отправка с nonce N принята RPC и выпала из мемпула. Следующая подписывается N+1 и висит за дырой навсегда; ожидание
квитанции по таймауту возвращает `pending`, а `sendCandidate` засчитывает это как успех (✅ в Telegram, `failures = 0`,
кулдаун позиции выставлен). Так — каждая следующая. Предохранитель не срабатывает, сбросить nonce нечем, кроме правки
`state.json`. Тот же путь у `execute_*`.

## Доказательство (`origin/master` `a495025`)

* `mcp/engine.store.ts:260–263` — `Math.max(pending, last + 1)`: сохранённый nonce побеждает счёт узла;
  `recordNonce` (`:265–270`, из `sendGuard().sent`) пишет его при отправке, не по квитанции.
* `mcp/write.ts:1024–1030` — по таймауту 120 с `status: "pending"`.
* `mcp/engine.run.ts:269–283` — провалом считается только `res.status === "reverted"`.

## Что сделать

1. **Nonce.** Перед подписью: если `last + 1 > pending`, проверить отправку с `last` (хеш хранить рядом с nonce в
   `state.nonces`): `getTransaction(hash)` → null и квитанции нет — она выпала, подписывать `pending` (и заменить
   запись). Если она ещё в мемпуле — `max` как сейчас. Записывать nonce как «использованный» по квитанции либо когда
   `pending` узла его перешёл.
2. **`pending` — не успех.** Новый исход `unconfirmed`: `failures` не сбрасывать, кулдауны позиции не ставить, в журнал
   `{"kind":"unconfirmed", tx}`, в Telegram «⏳ отправлена, не подтверждена за 120 с». Следующий проход дотягивает
   квитанцию по хешу и переводит запись в `sent`/`failed` (с предохранителем). Два `unconfirmed` подряд на ключе — как два
   провала.
3. **Сброс.** `envelop-mcp-lp autopilot reset-nonce --chain <id>` (под локом отправки): удаляет запись nonce ключа;
   строка в `references/autopilot.md`.
4. `execute_*` получают тот же исход `unconfirmed` в ответе инструмента (сейчас там `status: "pending"` с текстом — пусть
   остаётся, но движок его не засчитывает как `sent`).

## Как проверить

Юнит-тесты (`mcp/engine.*.test.ts`, фейковый `publicClient`):

1. отправка N «выпала» (`getTransaction` → null, `getTransactionCount pending` = N) → следующая подписана N;
2. отправка N в мемпуле (`getTransaction` → объект) → следующая N+1;
3. `writer.execute` вернул `status: "pending"` → `SendOutcome.kind !== "sent"`, `failures` не обнулён, `recenters` не дописан;
4. следующий проход с квитанцией `success` по сохранённому хешу → запись становится `sent`, с `reverted` → `failures + 1`;
5. `reset-nonce` убирает запись, следующая отправка берёт `pending`.

## Что сделано (26.10, mcp-lp 1.6.2)

Сверено с `origin/master` `80d2267` — подтверждено полностью: `nextNonce` = `max(pending, last + 1)`,
`Writer.confirm` по таймауту (и по любой ошибке) отдаёт `status: "pending"`, `sendCandidate` считал
провалом только `reverted`.

- `engine.store.ts`: рядом с `nonces` — `lastSent` (nonce + хеш + время). `nextNonce` асинхронный: если
  узел не видел сохранённый nonce (`pending <= last`), запись старше 60 с и узел на `getTransaction`
  отвечает именно `TransactionNotFoundError` — подписываем `pending` (дыра заполняется). Свежая запись,
  транзакция в мемпуле или любая другая ошибка RPC — прежнее правило `last + 1`. `forgetNonce` отдаёт
  nonce назад.
- `write.ts`: `SendGuard.nextNonce` получает `known(hash)`; результат `execute_*` несёт `nonce` и `from`.
- `engine.run.ts`: `pending` → исход `unconfirmed` (⏳ в Telegram, `failures` не обнуляется, кулдаун не
  ставится, запись `state.unconfirmed[manager]`). Пока она стоит, менеджер ничего не шлёт (так два
  `unconfirmed` подряд невозможны). В начале следующего прохода `settleUnconfirmed`: квитанция success →
  учёт успеха один раз (кулдауны от времени отправки), reverted → провал с предохранителем, узел
  транзакцию не знает → выпала: провал с предохранителем, ❌, nonce отдан назад; в мемпуле — ждём,
  ⏳ раз в 30 мин. Ошибка RPC — ждём следующего прохода.
- `execute_candidate` отвечает `{ kind: "unconfirmed", tx }`; `get_brief` показывает `unconfirmed`;
  `autopilot status` его печатает; новая команда `autopilot reset-nonce <chainId>`. Скил:
  `references/autopilot.md`, `references/tools.md`.
- Тесты: `engine.test.ts` (выпавший → `pending`, в мемпуле → `last+1`, свежий → не спрашиваем, Writer
  подписывает в дыру и не трогает её при другой ошибке RPC), `engine.run.test.ts` (unconfirmed без ✅
  и кулдауна; выпавший → провал, nonce отдан, второй → заморозка; подтверждённый позже → ✅ ровно раз,
  пока в мемпуле — новых отправок нет), `engine.tools.test.ts` (`execute_candidate` → `unconfirmed`).

Не делали: замену/ускорение зависшей транзакции (replacement с тем же nonce) — сознательно, это
отдельное решение; сейчас зависшая в мемпуле отправка только блокирует менеджер и шлёт ⏳.
Старый бот task_193 (`autopilot.ts`) тот же `pending` по-прежнему считает успехом — он выводится из
работы, исполнитель `run` его не использует.
