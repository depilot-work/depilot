# task_105 — the subgraph path trusts `feeTier`, and on Base it is wrong

## Симптом

`fetchHooklessPools` (`src/lib/data/pools.ts:230`) строит `PoolCandidate` прямо из ответа сабграфа:

```ts
fee: Number(p.feeTier),
tickSpacing: Number(p.tickSpacing),
```

Ни одной проверки против `p.id`. Для пула, у которого `feeTier` — **эффективная** комиссия, а не
комиссия из `PoolKey`, мы получаем ключ, который хешируется в другой `poolId`: аллокация в такой пул
уйдёт в несуществующий ключ (`UnknownPool` на менеджере), а страница пула и кэш будут ключеваться
мусором.

## Доказательство (2026-09-13, прод-сабграфы из `config/subgraphs.ts`)

Взял 12 топовых бесхучных пулов с TVL ≥ $10k и пересчитал
`keccak256(abi.encode(currency0, currency1, fee, tickSpacing, hooks))`:

| Сеть | Воспроизвелось | Не воспроизвелось |
|---|---:|---:|
| Unichain (130) | 12 | 0 |
| **Base (8453)** | 10 | **2** |

Один из двух разобран до конца:

```
pool  0x534b0833e499146d66fc2af394f1fbcd54b7530edfc4114ca437f2ded77f0b79
сабграф говорит:  feeTier 10990, tickSpacing 200
настоящий ключ:   fee 10000,     tickSpacing 200
```

Второй (`0x45b5071121b28bd8…`, `feeTier 900100 / ts 18000`) не сошёлся ни с одним кандидатом из
`{100, 500, 3000, 10000, 20000, 8388608, 900100} × {1, 10, 60, 200, 400, 2000, 18000}` — то есть там
расходится что-то ещё, и это надо выяснить отдельно, а не глушить перебором.

Дефект не наш: та же болезнь у **официального** сабграфа Uniswap на Arbitrum — пул
`0xfc7b3ad139daaf1e9c3637ed921c154d1b04286f8a82b805a6c352da57028653` отдаётся как `feeTier 625`, а
хеш сходится только на `fee 500, tickSpacing 10`. Это же записано в `FEEDBACK.md` как претензия к
Uniswap.

## Причина

Перебор кандидатов (`resolvePoolKeyParams`, `src/lib/data/exploreGateway.ts:58`) написан **только для
explore-шлюза**, потому что дефект нашли там (task_021). Когда добавили путь через сабграф, его сочли
достоверным — комментарий в `pools.ts:176` так и говорит: «Prefers the V4 subgraph (full data, incl.
tickSpacing/decimals)». На Unichain это верно, на Base нет, и никто не проверил.

## Что делать

1. В `fetchHooklessPools` после маппинга **проверять каждый пул**: пересчитать `poolId` из
   `(currency0, currency1, fee, tickSpacing, hooks)` и сравнить с `p.id`.
2. Сошлось — отдавать как есть (это большинство, лишней работы почти нет).
3. Не сошлось — прогнать тот же `resolvePoolKeyParams`, что и для шлюза, и отдавать восстановленный
   ключ. Прообраз хеша исключает ложные срабатывания, так что это безопасно.
4. Не восстановилось — **выбросить пул из выдачи** и посчитать его в метрике, а не отдавать ключ,
   которым нельзя пользоваться. Сейчас такой пул доходит до UI и ломается на транзакции.
5. Тест на реальных данных: зафиксировать оба пула Base из раздела «Доказательство» как фикстуры.

## Почему это не «потом»

Пул `0x534b0833…` — это ETH / `0xb200…` с TVL выше $10k, он попадает в первую дюжину выдачи на Base.
Любой, кто выберет его в Explore и нажмёт allocate, получит реверт.

## Обновление 2026-09-14: это уже упало в проде, на mainnet

`/api/health` = `degraded`, `discovery:1` (`critical:true`) падает **каждый цикл revalidate** —
24 события в час, непрерывно с `2026-09-13T21:22 UTC` (были и более ранние эпизоды с 12-го).
Алерты в Envelop-WatchDog уходят и повторяются каждые 30 минут; сторож и синки при этом здоровы,
индекс отстаёт на 0 блоков.

**Причина не в шлюзе.** Explore-шлюз с прод-бокса отвечает `200` за 1.3 с, 300 записей `poolStats`.
Через наш фильтр (`V4` + пустой хук + оба символа стейблы + TVL ≥ $1000) проходят **восемь** пулов:

```
USDT/USDS  feeTier=6   $50.2M      USDC/USDT feeTier=10  $4.3M
PYUSD/USDS feeTier=6   $39.9M      USDE/USDC feeTier=31  $2.2M
USDC/USDT  feeTier=9   $7.7M       USDE/USDT feeTier=57  $1.2M
USDC/USDT  feeTier=12  $6.8M       DAI/USDT  feeTier=86  $0.8M
```

Восемь входит, **ноль выходит**: всех отбрасывает восстановление ключа
(`if (!f) continue` после `v(e.id, c0, c1, Number(e.feeTier))`). Эффективные комиссии стали
однозначными — 6, 9, 10, 12, 31, 57, 86, — и сетка кандидатов `STATIC_FEE_TIERS × COMMON_TICK_SPACINGS`
по ним не сходится ни разу. Раньше хотя бы один пул (USDC/USDT, fee 100) попадал — отсюда «1 pools»
в снапшоте.

Два следствия для этой задачи:

- **Фолбэк не страхует.** `tried: ["explore","topV4"]` — `fetchTopV4Pools` падает вместе с основным
  путём, потому что использует то же восстановление. Проверить и это.
- **`detail` в `/api/health` вводит в заблуждение.** «1 pools via gateway» — размер протухшего
  снапшота, а не результат живого вызова; живой отдаёт ноль. Читается как «почти работает».
  Показывать там число из последнего *успешного* вызова и возраст отдельно.

Дословно из логов прода:

```
{"evt":"cache.revalidate.failed","key":"stable-pools,1","reason":"discovery returned no pools","tried":["explore","topV4"]}
{"evt":"health.probe.failed","name":"discovery:1","critical":true,"detail":"1 pools via gateway, snapshot 485m old — stale beyond 2x TTL"}
```

## Сделано 2026-09-16 (ветка `task/105-poolkey-verified`, вместе с task_106)

* `src/lib/data/poolKey.ts` (новый) — арифметика PoolKey ↔ poolId вынесена из `exploreGateway.ts`:
  `resolvePoolKeyParams` получил **третью пробу** — перебор `fee` вниз от `gatewayFee - 1` в полосе
  1000 × `COMMON_TICK_SPACINGS`; `poolIdMatches` — проверка ключа по хэшу.
* `fetchHooklessPools` (сабграф): каждая строка проверяется `poolIdMatches`; при расхождении —
  `resolvePoolKeyParams`; не восстановилось — строка **выбрасывается** и считается событием
  `{"evt":"discovery.poolkey.unresolved","chainId":…,"dropped":N,"kept":M}` в stdout контейнера.
* Фикстуры: два пула Base из «Доказательства» (`0x534b…` → 10000/200, `0x45b5…` → drop) в
  `pools.test.ts`; три строки mainnet-шлюза (USDT/USDS 6 → 5/1, PYUSD/USDS 6 → 5/1, USDC/USDT
  9 → 7/1) в `exploreGateway.test.ts`. Тест «PYUSD/USDS — хукованный» переписан: он утверждал
  обратное истине (ключ 5/1 воспроизводит id), `task_021` исправлен той же правкой.
* Полоса 1000 выбрана по цене промаха: 14 000 хэшей ≈ 0,5 с на пул, который не восстанавливается
  (три таких в топе Base); полоса 5000 стоила 3 с.

**Проверка после деплоя:** `curl -s 'https://unisafe.envelop.is/api/pools/1?stableOnly=true'` →
≥ 8 пулов, среди них `0x3b1b1f2e…` с `fee: 5, tickSpacing: 1`; `docker logs` за сутки — 0 строк
`cache.revalidate.failed` с `stable-pools,1`; `/api/health` — `discovery:1` зелёная сутки.
