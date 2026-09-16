# task_080 — карточка пула объясняет отсутствие истории тем, чего нет

**Откуда:** находка контура качества
`qa-workspace/quality/findings/2026-08-25-fallback-card-blames-the-chain-for-a-broken-index.md`
(S3, домен C, прогон `quality-duty daily` 2026-08-25).

**Ветка:** `task/080-partial-pool-card-cause`. **Размер:** одно условие и одна строка текста плюс тест.

**Не путать с `task_079`.** Тот — про сам источник данных Unichain (заменить или убрать ID сабграфа). Этот — про то, что говорит интерфейс, пока источник сломан. Правки не конфликтуют и не заменяют друг друга: если `task_079` уберёт 130 из `V4_SUBGRAPH_IDS`, текущий текст станет верным **для 130**, а развилка из этой задачи останется нужной для Base — у него сабграф сконфигурирован и тоже может отказать.

---

## Симптом

На `/pool/130/<poolId>` (Unichain) под карточкой стоит панель:

> Fee history is unavailable for this chain: **it has no V4 analytics index**, and the fallback
> source reports only the last 24 hours. TVL and APR above come from that source.

Выделенная часть неверна. У Unichain индекс V4 **есть** — он прописан в `config/subgraphs.ts`, приложение к нему ходит в том же запросе и получает отказ от гейтвея. Пользователю сообщают о постоянном свойстве сети то, что является аварией конкретного развёртывания (идёт девятые сутки, см. `task_079`).

Цена — в выводе, который пользователь делает: «у этой сети истории не будет никогда» вместо «сейчас не показываем, вернётся». Первое закрывает вопрос, и закрывает неправильно; оно переживёт починку сабграфа, потому что панель просто исчезнет, а объяснение уже принято.

## Доказательство

Прод `ad6a357a`, 2026-08-25 07:45–08:00 UTC.

Панель на Unichain (сервер-рендер, теги вырезаны):

```
$ curl -sS '.../pool/130/0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9'
…|TVL|$603.50k|Fee APR|0.38% · 24h|Tick spacing|1|Hooks|none|Fee history is unavailable for this
chain: it has no V4 analytics index, and the fallback source reports only the last 24 hours. TVL and
APR above come from that source.|…
```

Индекс для 130 сконфигурирован — `config/subgraphs.ts`:

```ts
130: "EoCvJ5tyMLMJcTnLQwWpjAtPdn74PcrZgzfcT5bYxNBH", // Unichain — verified analytics schema (TVL ok)
```

И он действительно опрашивается — два независимых следа:

```
$ curl -sS '.../api/pools/130?stableOnly=true' | jq -c '{source, tried, n:(.pools|length)}'
{"source":"gateway","tried":["subgraph","explore"],"n":6}

$ curl -sS '.../api/pool/130/0x77ea9d2b…59c9' | jq -c '.poolError'
"bad indexers: {0x3b9ba748…: Unavailable(too far behind), 0xf92f430d…: BadResponse(no attestation: indexing_error)}"
```

`poolError` такого вида появляется только после реально отправленного запроса к сабграфу.

Контроль — сеть, где та же фраза верна. Ethereum (1), сабграфа нет по устройству, панель **та же самая, слово в слово**:

```
$ curl -sS '.../pool/1/0xe018f09af38956affdfeab72c2cefbcd4e6fee44d09df7525ec9dba3e51356a5'
…|Fee history is unavailable for this chain: it has no V4 analytics index, …

$ curl -sS '.../api/pools/1?stableOnly=true' | jq -c '{source, tried}'
{"source":"gateway","tried":["explore"]}
```

`tried:["explore"]` против `tried:["subgraph","explore"]` — вот всё различие между сетью, о которой панель говорит правду, и сетью, о которой лжёт. Панель этого различия не делает.

Контроль на Base (`8453`, сабграф исправен): панели нет вовсе, карточка полная — `days: 14`, `apr.source: "subgraph"`, `tvlUsd: 25205.57`.

## Корень

`src/app/pool/[chainId]/[poolId]/page.tsx`, компонент `PartialPoolCard`. Панель безусловна — она не смотрит ни на конфигурацию, ни на `poolError`:

```tsx
{/* Прямо сказать, чего здесь нет и почему. Пустая таблица истории читалась бы как «комиссий не
    было», а это другое утверждение: гейтвей отдаёт только сегодняшний объём, дневных точек у
    него нет вовсе. */}
<div className="panel p-4 text-sm text-muted">
  Fee history is unavailable for this chain: it has no V4 analytics index, and the fallback
  source reports only the last 24 hours. TVL and APR above come from that source.
</div>
```

Текст написан под тот случай, который в момент написания был единственным, и это прямо сказано в доке того же компонента:

> Это не «ошибка пожиже», а честный ответ: на трёх сетях из пяти сабграфа нет по устройству
> (`config/subgraphs.ts`), и другого источника у них не будет никогда.

То есть `PartialPoolCard` задумывался как карточка для сетей **без** сабграфа. `task_066` — правильно — сделал её же путём деградации для сетей **с** сабграфом, который отказал, и текст поехал во второй случай вместе с ней. Обе правки по отдельности верны; разошёлся контракт между тем, что панель утверждает, и множеством состояний, в которых её теперь показывают.

## Что делать

Развилка по конфигурации — она уже вычислена на сервере к моменту рендера.

```tsx
import { V4_SUBGRAPH_IDS } from "@config/subgraphs";
…
const indexConfigured = chainId in V4_SUBGRAPH_IDS;
```

* `indexConfigured === false` (Ethereum, Arbitrum, Unichain Sepolia) — **текущий текст без изменений**, он верен;
* `indexConfigured === true` (Unichain сейчас, Base при аварии) — текст про отказ источника:

  > Fee history is temporarily unavailable: this chain's V4 analytics index is not answering, and the
  > fallback source reports only the last 24 hours. TVL and APR above come from that source.

Страница серверная, `V4_SUBGRAPH_IDS` в серверный слой уже импортируется (`lib/data/pools.ts`, `lib/server/health.ts`) — клиентского бандла правка не касается.

### Уточнение, если захочется точнее (необязательно)

Ветвиться не по конфигурации, а по `view.poolError`: непустой `poolError` при сконфигурированном сабграфе — доказанный отказ, а не предположение, и `loadPoolView` его уже возвращает. Но `poolError` бывает пустым и при сконфигурированном сабграфе (таймаут сети), и тогда развилка соврёт в другую сторону. Поэтому — как уточнение поверх развилки по конфигурации, а не вместо неё.

## Чего делать НЕ надо

* убирать панель совсем — она решает настоящую задачу («пустая таблица читалась бы как ноль комиссий»), и это записано в комментарии над ней;
* трогать подпись `· 24h` у APR — она верна и в задачу не входит;
* чинить этим сам сабграф — это `task_079`.

## Как проверить

**Тест (коммитить вместе с правкой).** Отрендерить `PartialPoolCard` для `chainId = 1` и для `chainId = 130`. Ожидание: тексты **разные**; в тексте для 130 нет подстроки `has no V4 analytics index`, в тексте для 1 — есть. На сегодняшнем коде оба текста идентичны — это и есть то, что тест обязан ловить.

**Прод, пока состояние Unichain держится:**

```bash
curl -sS '.../pool/130/0x77ea9d2b…59c9' | grep -c 'has no V4 analytics index'   # ожидание 0
curl -sS '.../pool/1/0xe018f09a…56a5'  | grep -c 'has no V4 analytics index'   # ожидание 1
```

**Контроль отсутствия регресса:** `/pool/8453/0xe000cf0b…716a` по-прежнему рисует полную карточку и панели не показывает вовсе.

## Сделано 2026-09-16 (ветка `task/080-fallback-card-blames-the-index`)

Развилка по конфигурации плюс уточнение по `poolError`, как предложено: `feeHistoryUnavailableCopy(indexConfigured,
indexFailed)` в `poolView.ts` (чистая, с тестом); `PartialPoolCard` получает `indexFailed={!!view.poolError}`
и считает `indexConfigured = chainId in V4_SUBGRAPH_IDS`. Сеть без индекса — прежний текст; сеть с
индексом — «temporarily unavailable: … index is not answering» (при `poolError`) / «not available right
now». Панель и подпись `· 24h` на месте. С task_106 индекс сконфигурирован на всех четырёх боевых
сетях, так что старый текст остаётся только для Sepolia.
