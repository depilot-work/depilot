import { fetchPool, type PoolStats } from "./pools";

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
  opts: { keyPrefix: string; revalidate: number },
  fetchImpl: (chainId: number, poolId: string) => Promise<PoolStats | null> = fetchPool,
): (chainId: number, poolId: string) => Promise<PoolStats | null> {
  return async (chainId, poolId) => {
    const id = poolId.toLowerCase();
    const wire = await cache<WirePoolStats | null>(
      async () => {
        const p = await fetchImpl(chainId, id);
        return p ? toWirePool(p) : null;
      },
      [opts.keyPrefix, String(chainId), id],
      { revalidate: opts.revalidate, tags: [`pool-${chainId}-${id}`] },
    )();
    return wire ? fromWirePool(wire) : null;
  };
}
