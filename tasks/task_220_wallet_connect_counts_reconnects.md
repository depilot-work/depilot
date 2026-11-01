# task_220 — `wallet_connect` шлётся на каждый автореконнект, а не на подключение

Источник: находка `qa-workspace` `quality/findings/2026-11-01-wallet-connect-counts-every-reconnect.md`
(monthly 2026-11-01, срез «продукт и воронка»). Severity S3.

## Симптом

Первый шаг воронки GA4 — `wallet_connect` — меряет не «человек подключил кошелёк», а «приложение
смонтировалось с уже разрешённым кошельком». Один человек, раз подключивший MetaMask, даёт событие на
каждую полную загрузку любой страницы приложения (`/app`, `/manager/…`, переход с лендинга на `/app`).
Воронка «визит → подключение» завышена в разы, и порог `growth.md` §1 («`wallet_connect` = 0 при
≥ 3 сессиях») ловит не поломку шага входа, а отсутствие вернувшихся пользователей.

## Доказательство

GA4 `properties/544255996`, `.seo-ops/` (через `seo-web-ops`, 2026-11-01):

| окно | `wallet_connect` events | пользователей с событием | событий на пользователя |
|---|---:|---:|---:|
| всё время (с 06-01) | 558 | 27 | 20.7 |
| октябрь, все | 130 | ≤ 16 | ≥ 8.1 |
| октябрь, внешние (без TH/GE) | 57 | ≤ 11 | ≥ 5.2 |
| 2026-10-22 (день деплоя v2.2) | 26 | 3 | 8.7 |
| 10-20…10-31 | 80 | 20 пар «пользователь-день» | 4.0 на пару |

Для сравнения `wallet_disconnect` за всё время — 56 / 11: ручных отключений в 10 раз меньше
«подключений», то есть подавляющая часть `wallet_connect` не была ручным подключением.

Код, `src/components/Header.tsx:17-23`:

```tsx
const wasConnected = useRef(false);
useEffect(() => {
  if (isConnected && !wasConnected.current) track("wallet_connect", { connector: connector?.type, chain_id: chainId });
  else if (!isConnected && wasConnected.current) track("wallet_disconnect", { chain_id: chainId });
  wasConnected.current = isConnected;
}, [isConnected, connector, chainId]);
```

`Header` живёт в `src/app/(app)/layout.tsx`. `wasConnected` стартует с `false` на каждом монтировании.
`WagmiProvider` (`src/app/(app)/providers.tsx`) — с `reconnectOnMount` по умолчанию (`true`), конфиг
`src/lib/wagmi.ts` `ssr: true`: после гидрации wagmi сам переподключает сохранённый коннектор, статус идёт
`reconnecting` → `connected`, а у `@wagmi/core` `getAccount` уже в `reconnecting` отдаёт
`isConnected: !!address` (`node_modules/@wagmi/core/dist/esm/actions/getAccount.js:23-34`). Переход
`false → true` случается на каждой полной загрузке — эффект шлёт `wallet_connect`.

## Корень

Событие привязано к переходу `isConnected`, а он одинаков у ручного подключения и у автоматического
реконнекта при монтировании.

## Что делать

1. В `Header.tsx` слать `wallet_connect` только на **пользовательское** подключение: переход
   `useAccount().status` в `connected` из `connecting` (ручной `connect()`), а не из `reconnecting` и не
   из начального значения. Предыдущий `status` хранить в `useRef`, инициализированном текущим статусом
   первого рендера — первый рендер переходом не считается.
2. `wallet_disconnect` — только на переходе `connected → disconnected`; не слать на `reconnecting →
   disconnected` (неудачный автореконнект — не действие пользователя) и на размонтировании.
3. **Новых событий и параметров не добавлять**: `ANALYTICS_EVENT_PARAMS` и `analytics/config.mjs` не
   менять — тогда GTM-контейнер перепубликовывать не нужно (доступа к GTM у исполнителя нет).
4. Логику перехода вынести в чистую функцию (например `connectTransition(prev, next)` рядом с
   `src/lib/analytics.ts`) и покрыть юнит-тестом:
   * `disconnected → connecting → connected` → `wallet_connect`;
   * `disconnected → reconnecting → connected` → ничего;
   * первый рендер сразу в `connected` / `reconnecting` → ничего;
   * `connected → disconnected` → `wallet_disconnect`;
   * `reconnecting → disconnected` → ничего;
   * смена `chainId`/`connector` при `connected` → ничего.
5. Комментарий в `Header.tsx` поправить: событие = «пользователь подключил кошелёк в этой вкладке».

## Чего не делать

* Не дедуплицировать по `sessionStorage`/таймеру — это прячет симптом и ломается на нескольких вкладках.
* Не чинить фильтрами в GA4/GTM — правка должна быть в источнике.

## Как проверить

1. `npm run lint && npm run typecheck && npm run coverage` — зелёные, тест переходов есть.
2. На проде после выката: в браузере с уже подключённым MetaMask открыть `/app`, перезагрузить три раза —
   в `window.dataLayer` **нет** записей `event: "wallet_connect"`. Disconnect → Connect — ровно одна.
3. Через 7 суток после выката (дежурный, `seo-web-ops`, `daily.mjs`): `wallet_connect` events / пользователей
   с событием за неделю ≤ 2 (до фикса — 4…9).
4. Дежурный после выката пересматривает строку `quality/checklists/growth.md` §1 «`wallet_connect` = 0 при
   ≥ 3 сессиях» (это `qa-workspace`, не эта задача). Дата выката — разрыв серии GA4.
