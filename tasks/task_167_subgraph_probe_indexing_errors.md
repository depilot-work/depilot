# task_167 — проба `subgraph:<chain>` пишет `TimeoutError`, когда у индексаторов `indexing_error`, и держит `/api/health` 4 с

**Статус:** done · **Severity:** S4 · **Источник:** `qa-workspace` `quality/hygiene.md` п.38 (daily 10-10).

## Симптом

С 10-09 03:28Z `subgraph:1` непрерывно красная с `detail: TimeoutError`. Причина другая: все четыре индексатора
сабграфа Ethereum отказывают в аттестации (`BadResponse(no attestation: indexing_error)`). По `failed[]` и по
алерту 🟡 не отличить «сабграф медленный» от «индекс сломан». Кроме того, каждый `/api/health` ждёт полный
бюджет пробы: origin p95 у Cloudflare 4 040 мс.

## Доказательство

10-10 ≈ 07:50Z, `envelop-devops`, с прода и с CI-бокса:

* `_meta` отвечает за 0.15 с, `hasIndexingErrors: true`, индекс в 30 с от головы;
* запрос сущностей — `bad indexers: {…}` за 2.2 с;
* ровно запрос пробы (`SUBGRAPH_PROBE_QUERY`) — то же за 15.6–15.8 с при бюджете 4 с.

## Что сделано

`probeSubgraph` (`src/lib/server/health.ts`) параллельно с запросом пробы спрашивает
`{ _meta { hasIndexingErrors block { number } } }`.

* `hasIndexingErrors: true`: запросу сущностей даётся ещё 1 с. У сабграфа бывают нефатальные ошибки индексации,
  при которых сущности отдаются нормально, и это быстро. Если за 1 с ответа нет, проба красная с
  `detail: "indexing errors, indexed to block N"`, а висящий запрос отменяется.
* Иначе всё как раньше: решает ответ на запрос сущностей (`errors` первыми, затем отставание индекса).

Тесты (`health.test.ts`): «indexing errors» вместо ожидания бюджета, висящий запрос отменён, ответ меньше
чем за 2.5 с; нефатальные ошибки при живых сущностях — проба зелёная. Живой прогон 2026-10-11 по четырём
сетям: 130 / 8453 / 42161 — зелёные за 70–150 мс; 1 — `bad indexers…` за 0.6 с (сейчас шлюз отвечает быстро).

## Как проверить

`curl -s https://unisafe.envelop.is/api/health | jq -r '.checks[]|select(.name=="subgraph:1")|"\(.ok) \(.ms) \(.detail)"'`
→ пока индекс Ethereum сломан: `false`, `ms` около 1 000–1 500 (а не 4 000), `detail` — `indexing errors…` или
`gateway: bad indexers…`, но не `TimeoutError`.
