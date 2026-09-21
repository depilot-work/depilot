# task_122 — Страница пула печатает эффективную комиссию сабграфа, а не комиссию `PoolKey`

**Статус:** done (2026-09-21, в master) · **Ветка:** `task/122-pool-page-fee-from-poolid` · **Находка:**
`qa-workspace/quality/findings/2026-09-21-pool-page-prints-the-effective-fee-the-shelf-refuses.md`
· **Severity:** S3 · **Заведена:** quality-duty weekly 2026-09-21

## Симптом

Один пул — две комиссии. Витрина создания менеджера (Arbitrum, Stable) называет USDC/USDT
`0x09588c…` пулом **0.05 %**, страница `/pool/42161/0x09588c…` рядом с парой печатает **0.0625 %**.
Пул 0.3 % `0x91d6…` на странице — **0.3499 %**. Крупнейший стейбл-пул Arbitrum `0xab05…` ($706k):
витрина fee `8`, страница `10`. Base USDC/USDbC `0x867d…`: витрина `6`, страница `7`.

## Доказательство (прод `c2468c9b`, 2026-09-21 08:30–08:50Z)

```
/api/pools/42161  (витрина, ключи сверены с poolId — task_105)
  0xab05003a…  fee 8    tickSpacing 1
  0x09588c41…  fee 500  tickSpacing 10
  0x91d62e1d…  fee 3000 tickSpacing 60

/api/pool/42161/<id>  (страница пула)
  0xab05003a…  pool.fee 10
  0x09588c41…  pool.fee 625
  0x91d62e1d…  pool.fee 3499

/api/pool/8453/0x867dbb1b…  pool.fee 7   — витрина /api/pools/8453: fee 6

HTML /pool/42161/0x09588c415f…:
  USDC<!-- -->/<!-- -->USDT<span class="ml-2 text-sm text-muted">0.0625<!-- -->%</span>
```

Истина — `poolId`:

```
keccak256(abi.encode(USDC, USDT, 8,  1, 0x0)) = 0xab05003a63d2f34ac7eec4670bca3319f0e3d2f62af5c2b9cbd69d03fd804fd2  (= id)
keccak256(abi.encode(USDC, USDT, 10, 1, 0x0)) = 0xa6334538bd88446e1375428e66f17b87aa830af8a0557aa034927d5fe9b10566  (≠)
```

## Корень

`src/lib/data/pools.ts:358`, `fetchPool`:

```ts
fee: Number(p.feeTier),
tickSpacing: Number(p.tickSpacing),
```

— без проверки. В том же файле `fetchHooklessPools` (строки 241–257, `task_105`) знает, что
`feeTier` у сабграфов Base и Arbitrum — **эффективная** комиссия («10990 for a 10000 pool, 625 for
500»), сверяет строку с `poolId` через `poolIdMatches` и восстанавливает ключ через
`resolvePoolKeyParams`. `config/subgraphs.ts:29` для Arbitrum это оговаривает прямо («Its feeTier IS
an effective fee (625 for 500/10, 3499 for 3000/60)»), но только для витрины. Страница пула читает
сабграф тем же `feeTier` и печатает его как есть (`src/app/pool/[chainId]/[poolId]/page.tsx:186`,
`{pool.fee / 10000}%`). Fallback-карточка той же страницы (`src/lib/data/poolView.ts:113`) от
эффективной комиссии гейтвея отказывается сознательно — «правдоподобное и неверное число».

Число нигде не исполняется (`usePool` в `PositionCard` `fee` не читает; ключ для аллокации
приходит из витрины или менеджера), поэтому денег не касается — это дисплей.

## Что сделать

1. Вынести проверку из `fetchHooklessPools` в хелпер (`verifyPoolKey(poolId, c0, c1, feeTier,
   tickSpacing) → { fee, tickSpacing } | null`, рядом с `poolIdMatches`/`resolvePoolKeyParams` в
   `src/lib/data/poolKey.ts`) и вызывать его из обоих мест.
2. В `fetchPool`: если ключ подтверждён или восстановлен — его `fee`/`tickSpacing`; если нет —
   `fee: undefined` (тип `PoolStats.fee` → `number | undefined`) и на странице поле не печатать,
   как уже делает fallback-карточка с `facts.fee`.
3. Тест в `pools.test.ts`: ответ сабграфа с `feeTier: "625"` для пула, чей id хэшируется с 500/10,
   → `fee: 500`; с `feeTier`, не восстанавливаемым ни одним кандидатом, → `fee: undefined`.

## Как проверить

```
curl -s https://unisafe.envelop.is/api/pool/42161/0x09588c415f6c809de684d3dd749e76d6bf0c12ac37d1d59a79e746013384a722 | jq .pool.fee   # 500
curl -s https://unisafe.envelop.is/api/pool/42161/0xab05003a63d2f34ac7eec4670bca3319f0e3d2f62af5c2b9cbd69d03fd804fd2 | jq .pool.fee   # 8
curl -s https://unisafe.envelop.is/api/pool/42161/0x91d62e1d8fb6755a9c9715fb8ea60fc0180153e3a435fde17c4cb6aba2ab6df6 | jq .pool.fee   # 3000
curl -s https://unisafe.envelop.is/api/pool/8453/0x867dbb1b6417abcb3696d5a5d9cc38cbf9f0f6d17355515fe1c8303e791832c4 | jq .pool.fee   # 6
```

и для каждого `keccak256(PoolKey)` с этим fee равен `poolId`; HTML `/pool/42161/0x09588c…`
содержит `0.05<!-- -->%`. Витрина и страница называют одну комиссию.

## Сделано (2026-09-21)

`src/lib/data/poolKey.ts`: `verifyPoolKey(poolId, c0, c1, fee, tickSpacing, hooks = 0)` — подтверждённый
ключ как есть, иначе `resolvePoolKeyParams` (только для hookless), иначе `null`; `poolIdMatches`
получил необязательный `hooks`. `fetchHooklessPools` и `fetchPool` зовут один хелпер. `PoolStats.fee`
→ `number | undefined`; страница пула печатает комиссию только когда она есть (как fallback-карточка).
Хукованный пул сверяется со своим `hooks`. Тесты: `pools.test.ts` — 625 → 500/10, верифицированный
100/1, хукованный пул с настоящим и с эффективным `feeTier`.
