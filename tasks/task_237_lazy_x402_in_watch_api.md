# task_237 — x402 и zod попали в первую загрузку `/app` и страницы менеджера (+29 % JS): грузить платёжный клиент лениво

**Ветка:** `task/237-lazy-x402` · **Статус:** открыта
**Находка:** `qa-workspace/quality/findings/2026-11-09-app-first-load-js-grew-29-pct-x402-zod.md`
**Severity:** S3 (домен C — клиентский UX, порог `ux.md` §4 «+20 % JS за неделю»)

## Симптом

За неделю 11-02 → 11-09 JS первой загрузки (br по проводу, сумма `<script src>` из SSR-HTML) вырос:

| маршрут | 11-02 | 11-09 | Δ |
|---|---:|---:|---:|
| `/app` | 358.1 KiB | **462.3** | **+29 %** |
| `/manager/42161/0xd9c9b719…7de8` | 407.9 | **518.1** | **+27 %** |
| `/`, `/agents`, `/strategies` | ≈ 193–197 | без изменений | — |

Прирост — один новый чанк (на проде 11-09 `/_next/static/chunks/17drg1fe_tqul.js`, 104.5 KiB br, 443 KB распакованно).
Это zod 4 целиком (`_zod.parse`, `toJSONSchema`). Платёжный код нужен только тому, кто нажимает «Pay» у Watcher
(task_234). Остальные посетители `/app` его просто скачивают и парсят.

## Корень (подтверждён чтением кода `master` `fb7ab65`)

```
src/hooks/useManagers.ts:9   import { fetchOwnedFromMonitor } from "@/lib/watchApi";          (task_235)
src/lib/watchApi.ts:2        import { x402Client, x402HTTPClient } from "@x402/core/client";  (task_232)
src/lib/watchApi.ts:3        import { ExactEvmScheme } from "@x402/evm/exact/client";
```

`@x402/core` и `@x402/evm` 2.30.0 зависят от `zod ^4.6.6`. В `watchApi.ts` x402 используется только в `payHeaders`
(`:109–119`), которую вызывает только `src/components/strategies/WatchPanel.tsx:91`. Статический импорт на верху модуля
тянет x402 и zod всем потребителям `watchApi.ts`, включая список менеджеров на `/app`.

## Что сделать

1. В `src/lib/watchApi.ts` убрать статические импорты `@x402/*`. Внутри `payHeaders` загружать их динамически:

   ```ts
   const [{ x402Client, x402HTTPClient }, { ExactEvmScheme }] = await Promise.all([
     import("@x402/core/client"),
     import("@x402/evm/exact/client"),
   ]);
   ```

   `payHeaders` уже `async`, сигнатура и поведение не меняются. Импорт типов, если он нужен, — только `import type`.
2. Добавить `src/lib/watchApi.test.ts`, которого сейчас нет. Достаточно двух проверок:
   * `dueSummary` разбирает `accepts` (сумма в USDC, `chainIds`);
   * регресс бандла: `src/lib/watchApi.ts` не содержит статического `from "@x402/` (тест читает исходник через `fs` и
     проверяет регэкспом `^import [^\n]* from "@x402/` с флагом `m`). Дёшево и ловит ровно этот класс.
3. Других мест не трогать. `@x402/*` в `insight/` (сервер) остаётся как есть.

## Как проверить

* `npm run lint && npm run typecheck && npm run coverage && npm run build` зелёные.
* После выката, обход дежурного `.duty/walk-2026-10-12.mjs` с живыми менеджерами: `/app` ≤ 370 KiB br,
  `/manager/42161/0xd9c9b719a2ce51ac71996109c6f08d3e37597de8` ≤ 420 KiB.
* Ни один `<script src>` в SSR-HTML `/app` не содержит `_zod.parse`: `curl` каждого, `grep -c _zod.parse` = 0.
* Оплата Watcher (`/strategies/<slug>` → Watch → 402 → подпись → 201) работает как раньше. Это ручная проверка с
  кошельком, она за владельцем.
