# task_109 — `/healthz` lp-insight отдаёт `stale: false` для сети без RPC-клиента

**Репозиторий:** `stablelp-ui` (`insight/`) · **Ветка:** `task/109-insight-healthz-nan-head` ·
**Заведена:** 2026-09-14 дежурным по качеству
(`qa-workspace/quality/findings/2026-09-14-insight-healthz-calls-an-unmeasurable-chain-healthy.md`).
**Severity:** S3 (домен A).

## Симптом

Контракт `/healthz` (`insight/server.ts:216–219`): сеть, чью голову прочитать нельзя, отдаёт
`stale: null` — «неизвестно», на что нельзя алертить как на стойло. Фактически для схемы индекса
без RPC-клиента ответ — `head_block: null, lag_blocks: null, stale: false` — «здорова».

## Доказательство

`insight/server.ts:227`: `head = Number(await clients.get(chainId)?.getBlockNumber());` — при
отсутствии клиента выражение под `Number` равно `undefined`, `Number(undefined)` = `NaN`,
исключения нет. Далее (238–247): `raw = NaN`, `lag = Math.max(0, NaN) = NaN`,
`stale = NaN > budget = false`; `JSON.stringify` печатает `NaN` как `null`.

Клиенты создаются только для сетей с заданной RPC-переменной (`insight/config.ts:95–103`,
`if (!url) continue;`), схемы (`config.schemas`) перечисляются независимо. На проде обе схемы (1,
130) с клиентами — `lag 0 / stale false` у обеих, живого симптома нет; появится при первой схеме
без RPC (`task_106` добавляет сети индексу).

## Корень

`Number(undefined)` вместо `undefined`: отсутствие клиента неотличимо от прочитанной головы.

## Что делать

```ts
const n = await clients.get(chainId)?.getBlockNumber();
head = n === undefined ? undefined : Number(n);
```

плюс тест на `indexLag` с картой клиентов без сети схемы: ожидание `head_block: null,
lag_blocks: null, stale: null`. Заодно — тест на ветку `catch` (клиент бросает) с тем же ожиданием.

## Как проверить

1. Юнит-тест: схема есть, клиента нет → `stale === null`.
2. Прод `/healthz`: обе сети по-прежнему `stale: false` с числовыми `head_block`/`lag_blocks`.

## Сделано 2026-09-16 (ветка `task/109-healthz-unknown-head`)

Вердикт по отставанию вынесен в `insight/lag.ts` (`headBlock`, `lagVerdict`) — чистые функции,
`server.ts` их только вызывает. `headBlock(undefined)` → `undefined` (не `NaN`), и `lagVerdict` без
головы отдаёт `head_block: null, lag_blocks: null, stale: null`. Тесты: клиент отсутствует / бросает
→ `stale: null`; нет курсора или бюджета → `null`; индекс впереди головы → `lag_blocks: 0`.

**Проверка после деплоя:** `curl -s https://unisafe.envelop.is/mcp/healthz` (или где отвечает
lp-insight) — у обеих схем `stale` — булево; симптом появится, если добавить схему без RPC.
