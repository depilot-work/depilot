# task_271 — чат в Hero: дневной бюджет списывать за валидный вопрос, добавить потолок на клиента

Находка дежурного: `qa-workspace/quality/findings/2026-11-16-hero-chat-daily-cap-spent-by-one-client.md` (S3).

## Симптом

Один клиент пустыми или мусорными `POST /api/start/ask` за ≈ 2.8 ч исчерпывает дневной лимит чата на весь сайт
(`START_ASK_DAILY_CAP`, 1000). После этого все посетители до полуночи UTC получают `{fallback: true}` вместо ответа.

## Доказательство (код `master` `7fe5459`)

```
src/app/api/start/ask/route.ts
 20  if (!admitAsk(req.headers.get("cf-connecting-ip") ?? "unknown")) return FALLBACK();   // первая строка обработчика
 25    return FALLBACK();                                    // тело не JSON — уже после списания
 27  if (typeof body.question !== "string" || !body.question.trim() || …) return FALLBACK();
src/lib/server/startAsk.ts
 25  const DAILY_CAP = Number(process.env.START_ASK_DAILY_CAP ?? 1000);
244  perClient: new RpcLimiter({ rate: 0.1, burst: 10 })    // 6/мин после 10 подряд
250  if (l.count >= DAILY_CAP) return false;
251  if (!l.perClient.take(client, now).allowed) return false;
252  l.count++;
```

10 + 0.1/с × 9900 с ≈ 1000: одного IP хватает за 2.75 ч. Отдельного правила Cloudflare на `/api/start/ask` нет
(rate-limit ставился на `/mcp` и `/v2`).

## Что делать

1. Разделить `admitAsk` на две функции в `src/lib/server/startAsk.ts`:
   * `admitRate(client, now)` — только поминутный `perClient` (как сейчас), вызывается первой строкой роута;
   * `spendBudget(client, now)` — дневной сброс (как сейчас по `day`), проверка `count < DAILY_CAP` и **потолок на
     клиента** `START_ASK_CLIENT_DAILY_CAP` (по умолчанию 50, `Map<client, number>`, сбрасывается вместе с `day`);
     увеличивает оба счётчика. Вызывается в роуте **после** проверки тела (после стр. 27), непосредственно перед `ask`.
2. Состояние держать там же, где сейчас (`globalThis[LIMITS_KEY]`), чтобы пережить перезагрузку модулей Next.
3. Ответы на отказ не менять: `FALLBACK()`.
4. `admitAsk` удалить или оставить обёрткой, которую тесты больше не используют. Существующие тесты не переписывать —
   дописать новые.

## Как проверить

1. Юнит (`startAsk.test.ts`): 1000 вызовов роута с невалидным телом от 1000 разных `cf-connecting-ip` → следующий
   валидный вопрос доходит до `ask` (стаб модели), а не `fallback`.
2. Юнит: один клиент после 50 валидных вопросов за сутки получает `fallback`, другой клиент в тот же момент — ответ.
3. Юнит: смена UTC-суток сбрасывает оба счётчика.
4. `npm run lint && npm run typecheck && npm run coverage` зелёные.
