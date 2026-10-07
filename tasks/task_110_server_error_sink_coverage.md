# task_110 — Серверные ошибки не доходят до собственного стока

> Заведена дежурным как `task_088` (ветка `quality/*`, не в `master`); номер уже был занят
> продуктовой линией, при мерже в `master` 2026-09-16 перенумерована в `task_110`.

**Статус:** done (2026-09-16, `52ac0b1`)
**Приоритет:** S3 (домен A, прод и инфраструктура)
**Находка:** `qa-workspace/quality/findings/2026-08-31-server-errors-bypass-their-own-sink.md`
**Связано:** `task_058` (сток ошибок), `task_063` (durable-журналы), `task_087` (записи без времени)

## Симптом

Сток серверных ошибок `logs/client-errors.ndjson` пуст, хотя серверные ошибки на проде были —
45 штук за 50 секунд в ночь на 2026-08-31.

## Доказательство

В ночь на 31 августа по проду отработал сканер Server Actions. Всплеск в логе приложения
(`docker logs --since 24h unisafe_prod`, окно 2026-08-30T07:37:16Z → 2026-08-31T07:35:04Z, 578 строк
за полные сутки):

```
45 × Error: The Server Reference ID did not match the expected format. Received "x".
        43 — литеральный id "x"
         1 — "non_existent_action_id"
         1 — "f681bc8b6ea2bbbd7a3c2d5b7b198b39034fa838"
 4 × ⨯ Error [InvariantError]: Invariant: Expected RSC response, got text/plain.
        This is a bug in Next.js.
49 × строк стектрейса "at ignore-listed frames"
```

Всё — один всплеск **04:59:17 → ~05:00 UTC**, до 3 событий в секунду. Деплоя в окне не было: прод
стоит на `9a85ff40` с 08-29 08:41:39 UTC, `RestartCount=0`.

Продукт ответил правильно, воспроизводится одной командой:

```bash
$ curl -sS -o /dev/null -w "status=%{http_code} size=%{size_download}\n" \
    -X POST https://unisafe.envelop.is/ \
    -H 'content-type: text/plain;charset=UTF-8' -H 'next-action: x' --data '[]'
status=404 size=24
# тело: "Server action not found."
```

Сток за то же время (`ls -la /home/devops/unisafe/logs/`):

```
client-errors.ndjson     0 байт, 0 строк,  mtime 2026-08-24 00:00:11   ← ротация logrotate
client-errors.ndjson.1 208 байт, 1 строка, mtime 2026-08-24 00:00
```

Единственная строка за всю историю файла — проба дежурного:

```json
{"t":1787484359664,"type":"ProbeError","value":"task_063 sink liveness probe","route":"/probe","version":"ce192cf7"}
```

## Что уже исключено (не проверять заново)

* **Сток включён.** `clientErrorSinkEnabled = !!process.env.CLIENT_ERROR_LOG`
  (`src/lib/server/clientErrors.ts:25–27`); тот же `LOG` записал пробу 08-19, файл существует, его
  ротирует logrotate по глобу `logs/*.ndjson`.
* **Фильтр ни при чём.** Ни один из девяти шаблонов `IGNORED`
  (`src/lib/server/clientErrors.ts:63–76`) не совпадает с `The Server Reference ID did not match the
  expected format` или `Expected RSC response, got text/plain`.
* **Всплеск не схлопнут ограничителем.** У серверной половины его нет вовсе:
  `recordClientError` — это `appendRecord(LOG, record)` без `allow()`, в отличие от `logRpcLine`
  (`src/lib/server/rpcLog.ts:46–61`).
* **Каталог пишется.** `health.ndjson` в том же каталоге — 4395 строк, mtime сегодня 07:35:04.

## Корень: две гипотезы, различаются за минуты

1. **`onRequestError` не вызывается на этот класс** (основная). `instrumentation.ts:11–34` реализует
   хук и уводит ошибку в сток, но Next гасит «Server action not found» и `InvariantError` у себя —
   печатает и отвечает 404. Хук ловит то, что всплыло из рендера/обработчика; отказ на входе Server
   Action — не тот случай.
2. **Запись падала молча.** `appendLine` глотает любую ошибку:
   `appendFile(file, line + "\n").catch(() => {})` (`src/lib/server/ndjson.ts`). Наблюдением это не
   опровергается — сток, который не умеет сказать о неудачной записи, выглядит одинаково в обоих
   случаях.

## Что делать

1. **Различить гипотезы локально.** Поднять сборку с заданным `CLIENT_ERROR_LOG`, послать
   `next-action: x` (команда выше, только против localhost), посмотреть, появилась ли строка. Дальше
   работать по фактическому ответу, а не по обеим веткам сразу.

2. **Закрыть дыру там, где она окажется.** Если хук не вызывается — писать отказ из места, которое
   запрос видит (middleware либо обёртка над обработчиком). Форму записи не изобретать: взять
   `src/lib/server/rpcLog.ts` за образец — там уже решены обе проблемы, которые здесь возникнут:

   * **потолок частоты** (5 строк/с, ключ — вид отказа до двоеточия, счётчик `dropped` в записи).
     45 событий за 50 секунд — ровно тот случай, ради которого потолок написан: без него защита от
     сканера превращается в способ залить диск;
   * **отдельный файл против общего** — если решишь не класть это в `client-errors.ndjson`, следуй
     тому же доводу, что в шапке `rpcLog.ts`: файл, чьё имя врёт про половину содержимого, — плохое
     место, чтобы искать в нём под давлением.

3. **Записывать клиента.** Сейчас его нет ни в одном следе серверной ошибки, и источник ночного
   всплеска установить нечем: client IP в stdout не пишется, traefik держит ~2 часа. Использовать
   готовый `clientKey(headers)` (`src/lib/server/rpcLimit.ts:83`, умеет `cf-connecting-ip` и первый
   хоп `x-forwarded-for`) и писать **префикс**, как в `/api/rpc`: `client: key.slice(0, 7)`. Этого
   достаточно, чтобы отличить свою пробу от чужого сканера, и недостаточно, чтобы собрать из журнала
   базу адресов.

4. **Не глотать ошибку записи в `appendLine`** — хотя бы `console.warn` на первую неудачу за
   процесс. Иначе гипотеза 2 останется непроверяемой навсегда.

5. **Время в записи** — если решение приведёт к новому файлу, поле `t` обязано быть сразу. Это
   предмет `task_087`, здесь важно не создать третий недатированный сток.

## Чего делать НЕ надо

Блокировать сканер, добавлять ему особую обработку или заводить защиту от Server-Action-фаззинга.
Продукт ответил корректно — 404 за 90 мс, 24 байта, ни одного 5xx за сутки. Задача только о том,
чтобы событие было видно в журнале. Внешнее ограничение скорости — отдельный, уже описанный вопрос
(`qa-workspace/quality/hygiene.md` п.13), и решать его здесь не нужно.

## Как проверить, что починено

На проде после выката:

```bash
curl -sS -o /dev/null -X POST https://unisafe.envelop.is/ \
  -H 'content-type: text/plain;charset=UTF-8' -H 'next-action: x' --data '[]'
# на прод-боксе:
tail -3 /home/devops/unisafe/logs/client-errors.ndjson
```

Ожидается: появилась новая строка, в ней есть время (`t`), маршрут, тип ошибки и префикс клиента.
Ответ самого запроса не изменился: `404`, `Server action not found.`, 5xx нет.

Проверка потолка: 50 таких запросов подряд дают **меньше** 50 строк, и в записях присутствует
счётчик `dropped`.

Юнит-тесты: `src/lib/server/clientErrors.test.ts` и `ndjson.test.ts` рядом — новый путь покрывать
там же, а не отдельным харнессом.

## Сделано 2026-09-16 (ветка `task/110-server-refusals-visible`)

**П. 1 — гипотезы разведены локально:** сборка с `CLIENT_ERROR_LOG`, `POST / next-action: x` →
404 за 12 мс, в стоке **пусто**, в stdout — стек «Server Reference ID did not match». Гипотеза 1
подтверждена: `onRequestError` на этот класс не вызывается; сток при этом писался (проверено тем же
прогоном после правки).

**П. 2 — закрыто на входе.** `src/proxy.ts` (Next 16, всегда Node runtime): `POST` с заголовком
`next-action` — а Server Actions в продукте нет вовсе, так что любой такой запрос — проба — пишется в
сток через `recordServerRefusal` (`src/lib/server/serverRefusals.ts`) и получает тот же 404, что
отдавал Next. Потолок 5 записей/с на вид, счётчик `dropped` в следующей записи — по образцу
`rpcLog.ts`. Стек Next в stdout больше не печатается (запрос до него не доходит).

**П. 3 — клиент записывается:** `client: clientKey(headers).slice(0, 7)` (`cf-connecting-ip`, иначе
первый хоп `x-forwarded-for`).

**П. 4 — `appendLine` больше не глотает молча:** первая неудача записи на процесс и файл →
`{"evt":"sink.append.failed",…}` в stdout.

**П. 5 —** запись через `toRecord`, поле `t` есть. Локальная проверка: три быстрых запроса → одна
запись, четвёртый через 500 мс → запись с `dropped: 2`, `client: "203.0.1"`; `/api/health` и
`/api/pools/130` через прокси — 200. Тесты: `serverRefusals.test.ts`.

**Проверка после деплоя:** `curl -s -o /dev/null -w '%{http_code}' -X POST -H 'next-action: x' https://unisafe.envelop.is/` → 404;
затем на проде `tail -1 /home/devops/unisafe/logs/client-errors.ndjson` — запись `ServerActionRefused`
с `client` (файл был 0 байт с 08-24).
