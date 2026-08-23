# task_066 — Страница пула жёстко падает, когда сабграф сети отвечает отказом

**Ветка:** `task/066-pool-page-subgraph-fallback`
**Находка:** `qa-workspace/quality/findings/2026-08-17-pool-page-hard-fails-without-subgraph.md`
**Severity:** S3 (домен A). Обоснование нижней severity — в находке.

## Симптом

Два симптома, один корень.

**1. Транзиторный.** На Unichain (130) страница пула `/pool/130/<poolId>` вместо карточки пула
отдаёт красную панель **«Failed to load pool.»**. Держится непрерывно с **2026-08-16 03:30 UTC**
(~29.5 ч на момент задачи), пока сабграф Unichain отвечает `bad indexers`.

**2. Постоянный, и он шире.** На Ethereum (1), Arbitrum (42161) и Unichain Sepolia (1301) та же
страница **всегда** показывает панель «No pool index (subgraph) for this chain.» и никогда — карточку
пула. Не из-за отказа, а по построению: `V4_SUBGRAPH_IDS` заполнен только для 130 и 8453.

Итого карточку пула в принципе может показать 2 сети из 5, и сегодня из них работает 1.

На страницу есть живой навигационный путь: карточка менеджера → панель комиссий пула → ссылка на пул
(`src/components/manager/PoolFeesPanel.tsx:75`). То есть владелец менеджера, кликнув по своему пулу,
попадает либо на ошибку (Unichain), либо на пустую панель (Arbitrum — а это как раз сеть, где живёт
работающий менеджер `arb-vol` с деньгами).

Ключевое: **API-роут того же пула деградирует корректно** и отдаёт APR с гейтвея. Ломается только
страница. Два потребителя одной и той же функции ведут себя по-разному.

## Доказательство

Прод `377dd821`. Снято 2026-08-17, перепроверено дважды с интервалом ~40 минут.

Страница на Unichain против Base (тот же код, живой сабграф) — контроль:

    $ curl -sS "https://unisafe.envelop.is/pool/130/0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9" \
        | grep -c "Failed to load pool\."
    1

    $ curl -sS "https://unisafe.envelop.is/pool/8453/0xe000cf0bb619e837a8efcfa287bb09f71f996c75ca76c3d19307fcfc9cd0716a" \
        | grep -c "Failed to load pool\."
    0        # карточка отрисовалась

Постоянная половина — Arbitrum, при полностью живом гейтвее:

    $ curl -s "https://unisafe.envelop.is/pool/42161/0xe87eaa688e2237a26fcb9c8d790712b85809490df51e0c386cd4c1e725125380" \
        | grep -o "No pool index (subgraph) for this chain."
    No pool index (subgraph) for this chain.

    $ curl -s "https://unisafe.envelop.is/api/pools/42161" | jq -c '{source, tried, n:(.pools|length)}'
    {"source":"gateway","tried":["explore"],"n":4}       # данные для карточки есть

API-роут по тому же пулу на Unichain в тот же момент — **работает**:

    $ curl -sS "https://unisafe.envelop.is/api/pool/130/0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9"
    {"pool":null,
     "apr":{"pct":0.03621144029787708,"windowDays":1,"source":"gateway"},
     "poolError":"bad indexers: {0x3b9ba748691f135b71582dc3292e5e3ed7e13341: Unavailable(too far behind),
                  0xf92f430dd8567b0d466358c79594ab58d919a6d4: BadResponse(no attestation: indexing_error)}"}
    [HTTP 200]

Причина отказа сабграфа — внешняя, на стороне The Graph, и она не поднимает тревогу:

    $ curl -sS https://unisafe.envelop.is/api/health | jq -c '{status, failed}'
    {"status":"ok","failed":["subgraph:130"]}

Длительность — по `health.probe.failed` из логов контейнера: **362 падения `subgraph:130`** за
неделю (08-15: 1 блип · 08-16: 259 · 08-17 до 08:01: 102), непрерывная серия с 2026-08-16 03:30:33Z.
Латентность ответа 223–268 мс — гейтвей отвечает быстро и отказом, а не тормозит. `discovery:130`
при этом зелёный (6 пулов через gateway): падает только сабграф-запрос, а не весь путь к Unichain.

## Корень

`src/app/pool/[chainId]/[poolId]/page.tsx:19-29`:

    const hasSource = !!V4_SUBGRAPH_IDS[chainId];

    let pool: PoolStats | null = null;
    let failed = false;
    if (hasSource) {
      try {
        pool = await fetchPool(chainId, poolId);
      } catch {
        failed = true;
      }
    }

Обе половины симптома видны прямо здесь:

* `hasSource` — единственный источник данных, который знает страница, это сабграф. Нет сабграфа →
  ветка «No pool index», и неважно, что гейтвей отвечает;
* `catch { failed = true }` — любое исключение становится панелью «Failed to load pool.».
  `fetchPool` (`src/lib/data/pools.ts:267`) на ответ с `errors` бросает
  `new Error(json.errors[0]?.message)`, так что при живом «bad indexers» страница уходит в `failed`
  гарантированно.

При этом в соседнем `src/app/api/pool/[chainId]/[poolId]/route.ts:51-76` этот же класс отказа **уже
разобран явно**, и в комментарии описан буквально наш случай:

    // A failing subgraph must not take the APR down with it. The Graph's decentralised indexers go
    // stale in windows ("bad indexers: … indexing_error" — Unichain was answering exactly that while
    // this was written), and letting it throw here would re-create the very dash task_056 exists to
    // remove, on the one chain that still has a subgraph. discoverPools has degraded this way since
    // task_029; this route now does too.

Роут ловит исключение в `poolError`, добирает APR через `resolvePoolApr(...)` с гейтвея и отдаёт 502
**только при полной потере** (`poolError !== undefined && apr === undefined`). На `V4_SUBGRAPH_IDS`
он не смотрит вовсе.

Итого корень — не внешний отказ (он неизбежен и предусмотрен), а **дрейф копий**: устойчивость
добавили в `discoverPools` (task_029) и в API-роут, а страницу, которая выросла из того же
`fetchPool`, забыли. Это тот класс дефекта, который `qa-workspace/quality/checklists/code.md`
называет главным системным.

## Что делать

Привести страницу к поведению API-роута — не дублируя логику, а переиспользуя её.

**Рекомендуемый вариант.** Страница ходит в свой же `GET /api/pool/[chainId]/[poolId]` вместо прямого
`fetchPool`: там уже есть и `unstable_cache` с тегами, и фолбэк APR, и правило «502 только при полной
потере». Тогда у устойчивости остаётся одна реализация, и следующий отказ индексеров не потребует
править два места. Побочно это чинит и постоянную половину: роут не смотрит на `V4_SUBGRAPH_IDS` и на
Arbitrum вернёт `pool: null` + APR с гейтвея.

Отрисовка при `pool: null, apr: {source:"gateway"}` — **деградированная карточка, а не ошибка**: пара
токенов, fee, tickSpacing и APR (с пометкой окна `windowDays: 1`) известны и без сабграфа. Панель
«Failed to load pool.» оставить только на случай `502`, то есть когда нет ни пула, ни APR. Панель
«No pool index (subgraph) for this chain.» после этого не нужна вовсе — её место занимает та же
деградированная карточка.

**Альтернатива**, если вызов своего роута из серверного компонента не нравится: вынести из `route.ts`
общий хелпер (`loadPoolWithFallback(chainId, poolId)`), возвращающий `{ pool, apr, poolError }`, и
позвать его из обоих мест. Цена — надо не забыть, что у страницы и роута разные политики кэша.

Чего делать **не** надо: помечать `subgraph:<chain>` обратно `critical: true` в `/api/health`. Это
уже пройденный круг — так делали до `task_061`, и это давало 10.8 % ложных FAIL в сутки
(`qa-workspace/quality/findings/2026-08-11-health-calls-a-fallback-covered-outage-critical.md`).

Заодно, но **отдельным** коммитом: 14-дневные бары комиссий на карточке (`poolDayData(first: 14)`)
без сабграфа не восстановить — гейтвей даёт только `volume1Day`. Их место в деградированной карточке
— явная надпись «нет данных за период», а не пустой график.

## Как проверить, что починено

1. **На стенде**, воспроизведя отказ: подменить `v4SubgraphUrl(130)` на адрес, отвечающий
   `{"errors":[{"message":"bad indexers: …"}]}`, и открыть `/pool/130/<poolId>`. Ожидание: карточка
   рисуется, APR виден с пометкой однодневного окна, надписи «Failed to load pool.» нет.
2. **Постоянная половина, воспроизводится всегда** — открыть `/pool/42161/<poolId>` для любого пула
   из `GET /api/pools/42161`. Ожидание: деградированная карточка с парой токенов, fee и APR;
   надписи «No pool index (subgraph) for this chain.» нет. Это самая дешёвая проверка из трёх —
   она не требует ни отказа, ни стенда.
3. **На проде**, пока `subgraph:130` красный (проверять по `curl -s …/api/health | jq -c '.failed'`):

       curl -sS "https://unisafe.envelop.is/pool/130/0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9" \
         | grep -c "Failed to load pool\."

   Ожидание: `0`. Контроль на Base (`/pool/8453/0xe000cf0b…`) обязан продолжать отдавать полную
   карточку — регресса быть не должно.
4. Если к моменту фикса сабграф Unichain уже поднялся, п.3 недоказателен — тогда достаточно пп.1–2,
   но ветку **нельзя** мержить без п.2: именно отсутствие проверки этой поверхности и дало 29 часов
   тихой поломки.
