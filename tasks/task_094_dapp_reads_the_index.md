# task_094 — dApp читает из индекса, потом оракул, потом цепь

**Репозиторий:** `stablelp-ui` · **Ветка:** `task/094-dapp-reads-the-index`
**Связано:** task_087 (`lp-insight`), task_089/090 (чтение индекса и выбор сетей), ETHOnline 2026
workstream B/D.

## Симптом

Индекс Substreams наполняется и обслуживает агентский интерфейс, а **приложение его не видит**.
Проверено 08.09 на одном и том же менеджере (`0x7C77e35F…`, unichain):

```
GET /v2/managers/130/0x7C77…/history      → source: "graph", indexed_to_block: 58 127 233
GET /api/managers/130/0x7C77…/history     → source: "oracle"
```

Фронтовый маршрут ходил прямо в `api.envelop.is`, минуя `lp-insight`. То есть каскад
индекс → оракул → скан существовал только для MCP.

## Что сделано

* **`src/lib/data/positionHistoryInsight.ts`** — клиент `lp-insight`: `/v2/managers/{chain}/{manager}/history`
  (+`?salt=`), таймаут 8 с, разбор `source` / `indexed_to_block` / `degraded`. Бросает
  `InsightUnavailable` **только** когда сервис не ответил: пустой список — это ответ, а не сбой.
  Незнакомое значение `source` тоже считается «не ответил»: подписать данные «из нашего индекса», не
  зная их происхождения, хуже, чем сходить к оракулу.
* **Маршрут `/api/managers/[chainId]/[manager]/history`** — сначала `lp-insight`, при недоступности
  сервиса прямой оракул, как было раньше. То есть авария сервиса стоит нам **происхождения ответа**,
  а не истории. В ответе появились `source`, `indexedToBlock` и `degraded`.
* **Клиент и хук** — `ManagerHistory.source` теперь `graph | oracle | scan | unsupported`, а не
  `oracle | unsupported`; трёхзначный контракт сохранён: отвечающий источник с пустым списком —
  реальный ответ, `unsupported` — команда идти в скан. `usePositionHistory` отдаёт `source` и
  `indexedToBlock`.
* **Карточка позиции** подписывает, откуда числа: «From our index, current to block N», «From the
  Envelop history service», «Read from chain logs by the history service», «Read from chain logs in
  your browser — earlier history may be missing». Разные обещания, и до сих пор приложение молча
  давало самое сильное.

## Проверка

```bash
npm run lint && npm run typecheck && npm run coverage && npm run build
```

Новых тестов 16: клиент `lp-insight` (13 — маршрут, salt, деградации, пустой ответ, пять видов
недоступности, незнакомый источник, мусор в `degraded`) и 3 на приёме ответа индекса браузерным
клиентом.

## Что этим не закрыто

* **Дискавери менеджеров** (`/api/managers?owner=`) по-прежнему идёт в оракул: у `lp-insight` нет
  маршрута «по владельцу», и заводить его — отдельная задача (в индексе для этого всё есть:
  `manager_deployed` + `OperatorSet`/владелец).
* **`INSIGHT_URL`** по умолчанию указывает на `https://unisafe.envelop.is`. Для локальной разработки
  против своего сервиса переменную надо задать; для прода дефолт верный, потому что сервис примонтирован
  на тот же хост под `/v2`.
