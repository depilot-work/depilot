import { fetchPool, PoolStatsRejected, type PoolStats } from "./pools";
import { logHealthLine } from "@/lib/server/healthLog";

// Кэширование одной записи пула — в одном месте, потому что мест вызова два.
//
// Появилось в task_074 против регрессии task_066. `unstable_cache` сериализует возвращаемое значение
// через `JSON.stringify`, а `PoolStats.liquidity` — `bigint`, который `JSON.stringify` не умеет и на
// котором бросает. До task_066 подмена на строку жила ВНУТРИ кэшируемой функции; вынося общую
// деградацию в `poolView.ts`, конвертацию оставили снаружи — и запись в Data Cache стала падать на
// каждом запросе к пулу сети с исправным сабграфом. Пользователь этого не видел: ответ отдавался
// корректный, 200, с `liquidity` строкой. Не наполнялся кэш — то есть `revalidate` не действовал
// вовсе, и каждый запрос уходил в платный The Graph.
//
// Отсюда форма модуля. Конвертация и кэш склеены в одну функцию, которую нельзя вызвать «наполовину»:
// разъехаться они больше не могут, потому что между ними нет шва. А `cache` передаётся аргументом,
// а не импортируется, — `src/lib` намеренно не знает про `next/cache` (кроме этого правила, его
// держат все остальные модули данных), и благодаря этому дефект накрывается обычным тестом без
// рантайма Next. Тестами он и накрыт: `poolCache.test.ts` проверяет не результат, а то, что значение,
// уходящее в кэш, переживает `JSON.stringify`.

/** `PoolStats` в форме, которую переживает `JSON.stringify`: `liquidity` строкой. */
export type WirePoolStats = Omit<PoolStats, "liquidity"> & { liquidity: string };

export const toWirePool = (p: PoolStats): WirePoolStats => ({ ...p, liquidity: p.liquidity.toString() });
export const fromWirePool = (w: WirePoolStats): PoolStats => ({ ...w, liquidity: BigInt(w.liquidity) });

/**
 * Сколько держать последний отказ индекса сети и отвечать им, не ходя наверх (мс).
 *
 * `unstable_cache` не кэширует исключение: пока сабграф красный, КАЖДЫЙ запрос страницы пула шёл на
 * шлюз и ждал его полный ответ — 9–12 с TTFB на каждом визите пять суток подряд (task_116). Минута —
 * это «спросить шлюз не чаще раза в минуту», а не «считать индекс мёртвым»: следующий запрос после
 * неё идёт наверх снова. `null` («пула нет») сюда не попадает — это ответ, а не отказ.
 */
export const POOL_ERROR_TTL_MS = 60_000;

/** Как часто одна сеть может оставить строку `pool.fetch.failed` (мс) — стоимость стока, не сигнала. */
const POOL_FAILURE_LOG_INTERVAL_MS = 60_000;

type RecentFailure = { error: Error; at: number; logged: number };
// On `globalThis`, not at module level: Next compiles the API route and the page into separate
// server chunks, each with its own copy of this module, and a Map here was two Maps — the first
// deploy of task_116 logged the same chain's failure twice four seconds apart, once per surface,
// and the page paid its 3 s after the route had just learned the answer.
const FAILURES_KEY = Symbol.for("unisafe.poolFetchFailures");
const recentFailures: Map<number, RecentFailure> = ((globalThis as Record<symbol, unknown>)[FAILURES_KEY] ??=
  new Map<number, RecentFailure>()) as Map<number, RecentFailure>;

/**
 * Последний отказ индекса этой сети, если он моложе `POOL_ERROR_TTL_MS`. Читает проба
 * `subgraph:<chain>`: её бюджет (4 с) короче ответа шлюза при `bad indexers`, и без этого она
 * говорила `TimeoutError`, когда правда — `bad indexers` (task_116 п.5).
 */
export function recentPoolFetchError(chainId: number, now: number = Date.now()): string | undefined {
  const f = recentFailures.get(chainId);
  return f && now - f.at <= POOL_ERROR_TTL_MS ? reasonOf(f.error) : undefined;
}

/** `TimeoutError` by name, anything else by its message — the same word the log line carries. */
const reasonOf = (error: Error): string => (error.name !== "Error" && error.name ? error.name : compact(error.message));

/** Только для тестов: забыть все отказы. */
export function resetPoolFetchFailures(): void {
  recentFailures.clear();
}

/** Форма `unstable_cache`, сведённая к тому, чем здесь пользуются. */
export type CacheWrapper = <T>(
  fn: () => Promise<T>,
  keyParts: string[],
  opts: { revalidate: number; tags: string[] },
) => () => Promise<T>;

/**
 * Загрузчик пула через кэш вызывающего, годный как `loadPool` для `loadPoolView`.
 *
 * `keyPrefix` разный у роута и у страницы (`"pool"` и `"page-pool"`) — это сознательно: у них разные
 * TTL, и общий ключ заставил бы одну поверхность жить по чужому. Общий у них тег, поэтому точечная
 * инвалидация задевает обе.
 */
export function cachedPoolLoader(
  cache: CacheWrapper,
  opts: {
    keyPrefix: string;
    revalidate: number;
    now?: () => number;
    log?: (line: string) => void;
    /**
     * The chain's token → USD map `fetchPool` values the pool by (task_155) — `tokenPricesUsd` at the
     * call sites, passed in because this module stays free of `next/cache`. Without it only the
     * chain's allowlisted stables are priced, and every other pool's TVL is "—".
     */
    prices?: (chainId: number) => Promise<Record<string, number>>;
  },
  fetchImpl?: (chainId: number, poolId: string) => Promise<PoolStats | null>,
): (chainId: number, poolId: string) => Promise<PoolStats | null> {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? logHealthLine;
  const load = fetchImpl ?? ((c: number, id: string) => fetchPool(c, id, { prices: opts.prices ? opts.prices(c) : {} }));
  return async (chainId, poolId) => {
    const id = poolId.toLowerCase();
    const wire = await cache<WirePoolStats | RejectedWire | null>(
      async () => {
        // Отрицательный кэш на сеть, не на пул: отказ индекса общий для всех пулов сети, и страница
        // соседнего пула не должна платить свои 3 с за то, что уже известно.
        const recent = recentFailures.get(chainId);
        const started = now();
        if (recent && started - recent.at <= POOL_ERROR_TTL_MS) throw recent.error;
        try {
          const p = await load(chainId, id);
          return p ? toWirePool(p) : null;
        } catch (e) {
          // An impossible balance — or an implausible valuation (task_155) — is an ANSWER, not an
          // outage (task_125): the index is up, and its other pools are fine. So it stays out of the
          // per-chain memory above and is returned —
          // cached for the full `revalidate` like any answer, which is also what keeps the log line
          // to one per cache fill — and turned back into the throw `loadPoolView` expects below.
          if (e instanceof PoolStatsRejected) {
            log(
              JSON.stringify({
                evt: "pool.stats.rejected",
                t: now(),
                chainId,
                poolId: id,
                reason: e.reason,
                detail: e.detail,
                version: process.env.APP_COMMIT || "dev",
              }),
            );
            return { rejected: e.reason, detail: e.detail };
          }
          const error = asError(e);
          const at = now();
          const logged = recent && at - recent.logged < POOL_FAILURE_LOG_INTERVAL_MS ? recent.logged : at;
          recentFailures.set(chainId, { error, at, logged });
          // Одно структурное событие в тот же сток, что `cache.revalidate.failed`: до task_116 ни
          // 502, ни десятисекундный ответ не оставляли в журнале ни строки.
          if (logged === at) {
            log(
              JSON.stringify({
                evt: "pool.fetch.failed",
                t: at,
                chainId,
                poolId: id,
                reason: reasonOf(error),
                ms: at - started,
                version: process.env.APP_COMMIT || "dev",
              }),
            );
          }
          throw error;
        }
      },
      [opts.keyPrefix, String(chainId), id],
      { revalidate: opts.revalidate, tags: [`pool-${chainId}-${id}`] },
    )();
    if (wire && "rejected" in wire) throw new PoolStatsRejected(wire.rejected, wire.detail);
    return wire ? fromWirePool(wire) : null;
  };
}

/** A rejected record as the cache holds it: plain data, because a thrown error is never cached. */
type RejectedWire = { rejected: PoolStatsRejected["reason"]; detail: string };

/**
 * The thrown thing as an Error that keeps its name. Not `instanceof Error`: an aborted fetch throws a
 * DOMException, which does not extend Error in every runtime, and its `name` ("TimeoutError") is the
 * whole reason.
 */
const asError = (e: unknown): Error => {
  if (e instanceof Error) return e;
  const { name, message } = (e ?? {}) as { name?: unknown; message?: unknown };
  const error = new Error(typeof message === "string" ? message : String(e));
  if (typeof name === "string" && name) error.name = name;
  return error;
};

const compact = (message: string): string => {
  const one = message.replace(/\s+/g, " ").trim();
  return one.length > 160 ? `${one.slice(0, 159)}…` : one || "failed";
};
