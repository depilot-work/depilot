import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cachedPoolLoader,
  fromWirePool,
  POOL_ERROR_TTL_MS,
  recentPoolFetchError,
  resetPoolFetchFailures,
  toWirePool,
  type CacheWrapper,
} from "@/lib/data/poolCache";
import { PoolStatsRejected, type PoolStats } from "@/lib/data/pools";

// Смысл этого файла — один тест, «значение, уходящее в кэш, переживает JSON.stringify». Остальные
// вокруг него. Дефект task_074 состоял ровно в том, что в `unstable_cache` уезжал объект с `bigint`
// внутри: ответ при этом оставался корректным, ошибка уходила в лог, а кэш просто не наполнялся —
// то есть проверять надо не то, что вернула функция, а то, что она отдала кэшу.

const POOL_ID = "0xE000CF0BB619E837A8EFCFA287BB09F71F996C75CA76C3D19307FCFC9CD0716A";

const stats = (over: Partial<PoolStats> = {}): PoolStats =>
  ({
    poolId: POOL_ID.toLowerCase(),
    currency0: "0x0000000000000000000000000000000000000001",
    currency1: "0x0000000000000000000000000000000000000002",
    symbol0: "DAI",
    symbol1: "USDC",
    decimals0: 18,
    decimals1: 6,
    fee: 100,
    tickSpacing: 1,
    hooks: "0x0000000000000000000000000000000000000000",
    liquidity: 30971347021575108n,
    tick: 0,
    token0Price: 1,
    token1Price: 1,
    tvlUsd: 1000,
    tvlToken0: 500,
    tvlToken1: 500,
    volumeUsd: 10,
    feesUsd: 1,
    txCount: 5,
    createdAt: 1_700_000_000,
    days: [{ date: 1_700_000_000, volumeUsd: 10, feesUsd: 1, tvlUsd: 1000 }],
    ...over,
  }) as PoolStats;

/** Кэш-заглушка: выполняет функцию сразу и запоминает, с чем её позвали. */
function fakeCache() {
  const calls: { keyParts: string[]; opts: { revalidate: number; tags: string[] } }[] = [];
  let cached: unknown;
  const cache: CacheWrapper = (fn, keyParts, opts) => async () => {
    calls.push({ keyParts, opts });
    const value = await fn();
    cached = value;
    return value;
  };
  return { cache, calls, cachedValue: () => cached };
}

describe("cachedPoolLoader", () => {
  it("отдаёт кэшу значение, которое переживает JSON.stringify — ради этого модуль и существует", async () => {
    const { cache, cachedValue } = fakeCache();
    await cachedPoolLoader(cache, { keyPrefix: "pool", revalidate: 300 }, async () => stats())(8453, POOL_ID);

    // Именно так `unstable_cache` и пишет запись. До task_074 эта строка бросала
    // «TypeError: Do not know how to serialize a BigInt» на каждом запросе.
    expect(() => JSON.stringify(cachedValue())).not.toThrow();
    expect((cachedValue() as { liquidity: unknown }).liquidity).toBe("30971347021575108");
  });

  it("возвращает вызывающему bigint, а не строку: тип PoolStats снаружи не меняется", async () => {
    const { cache } = fakeCache();
    const pool = await cachedPoolLoader(cache, { keyPrefix: "pool", revalidate: 300 }, async () => stats())(
      8453,
      POOL_ID,
    );

    expect(pool?.liquidity).toBe(30971347021575108n);
    expect(typeof pool?.liquidity).toBe("bigint");
  });

  it("переживает круг через настоящую сериализацию, а не только через заглушку", async () => {
    const wire = JSON.parse(JSON.stringify(toWirePool(stats())));
    expect(fromWirePool(wire).liquidity).toBe(30971347021575108n);
  });

  it("нормализует poolId в ключе и в теге: он приходит из URL как есть", async () => {
    const { cache, calls } = fakeCache();
    await cachedPoolLoader(cache, { keyPrefix: "page-pool", revalidate: 300 }, async () => stats())(8453, POOL_ID);

    expect(calls[0].keyParts).toEqual(["page-pool", "8453", POOL_ID.toLowerCase()]);
    expect(calls[0].opts).toEqual({ revalidate: 300, tags: [`pool-8453-${POOL_ID.toLowerCase()}`] });
  });

  it("null проходит насквозь и в кэш, и наружу — сеть без сабграфа не аномалия", async () => {
    const { cache, cachedValue } = fakeCache();
    const pool = await cachedPoolLoader(cache, { keyPrefix: "pool", revalidate: 300 }, async () => null)(1, POOL_ID);

    expect(pool).toBeNull();
    expect(cachedValue()).toBeNull();
    expect(() => JSON.stringify(cachedValue())).not.toThrow();
  });

  it("не глотает отказ источника: `fetchPool` бросает — бросает и загрузчик", async () => {
    const { cache } = fakeCache();
    const boom = vi.fn(async () => {
      throw new Error("bad indexers");
    });
    // `loadPoolView` рассчитывает поймать это исключение и превратить в `poolError`; проглоти мы его
    // здесь — деградация страницы молча перестала бы отличать «нет пула» от «источник упал».
    await expect(
      cachedPoolLoader(cache, { keyPrefix: "pool", revalidate: 300, log: () => {} }, boom)(130, POOL_ID),
    ).rejects.toThrow("bad indexers");
  });
});

describe("cachedPoolLoader — отрицательный кэш отказа индекса (task_116)", () => {
  beforeEach(() => resetPoolFetchFailures());

  const failing = () =>
    vi.fn(async () => {
      throw new Error("bad indexers: {0x2f09: Unavailable(no status), 0x3b9b: BadResponse(indexing_error)}");
    });

  it("после отказа минуту отвечает им сразу, не ходя наверх, и один раз пишет pool.fetch.failed", async () => {
    let t = 1_700_000_000_000;
    const now = () => t;
    const log = vi.fn();
    const { cache } = fakeCache();
    const boom = failing();
    const load = cachedPoolLoader(cache, { keyPrefix: "pool", revalidate: 300, now, log }, boom);

    await expect(load(1, POOL_ID)).rejects.toThrow("bad indexers");
    t += 5_000;
    // Другой пул той же сети — тот же отказ, без похода наверх: отказ индекса общий для сети.
    await expect(load(1, "0x" + "ab".repeat(32))).rejects.toThrow("bad indexers");
    expect(boom).toHaveBeenCalledTimes(1);
    expect(recentPoolFetchError(1, t)).toContain("bad indexers");
    expect(recentPoolFetchError(130, t)).toBeUndefined(); // соседняя сеть не задета

    // Одна строка в сток, с причиной, сетью и пулом.
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({
      evt: "pool.fetch.failed",
      chainId: 1,
      poolId: POOL_ID.toLowerCase(),
      reason: expect.stringContaining("bad indexers"),
      ms: 0,
    });

    // Через минуту — снова наверх, и снова (одна) строка.
    t += POOL_ERROR_TTL_MS;
    await expect(load(1, POOL_ID)).rejects.toThrow("bad indexers");
    expect(boom).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("не запоминает null: «пула нет» — ответ, а не отказ", async () => {
    const { cache } = fakeCache();
    const load = cachedPoolLoader(cache, { keyPrefix: "pool", revalidate: 300, log: vi.fn() }, vi.fn(async () => null));
    expect(await load(1, POOL_ID)).toBeNull();
    expect(recentPoolFetchError(1)).toBeUndefined();
  });

  it("называет TimeoutError по имени, а не текстом", async () => {
    const log = vi.fn();
    const { cache } = fakeCache();
    const load = cachedPoolLoader(
      cache,
      { keyPrefix: "pool", revalidate: 300, log },
      vi.fn(async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }),
    );
    await expect(load(1, POOL_ID)).rejects.toThrow();
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({ reason: "TimeoutError" });
  });
});

// task_125: the index is up and answered a negative balance for ONE pool. That is an answer about
// that pool, not an outage of the chain's index — the neighbours must keep their subgraph figures.
describe("cachedPoolLoader — невозможный баланс (task_125)", () => {
  beforeEach(() => resetPoolFetchFailures());

  it("бросает PoolStatsRejected, пишет pool.stats.rejected и не трогает память отказа сети", async () => {
    const log = vi.fn();
    const { cache, cachedValue } = fakeCache();
    const impl = vi.fn(async () => {
      throw new PoolStatsRejected("impossible-balance", "tvlToken0 -51535292681436.4");
    });
    const load = cachedPoolLoader(cache, { keyPrefix: "pool", revalidate: 300, now: () => 42, log }, impl);

    const err = await load(1, POOL_ID).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PoolStatsRejected);
    expect((err as PoolStatsRejected).reason).toBe("impossible-balance");
    expect(recentPoolFetchError(1)).toBeUndefined();

    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({
      evt: "pool.stats.rejected",
      t: 42,
      chainId: 1,
      poolId: POOL_ID.toLowerCase(),
      reason: "impossible-balance",
      detail: "tvlToken0 -51535292681436.4",
    });
    // An answer, so it is cached like one — and must survive the cache's serialisation.
    expect(JSON.parse(JSON.stringify(cachedValue()))).toEqual({
      rejected: "impossible-balance",
      detail: "tvlToken0 -51535292681436.4",
    });
  });

  it("соседний пул той же сети идёт наверх и получает свою запись", async () => {
    const { cache } = fakeCache();
    const other = "0x" + "ab".repeat(32);
    const impl = vi.fn(async (_c: number, id: string) => {
      if (id === POOL_ID.toLowerCase()) throw new PoolStatsRejected("impossible-balance", "tvlUsd -1");
      return stats({ poolId: id as PoolStats["poolId"] });
    });
    const load = cachedPoolLoader(cache, { keyPrefix: "pool", revalidate: 300, log: () => {} }, impl);

    await expect(load(1, POOL_ID)).rejects.toBeInstanceOf(PoolStatsRejected);
    expect((await load(1, other))?.tvlUsd).toBe(1000);
    expect(impl).toHaveBeenCalledTimes(2);
  });
});
