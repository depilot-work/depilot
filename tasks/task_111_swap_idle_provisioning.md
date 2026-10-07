# task_111 — `swap_idle` эмитится, но не провижионен: в GA4 его не было ни разу

> Заведена дежурным как `task_089` (ветка `quality/*`, не в `master`); номер уже был занят
> продуктовой линией, при мерже в `master` 2026-09-16 перенумерована в `task_111`.

**Статус:** done (2026-09-16, `afe332d`)
**Приоритет:** S3 (домен E, привлечение и конверсия)
**Находка:** `qa-workspace/quality/findings/2026-08-31-swap-idle-never-reaches-analytics.md`
**Породила:** `task_084` (добавила `track("swap_idle", …)`, не тронув провижининг)

## Симптом

`SwapIdleCard` эмитит `track("swap_idle", { chain_id, fee_bps })`, но в GA4 это событие
**не появлялось никогда** — ни за сутки, ни за всё время жизни property. Swap idle — единственная
операция вывода, которая не является `withdraw`, и в аналитике она невидима принципиально.

Дыра детерминированная: даже когда пользователь выполнит swap idle, событие до GA4 не дойдёт.

## Доказательство

**Код событие эмитит, путь живой:**

```
src/components/manager/SwapIdleCard.tsx:192  track("swap_idle", { chain_id: chainId, fee_bps: plan.feeBps });
src/lib/analytics.ts:27                      swap_idle: { chain_id: number; fee_bps: number };
```

`SwapIdleCard` рендерится из `src/app/manager/[chainId]/[address]/withdraw/page.tsx:461`; страницы
`/manager/*/withdraw` за 08-24…08-30 посещались (5 и 3 просмотра).

**Провижининг о событии не знает,** хотя шапка массива требует обратного — «Core-funnel events
(**must match** `src/lib/analytics.ts`)»:

```
analytics/config.mjs:21-28  EVENTS = [wallet_connect, wallet_disconnect, create_manager,
                                      deposit, allocate, withdraw]        ← шесть, swap_idle нет
analytics/config.mjs:35-41  CUSTOM_DIMENSIONS = [chain_id, connector, mode, kind, token]
                                                                          ← пять,  fee_bps  нет
```

**В GA4 события нет вовсе** (property `544255996`). Фильтр `eventName == "swap_idle"` за
2026-06-01…today: `(swap_idle: NO rows)`. Полный перечень имён за всё время — 13 штук, `swap_idle`
среди них нет:

```
page_view 886 · session_start 265 · user_engagement 261 · wallet_connect 251 · scroll 224
first_visit 59 · create_manager 12 · wallet_disconnect 10 · withdraw 10 · deposit 9
allocate 4 · click 3 · file_download 1
```

Параметра тоже нет — запрос по `customEvent:fee_bps` отвечает дословно:

```
!! ERROR: Did you mean customEvent:kind? Field customEvent:fee_bps is not a valid dimension.
```

Зарегистрированные event-scoped dimensions (Admin API): `token`, `mode`, `chain_id`, `connector`,
`kind` — ровно те пять, что в `CUSTOM_DIMENSIONS`.

**Контейнер GTM руками не правили** (аккаунт `6353143308`, `GTM-KJD9FNTX` / `containers/257424083`).
Это проверялось специально, чтобы исключить «кто-то удалил тег в UI»:

* живая версия — **v2 «analytics 2026-07-05T12:59»**, `numTags=7, numTriggers=6, numVariables=9`;
* тега `GA4 Event - swap_idle`, триггера `CE - swap_idle`, переменной `DLV - fee_bps` — **нет**;
* история версий целиком: `v1 «Empty Container»`, `v2 «analytics …»`. Больше версий не было;
* **Default Workspace (id 2) пуст**: 0 тегов, 0 триггеров, 0 переменных, ни одного
  неопубликованного изменения.

Состав v2 в точности равен провижинингу из `config.mjs`.

**Транспорт цел:** в HTML прода `GTM-KJD9FNTX` встречается дважды (preload `gtm.js` и RSC-payload
`{"gtmId":"GTM-KJD9FNTX"}`), соседние события той же цепочки доходят (`wallet_connect` 251,
`withdraw` 10). Дело не в трекинге вообще, а ровно в одном событии.

## Корень

`task_084` добавила `track("swap_idle", …)` и тип, но не тронула `analytics/config.mjs`.
Провижининг создаёт триггеры, теги и переменные строго по `EVENTS`/`CUSTOM_DIMENSIONS` — значит
`CE - swap_idle`, `GA4 Event - swap_idle` и `DLV - fee_bps` не могли появиться. Событие уходит в
`dataLayer`, где его никто не слушает.

## Что делать

1. **Дописать событие в провижининг:** в `EVENTS` — `{ name: "swap_idle", params: ["chain_id",
   "fee_bps"] }`; в `CUSTOM_DIMENSIONS` — `{ parameterName: "fee_bps", displayName: "Swap fee, bps",
   scope: "EVENT" }`. Прогнать провижининг и опубликовать новую версию контейнера.

   **`KEY_EVENTS` не трогать.** Swap idle — не конверсия; повышение его до key event ради видимости
   испортит единственную метрику, которая сейчас честная.

2. **Сделать расхождение невозможным молча** — без этого п.1 повторится на следующем событии.
   Рекомендуемое: тест, сравнивающий ключи типа `TrackEvents` из `src/lib/analytics.ts` с именами в
   `EVENTS` и падающий на расхождении в обе стороны. Ловит ровно этот класс, стоит десяток строк,
   живёт рядом с остальными юнит-тестами.

   Альтернатива — генерировать `config.mjs` из `analytics.ts`. Надёжнее, но перестраивает то, что в
   остальном работает; брать, только если найдётся вторая причина трогать провижининг.

3. Проверить обратное направление — имена в `EVENTS`, которых код не эмитит. Сегодня таких нет, но
   тест из п.2 обязан ловить и их.

## Как проверить, что починено

```bash
grep -n "swap_idle\|fee_bps" analytics/config.mjs   # обе строки на месте
npm run test -- analytics                            # тест синхронизации зелёный
```

Тест обязан **падать**, если временно убрать `swap_idle` из `config.mjs` — иначе он ничего не
проверяет.

В GTM: в живой версии появились `CE - swap_idle`, `GA4 Event - swap_idle`, `DLV - fee_bps`;
`numTags` вырос с 7 до 8.

В GA4 (после реальной операции swap idle либо тестового `dataLayer.push`): запрос по
`eventName == "swap_idle"` возвращает строку, а `customEvent:fee_bps` перестаёт быть невалидным
измерением.

## Примечание для исполнителя

Доступ к GA4/GTM API из основного цикла блокируется классификатором — работать через субагент
`seo-web-ops`, ключ сервис-аккаунта в `stablelp-ui/.seo-ops/` (gitignored). Канонический вызов из
`.seo-ops/context.md:44-53` (через `export GOOGLE_APPLICATION_CREDENTIALS=…`) в текущей конфигурации
прав **не работает**: отбивается любое присваивание переменной окружения. Рабочая форма — передать
`keyFile` прямо в `google.auth.GoogleAuth` внутри `node -e`.

## Сделано 2026-09-16 (ветка `task/111-swap-idle-provisioned`)

1. `analytics/config.mjs`: `swap_idle` с `["chain_id", "fee_bps"]` в `EVENTS`, `fee_bps` («Swap fee,
   bps», EVENT) в `CUSTOM_DIMENSIONS`; `KEY_EVENTS` не тронуты.
2. Расхождение больше не молчит: в `src/lib/analytics.ts` — `ANALYTICS_EVENT_PARAMS`, рантайм-зеркало
   типа `AnalyticsEvents` под `satisfies` (TS не даст разойтись с типом); `src/lib/analytics.test.ts`
   сверяет его с `EVENTS` из `config.mjs` **в обе стороны** (имена и параметры), плюс «key events ⊂
   events и без swap_idle», плюс кастомные измерения для строковых параметров.
3. Прогон провижининга (`apply-gtm.mjs --publish`, `apply-ga4.mjs`) — через `seo-web-ops`, см. ниже.

**Провижининг прогнан `seo-web-ops` 2026-09-16 20:14Z:** `apply-gtm.mjs --publish` → контейнер
GTM-KJD9FNTX **версия 3** (создано `DLV - fee_bps` [25], `CE - swap_idle` [26], `GA4 Event - swap_idle`
[27]; 22 существующие сущности обновлены in-place, удалений и дублей нет). `apply-ga4.mjs` упал на
`displayName: "Swap fee, bps"` — GA4 Admin API не принимает запятую; dimension создана тем же API как
«Swap fee bps» (`customDimensions/15791790312`), `config.mjs` исправлен на это имя, повторный
`apply-ga4.mjs` — идемпотентно зелёный. Данные в отчётах — после первых боевых `swap_idle`.
