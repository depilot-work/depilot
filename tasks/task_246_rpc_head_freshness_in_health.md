heal: tests-rewrite — проба `rpc:<chain>` меняет состав батча, моки `health.test.ts` (строки с id 1/2) придётся расширить

# task_246 — `/api/health` и `lp-insight /healthz` не замечают застывшую или откатившуюся голову сети

Находка: `qa-workspace` `quality/findings/2026-11-11-head-freshness-unchecked-stale-node-reads-green.md` (S3).

## Симптом

* **11-10 21:29Z → 11-11 01:32Z** нода за `MAINNET_RPC_URL` стояла на блоке ≈ 26 387 208 (geth BAD BLOCK #26387209).
  Пользователь Ethereum 4 часа видел состояние 21:29Z. При этом `/api/health` был `ok`, синтетика — OK.
* **С 01:32Z** нода откатилась к генезису (`eth_blockNumber = 0x0`). `lp-insight /healthz` для сети 1 отдаёт
  `head_block: 0, lag_blocks: 0, stale: false`, то есть называет её здоровой.

## Доказательство

```
$ curl -sS https://unisafe.envelop.is/healthz | jq '.chains[0]'      # 2026-11-11 ≈07:36Z
{ "chain_id": 1, "schema": "eth", "indexed_to_block": 26390217,
  "head_block": 0, "lag_blocks": 0, "budget_blocks": 50, "stale": false }
```

`envelop-devops`, 11-11 ≈07:35Z: в `health.ndjson` нет ни одного события `rpc:1` с 21:29Z до 01:32:55Z, синтетика за
это время — все OK.

Код (`master` `67e402a`):

* `src/lib/server/health.ts:166–186` (`probeChain`) шлёт батч `eth_blockNumber` + `eth_getCode(lens)` и проверяет
  только, что `result` у `eth_blockNumber` — строка. Возраст головы не проверяется.
* `insight/lag.ts:31–32`:
  ```ts
  const raw = cursor !== undefined && head !== undefined ? head - cursor : undefined;
  const lag = raw === undefined ? undefined : Math.max(0, raw);
  ```
  Зажим в 0 писался под «индекс впереди головы на 1–2 блока» (комментарий, строки 25–30), но гасит и `0 − 26 390 217`.

## Что делать

1. **`probeChain`:** заменить `eth_blockNumber` на `eth_getBlockByNumber("latest", false)` или добавить его третьей
   строкой. Брать `number` и `timestamp`. Если `now − timestamp` больше порога сети — `ok: false`,
   `detail: "head <N> is <age> old"`. Порог — константа по сети, щедрая к нормальным паузам:
   * 1 — 120 с;
   * 130 / 8453 — 60 с;
   * 42161 — 60 с;
   * 1301 (testnet, `critical: false`) — 300 с.

   Блок с номером 0 — всегда `ok: false`. Строку без `timestamp` считать «throttled/missing row» по правилам task_117,
   а не здоровьем.
2. **`lagVerdict`:** если `head < cursor − budget` (голова ниже индекса больше, чем на бюджет), вернуть `stale: null`
   (голову измерить нельзя, как при отсутствии клиента) и `lag_blocks: null`. Оставить `head_block` как есть, чтобы
   число было видно. Малое опережение индекса (`lagVerdict(100, 98, 50)`) по-прежнему даёт `lag 0, stale: false`.
3. Лог: проба, упавшая по возрасту головы, пишет в `health.ndjson` то же событие, что и сейчас
   (`health.probe.failed`), с `detail` про возраст. Новых типов событий не нужно.

Тесты: `health.test.ts` мокает батч строками `{id:1,result:"0x10"},{id:2,result:"0x6080"}`. Моки нужно расширить
блоком с `timestamp`, отсюда `heal: tests-rewrite`. Утверждения существующих тестов (`no code at lens`, throttle-ретрай
task_117/176) сохраняются.

## Как проверить

1. `health.test.ts`, новые кейсы:
   * голова с `timestamp` = now − 10 мин на сети 1 → `ok:false`, `detail` содержит возраст;
   * голова свежая → `ok:true`;
   * `number = 0x0` → `ok:false`.
2. `insight/lag.test.ts`, новые кейсы:
   * `lagVerdict(26390217, 0, 50)` → `stale: null`, `lag_blocks: null`, `head_block: 0`;
   * `lagVerdict(100, 98, 50)` → `stale: false` (без изменений).
3. `npm run lint && npm run typecheck && npm run coverage && npm run build` — зелёные.
4. На проде после выката: если сеть 1 ещё в ресинке, `/healthz` chain 1 больше не отдаёт `stale: false`.
