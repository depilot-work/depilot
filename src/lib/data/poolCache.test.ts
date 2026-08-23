import { describe, expect, it, vi } from "vitest";
import { cachedPoolLoader, fromWirePool, toWirePool, type CacheWrapper } from "@/lib/data/poolCache";
import type { PoolStats } from "@/lib/data/pools";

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
      cachedPoolLoader(cache, { keyPrefix: "pool", revalidate: 300 }, boom)(130, POOL_ID),
    ).rejects.toThrow("bad indexers");
  });
});
