import { describe, expect, it, vi } from "vitest";
import { chainOnlyCopy, feeHistoryUnavailableCopy, fmtDayTvl, indexAgeNotice, loadPoolView, poolUnavailableCopy } from "@/lib/data/poolView";
import { PoolStatsRejected, type PoolCandidate, type PoolStats } from "@/lib/data/pools";
import type { GatewayPoolDetail } from "@/lib/data/exploreGateway";

// Этот файл существует ради одного класса ошибки: «источник не ответил» не должно превращаться в
// «страница сломалась». Поэтому тесты проверяют не счастливый путь, а ступени вниз — и то, что
// каждая следующая ступень отдаёт ровно столько правды, сколько есть.

const POOL_ID = "0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9";

const stats = (over: Partial<PoolStats> = {}): PoolStats =>
  ({
    poolId: POOL_ID,
    currency0: "0x0000000000000000000000000000000000000001",
    currency1: "0x0000000000000000000000000000000000000002",
    symbol0: "USDC",
    symbol1: "USDT",
    decimals0: 6,
    decimals1: 6,
    fee: 100,
    tickSpacing: 1,
    hooks: "0x0000000000000000000000000000000000000000",
    liquidity: 1n,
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

const candidate = (over: Partial<PoolCandidate> = {}): PoolCandidate => ({
  poolId: POOL_ID,
  currency0: "0x0000000000000000000000000000000000000001",
  currency1: "0x0000000000000000000000000000000000000002",
  fee: 100,
  tickSpacing: 1,
  hooks: "0x0000000000000000000000000000000000000000",
  symbol0: "USDC",
  symbol1: "USDT",
  tvlUsd: 900,
  ...over,
});

const noAprs = async () => ({});

describe("loadPoolView", () => {
  it("отдаёт запись сабграфа и не ходит в discovery, когда сабграф ответил", async () => {
    const loadCandidates = vi.fn(async () => [candidate()]);
    const view = await loadPoolView(130, POOL_ID, {
      loadPool: async () => stats(),
      loadGatewayAprs: noAprs,
      loadCandidates,
    });

    expect(view.pool?.symbol0).toBe("USDC");
    expect(view.poolError).toBeUndefined();
    expect(view.facts).toBeUndefined();
    // Запись сабграфа полнее по всем полям, так что второй источник не нужен — и не должен стоить
    // лишнего похода наверх.
    expect(loadCandidates).not.toHaveBeenCalled();
  });

  it("на отказе сабграфа сохраняет причину и подбирает кандидата — это и есть та самая деградация", async () => {
    const view = await loadPoolView(130, POOL_ID, {
      loadPool: async () => {
        throw new Error("bad indexers: {0x3b9b…: Unavailable(too far behind)}");
      },
      loadGatewayAprs: async () => ({ [POOL_ID.toLowerCase()]: { aprPct: 3.5, tvlUsd: 900 } }),
      loadCandidates: async () => [candidate()],
    });

    expect(view.pool).toBeNull();
    expect(view.poolError).toMatch(/bad indexers/);
    expect(view.facts?.symbol0).toBe("USDC");
    expect(view.apr).toMatchObject({ pct: 3.5, windowDays: 1, source: "gateway" });
  });

  // task_125: the index answered USDT/USDS with −51.5T USDT. The card takes the same step down as for
  // an outage — gateway facts and APR — but names the refusal, so the copy does not say "not answering".
  it("на невозможном балансе идёт той же дорогой, что отказ, но с причиной, и APR шлюза остаётся", async () => {
    const view = await loadPoolView(1, POOL_ID, {
      loadPool: async () => {
        throw new PoolStatsRejected("impossible-balance", "tvlUsd -51535231691181.54, tvlToken0 -51535292681436.4");
      },
      loadGatewayAprs: async () => ({ [POOL_ID.toLowerCase()]: { aprPct: 0.7086, tvlUsd: 50_200_000, symbol0: "USDT", symbol1: "USDS" } }),
    });

    expect(view.pool).toBeNull();
    expect(view.reason).toBe("impossible-balance");
    expect(view.poolError).toMatch(/^impossible-balance: /);
    expect(view.facts).toMatchObject({ symbol0: "USDT", tvlUsd: 50_200_000 });
    expect(view.apr).toMatchObject({ pct: 0.7086, source: "gateway" });
  });

  it("у обычного отказа причины нет — её отсутствие и значит «индекс не ответил»", async () => {
    const view = await loadPoolView(130, POOL_ID, {
      loadPool: async () => {
        throw new Error("bad indexers");
      },
      loadGatewayAprs: noAprs,
    });
    expect(view.reason).toBeUndefined();
  });

  it("работает на сети без сабграфа вовсе: записи нет, ошибки тоже нет", async () => {
    // Ethereum и Arbitrum: `V4_SUBGRAPH_IDS` для них пуст намеренно. До task_066 страница на этом
    // основании не показывала карточку НИКОГДА, хотя гейтвей отвечал.
    const view = await loadPoolView(42161, POOL_ID, {
      loadPool: async () => null,
      loadGatewayAprs: async () => ({ [POOL_ID.toLowerCase()]: { aprPct: 1.2 } }),
      loadCandidates: async () => [candidate({ symbol0: "WETH", symbol1: "USDC" })],
    });

    expect(view.poolError).toBeUndefined();
    expect(view.facts?.symbol0).toBe("WETH");
    expect(view.apr?.source).toBe("gateway");
  });

  it("ищет кандидата без учёта регистра — poolId приходит из URL как есть", async () => {
    const view = await loadPoolView(42161, POOL_ID.toUpperCase().replace("0X", "0x"), {
      loadPool: async () => null,
      loadGatewayAprs: noAprs,
      loadCandidates: async () => [candidate()],
    });
    expect(view.facts).toBeDefined();
  });

  it("не выдумывает пул, которого не знает ни один источник", async () => {
    const view = await loadPoolView(42161, POOL_ID, {
      loadPool: async () => null,
      loadGatewayAprs: noAprs,
      loadCandidates: async () => [candidate({ poolId: "0xdeadbeef" })],
    });
    expect(view.facts).toBeUndefined();
    expect(view.pool).toBeNull();
  });

  // Ради этого случая второй источник и появился. На Ethereum discovery отдаёт ОДИН пул — топ по
  // TVL, — а пользователь приходит сюда по ссылке со своей позиции, то есть за другим пулом. До
  // task_066 он видел «Pool not found», хотя гейтвей знал и пару, и TVL, и APR.
  it("берёт метаданные из гейтвея, когда пула нет в узком списке discovery", async () => {
    const view = await loadPoolView(1, POOL_ID, {
      loadPool: async () => null,
      loadCandidates: async () => [candidate({ poolId: "0xanother" })],
      loadGatewayAprs: async () => ({
        [POOL_ID.toLowerCase()]: {
          tvlUsd: 8_790_018,
          aprPct: 2.3,
          symbol0: "USDC",
          symbol1: "USDT",
          currency0: "0x0000000000000000000000000000000000000001",
          currency1: "0x0000000000000000000000000000000000000002",
          fee: 100,
        },
      }),
    });

    expect(view.facts).toMatchObject({ symbol0: "USDC", symbol1: "USDT", tvlUsd: 8_790_018 });
    // tickSpacing гейтвей не отдаёт, а его `fee` — эффективная комиссия, а не fee из PoolKey
    // (task_021). Ни то, ни другое не выдумывается: карточка покажет «—» и не покажет процент.
    expect(view.facts?.tickSpacing).toBeUndefined();
    expect(view.facts?.fee).toBeUndefined();
    expect(view.apr).toMatchObject({ pct: 2.3, source: "gateway" });
  });

  it("узкий список выигрывает у широкого: он несёт tickSpacing", async () => {
    const view = await loadPoolView(42161, POOL_ID, {
      loadPool: async () => null,
      loadCandidates: async () => [candidate({ tickSpacing: 60 })],
      loadGatewayAprs: async () => ({ [POOL_ID.toLowerCase()]: { symbol0: "GW", tvlUsd: 1 } }),
    });
    expect(view.facts?.tickSpacing).toBe(60);
    expect(view.facts?.symbol0).toBe("USDC");
  });

  it("падение discovery не утаскивает за собой весь запрос", async () => {
    const view = await loadPoolView(130, POOL_ID, {
      loadPool: async () => {
        throw new Error("subgraph error");
      },
      loadGatewayAprs: async () => ({ [POOL_ID.toLowerCase()]: { aprPct: 2 } }),
      loadCandidates: async () => {
        throw new Error("gateway down");
      },
    });

    // Кандидата нет, но APR и причина отказа сабграфа сохранились: вызывающему есть что показать,
    // и он покажет «Failed to load pool.» только когда не осталось вообще ничего.
    expect(view.facts).toBeUndefined();
    expect(view.apr?.pct).toBe(2);
    expect(view.poolError).toBe("subgraph error");
  });

  it("без loadCandidates ведёт себя как раньше — это путь API-роута", async () => {
    const view = await loadPoolView(130, POOL_ID, {
      loadPool: async () => {
        throw new Error("subgraph error");
      },
      loadGatewayAprs: noAprs,
    });
    expect(view).toEqual({ pool: null, poolError: "subgraph error", reserve: "failed" });
  });
});

// task_189: the gateway's per-pool record first; The Graph only when it has no answer.
describe("loadPoolView — gateway first, The Graph in reserve (task_189)", () => {
  const detail = (over: Partial<GatewayPoolDetail> = {}): GatewayPoolDetail => ({
    poolId: POOL_ID,
    currency0: "0x0000000000000000000000000000000000000001",
    currency1: "0x0000000000000000000000000000000000000002",
    symbol0: "USDC",
    symbol1: "USDT",
    feeTier: 125,
    fee: 100,
    tickSpacing: 1,
    hooks: "0x0000000000000000000000000000000000000000",
    tvlUsd: 2_000_000,
    volume24hUsd: 800_000,
    aprPct: 1.825,
    txCount: 42,
    createdAt: 1_738_000_000,
    days: [{ date: 1_792_627_200, volumeUsd: 800_000, feesUsd: 100 }],
    ...over,
  });

  it("never asks the reserve when the gateway knows the pool", async () => {
    const loadPool = vi.fn(async () => stats());
    const view = await loadPoolView(42161, POOL_ID, {
      loadPool,
      loadGatewayAprs: noAprs,
      loadGatewayPool: async () => detail(),
      reserveOn: () => true,
    });
    expect(loadPool).not.toHaveBeenCalled();
    expect(view.pool).toBeNull();
    expect(view.facts).toMatchObject({ symbol0: "USDC", fee: 100, tickSpacing: 1, txCount: 42, fees24hUsd: 100 });
    expect(view.apr).toEqual({ pct: 1.825, windowDays: 1, source: "gateway" });
    expect(view.daysSource).toBe("gateway");
    expect(view.days).toHaveLength(1);
    expect(view.reserve).toBeUndefined();
  });

  it("prefers the ExploreStats APR, the shelf's own number, over the per-pool one", async () => {
    const view = await loadPoolView(42161, POOL_ID, {
      loadPool: async () => null,
      loadGatewayAprs: async () => ({ [POOL_ID]: { aprPct: 3 } }),
      loadGatewayPool: async () => detail(),
    });
    expect(view.apr?.pct).toBe(3);
  });

  it("asks the reserve when the gateway does not list the pool, and takes its days", async () => {
    const view = await loadPoolView(130, POOL_ID, {
      loadPool: async () => stats(),
      loadGatewayAprs: noAprs,
      loadGatewayPool: async () => null,
      reserveOn: () => true,
    });
    expect(view.pool?.symbol0).toBe("USDC");
    expect(view.daysSource).toBe("subgraph");
    expect(view.apr?.source).toBe("subgraph");
  });

  it("says the reserve is off without asking it when no key is configured", async () => {
    const loadPool = vi.fn(async () => stats());
    const view = await loadPoolView(42161, POOL_ID, {
      loadPool,
      loadGatewayAprs: noAprs,
      loadGatewayPool: async () => {
        throw new Error("explore gateway 503");
      },
      reserveOn: () => false,
    });
    expect(loadPool).not.toHaveBeenCalled();
    expect(view).toMatchObject({ pool: null, gatewayError: "explore gateway 503", reserve: "off" });
    expect(view.days).toBeUndefined();
  });

  it("calls a key the Graph refuses OFF, not failed — the 2026-10-22 state", async () => {
    const view = await loadPoolView(42161, POOL_ID, {
      loadPool: async () => {
        throw new Error("auth error: payment required for subsequent requests for this API key");
      },
      loadGatewayAprs: noAprs,
      loadGatewayPool: async () => null,
      reserveOn: () => true,
    });
    expect(view.reserve).toBe("off");
    expect(view.poolError).toMatch(/payment required/);
  });
});

// task_191: price, tick and liquidity from the chain, alongside every other source.
describe("loadPoolView — the chain's state (task_191)", () => {
  const state = { sqrtPriceX96: 2n ** 96n, tick: 4, lpFee: 500, liquidity: 9n };

  it("carries the chain's state beside the gateway's facts", async () => {
    const view = await loadPoolView(42161, POOL_ID, {
      loadPool: async () => null,
      loadGatewayAprs: noAprs,
      loadGatewayPool: async () => null,
      reserveOn: () => false,
      loadPoolState: async () => state,
    });
    expect(view.state).toEqual(state);
    expect(view.stateError).toBeUndefined();
  });

  it("says the chain did not answer, and leaves state out on an uninitialised pool", async () => {
    const failed = await loadPoolView(42161, POOL_ID, {
      loadPool: async () => null,
      loadGatewayAprs: noAprs,
      loadPoolState: async () => {
        throw new Error("HTTP request failed");
      },
    });
    expect(failed.stateError).toBe("HTTP request failed");
    const none = await loadPoolView(42161, POOL_ID, { loadPool: async () => null, loadGatewayAprs: noAprs, loadPoolState: async () => null });
    expect(none).not.toHaveProperty("state");
    expect(none).not.toHaveProperty("stateError");
  });
});

describe("chainOnlyCopy (task_191)", () => {
  it("names the missing source and says the figures are the chain's", () => {
    expect(chainOnlyCopy({ gatewayServed: false, gatewayFailed: false, reserve: "off" })).toBe(
      "Uniswap's pool analytics does not cover this network, and the backup index (The Graph) is off, so its pair, TVL, APR and daily history are not known here. The figures above are read from the chain.",
    );
    expect(chainOnlyCopy({ gatewayServed: true, gatewayFailed: true })).toMatch(/^Uniswap's pool analytics did not answer, so/);
    expect(chainOnlyCopy({ gatewayServed: true, gatewayFailed: false })).toMatch(/does not list this pool, so/);
  });
});

// task_080 → task_189: the copy names Uniswap's analytics first and the backup second, and says the
// backup is OFF when it is — never "temporarily".
describe("feeHistoryUnavailableCopy", () => {
  it("forks on whether the gateway serves the chain, answered, or does not list the pool", () => {
    expect(feeHistoryUnavailableCopy({ gatewayServed: false, gatewayFailed: false })).toMatch(/does not cover it\.$/);
    expect(feeHistoryUnavailableCopy({ gatewayServed: true, gatewayFailed: true })).toMatch(/did not answer\.$/);
    expect(feeHistoryUnavailableCopy({ gatewayServed: true, gatewayFailed: false, reserve: "off" })).toBe(
      "Daily history is not available for this pool: Uniswap's pool analytics does not list it, and the backup index (The Graph) is off.",
    );
    expect(feeHistoryUnavailableCopy({ gatewayServed: true, gatewayFailed: false, reserve: "failed" })).toMatch(/backup index \(The Graph\) is not answering/);
    expect(feeHistoryUnavailableCopy({ gatewayServed: true, gatewayFailed: true, reserve: "off" })).not.toMatch(/temporarily/);
  });

  it("names an impossible balance instead of an outage (task_125)", () => {
    const copy = feeHistoryUnavailableCopy({ gatewayServed: true, gatewayFailed: false, reason: "impossible-balance" });
    expect(copy).toMatch(/impossible balance for this pool/);
    expect(copy).not.toMatch(/not answering/);
  });

  it("names an implausible valuation as a mispriced token (task_155)", () => {
    const copy = feeHistoryUnavailableCopy({ gatewayServed: true, gatewayFailed: false, reason: "implausible" });
    expect(copy).toMatch(/implausible TVL at current token prices/);
    expect(copy).not.toMatch(/not answering|negative token amount/);
  });
});

describe("fmtDayTvl (task_125)", () => {
  it("prints a dash for a negative or non-finite day, the usual figure otherwise", () => {
    expect(fmtDayTvl(-51535231691042.83)).toBe("—");
    expect(fmtDayTvl(Number.NaN)).toBe("—");
    expect(fmtDayTvl(0)).toBe("$0.00");
    expect(fmtDayTvl(50_200_000)).toBe("$50.20M");
    // Dropped by fetchPool when the index's USD disagrees with ours (task_155).
    expect(fmtDayTvl(undefined)).toBe("—");
  });
});

describe("indexAgeNotice (task_121)", () => {
  const INDEXED = 1789811383; // 2026-09-19 09:49:43Z — where the Base index stood for a day
  it("says when the data is from once the index is more than two hours behind", () => {
    expect(indexAgeNotice(INDEXED, INDEXED + 22 * 3600)).toBe("data as of Sep 19, 09:49 UTC — the index is behind");
  });
  it("says nothing on a live index, and nothing when the age is unknown", () => {
    expect(indexAgeNotice(INDEXED, INDEXED + 30)).toBeUndefined();
    expect(indexAgeNotice(INDEXED, INDEXED + 2 * 3600)).toBeUndefined();
    expect(indexAgeNotice(undefined, INDEXED)).toBeUndefined();
  });
});

describe("poolUnavailableCopy (task_116)", () => {
  it("blames the sources, not the page", () => {
    expect(poolUnavailableCopy({ gatewayServed: true, gatewayFailed: true, reserve: "off" })).toBe(
      "This pool cannot be shown right now: Uniswap's pool analytics did not answer, and the backup index (The Graph) is off.",
    );
    expect(poolUnavailableCopy({ gatewayServed: false, gatewayFailed: false })).toContain("does not cover this network");
    expect(poolUnavailableCopy({ gatewayServed: true, gatewayFailed: false })).toContain("does not list it");
    expect(poolUnavailableCopy({ gatewayServed: true, gatewayFailed: true })).not.toContain("Failed");
  });

  it("says the index answered wrong, not that it is down, on an impossible balance (task_125)", () => {
    const a = { gatewayServed: true, gatewayFailed: false };
    expect(poolUnavailableCopy({ ...a, reason: "impossible-balance" })).toContain("impossible balance");
    expect(poolUnavailableCopy({ ...a, reason: "impossible-balance" })).not.toContain("not answering");
    expect(poolUnavailableCopy({ ...a, reason: "implausible" })).toContain("implausible TVL");
  });
});
