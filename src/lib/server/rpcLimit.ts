// Лимитер прокси `/api/rpc/<chainId>` — токен-бакет на клиента, в памяти процесса.
//
// В памяти — и это здесь не компромисс, а верное решение: `docker-compose.yaml` поднимает ровно один
// контейнер (`container_name: unisafe_prod`, без реплик), значит один процесс видит весь трафик.
// Redis добавил бы зависимость, которая может упасть, ради состояния, которое никому не нужно
// переживать перезапуск. Тот же приём и по той же причине уже применён в `/api/pools/[chainId]`.
//
// ЧЕМ ЭТО ОТЛИЧАЕТСЯ ОТ `rpcBudget`. Тот живёт в браузере и ограничивает **одну вкладку**, чтобы
// сканы логов не устраивали себе 429 самим себе. Этот живёт на сервере и ограничивает **клиента**:
// десять вкладок одного человека или один `curl` в цикле. Первый защищает пользователя от нас,
// второй — нас от кого угодно.
//
// Порог — это НЕ защита квоты провайдера как таковой: MCP-сервер ходит к RPC напрямую, мимо прокси
// (`mcp/chain.ts`), и его расход этим лимитером не виден. Здесь защищается origin и доля браузера.

export type LimitDecision = { allowed: true } | { allowed: false; retryAfterSec: number };

/**
 * Устойчивая скорость, запросов в секунду на клиента.
 *
 * Замерено стендом `e2e/rpc-scenarios.mjs` **после** починки клиентского всплеска (task_047): любой
 * обычный экран укладывается в единицы запросов в секунду, а самый тяжёлый путь — «Load history» —
 * теперь запаян браузерным бюджетом в 20 req/s на вкладку. Сорок даёт двум вкладкам одного человека
 * работать одновременно и всё ещё отсекает цикл на `curl`.
 */
const DEFAULT_RATE = 40;

/**
 * Мгновенный запас после простоя. Холодная загрузка страницы менеджера — 8–11 запросов подряд, и
 * тормозить её лимитером бессмысленно: это не нагрузка, это первый экран.
 */
const DEFAULT_BURST = 80;

/** Максимум ключей в карте. Тот, кто крутит IP, не должен растить её без предела. */
const MAX_KEYS = 10_000;

type Bucket = { tokens: number; last: number };

export class RpcLimiter {
  private readonly rate: number;
  private readonly burst: number;
  private readonly buckets = new Map<string, Bucket>();

  constructor(opts: { rate?: number; burst?: number } = {}) {
    this.rate = opts.rate ?? DEFAULT_RATE;
    this.burst = opts.burst ?? DEFAULT_BURST;
  }

  take(key: string, now: number = Date.now()): LimitDecision {
    if (this.rate <= 0) return { allowed: true };

    if (this.buckets.size > MAX_KEYS) this.buckets.clear();

    const b = this.buckets.get(key) ?? { tokens: this.burst, last: now };
    const refill = ((now - b.last) / 1000) * this.rate;
    b.tokens = Math.min(this.burst, b.tokens + refill);
    b.last = now;

    if (b.tokens < 1) {
      this.buckets.set(key, b);
      // Округление вверх и минимум в секунду: `retry-after: 0` вием прочитает как «можно сразу» и
      // вернётся тем же миллисекундным циклом, который мы и тормозим.
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((1 - b.tokens) / this.rate)) };
    }

    b.tokens -= 1;
    this.buckets.set(key, b);
    return { allowed: true };
  }
}

/**
 * Кто клиент.
 *
 * `cf-connecting-ip` первым: наружу мы смотрим через Cloudflare, и это единственный заголовок,
 * который он ставит сам и перезаписывает. `x-forwarded-for` — запасной, из него берётся ПЕРВЫЙ хоп:
 * остальные дописывают прокси по дороге.
 *
 * Заголовок подделывается всем, кто дотянется до контейнера напрямую. Верить ему можно ровно потому,
 * что единственный вход — traefik, и это свойство инфраструктуры, а не приложения: если контейнер
 * когда-нибудь окажется доступен помимо него, лимитер станет обходимым в тот же день.
 */
export function clientKey(headers: Headers): string {
  const cf = headers.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const xff = headers.get("x-forwarded-for");
  if (xff) return (xff.split(",")[0] ?? "").trim() || "unknown";
  return "unknown";
}

/** Один лимитер на процесс. */
export const rpcLimiter = new RpcLimiter();
