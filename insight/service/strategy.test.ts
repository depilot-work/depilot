import { describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import type { PoolStats } from "@/lib/data/pools";
import type { ManagerConfig, PositionView } from "@/lib/types";
import { poolIdOf } from "@/lib/planner/allocate";
import { getSqrtRatioAtTick } from "@/lib/planner/allocate";
import type { GatewayPoolFacts } from "@/lib/data/exploreGateway";
import { rankPools, rankingGatewayStats, rankingPrices, suggestMove, type LensReader } from "./strategy.js";

// The tests below that inject only `stats` exercise the subgraph reserve: the real gateway is replaced
// by one that lists nothing, so no test reaches the network. Gateway behaviour is injected explicitly.
vi.mock("@/lib/data/exploreGateway", async (orig) => ({
  ...(await orig<typeof import("@/lib/data/exploreGateway")>()),
  fetchGatewayPoolAprs: async () => ({}),
}));

const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as Address;
const SALT = "0x8cd1b9d44aab4ea964a3b0510b67bbdb61db84c3e733feb8ff6b7275c0a1559f" as Hex;
const C0 = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address; // USDC
const C1 = "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9" as Address; // USDT

const key = (fee: number) => ({
  currency0: C0,
  currency1: C1,
  fee,
  tickSpacing: 60,
  hooks: "0x0000000000000000000000000000000000000000" as Address,
});

const POOL_LOW = poolIdOf(key(500));
const POOL_HIGH = poolIdOf(key(3000));

// `Omit` before `Partial`: intersecting `Partial<PoolStats>` with a narrower `days` element type gives
// every fixture day the full `PoolDay` shape, and the file stops typechecking.
function stats(over: Omit<Partial<PoolStats>, "days"> & { fee: number; tvlUsd: number | undefined; days: { feesUsd: number }[] }): PoolStats {
  return {
    poolId: "0x" as Hex,
    currency0: C0,
    currency1: C1,
    symbol0: "USDC",
    symbol1: "USDT",
    decimals0: 6,
    decimals1: 6,
    tickSpacing: 60,
    hooks: "0x0000000000000000000000000000000000000000" as Address,
    liquidity: 0n,
    tick: 120,
    token0Price: 1,
    token1Price: 1,
    tvlToken0: 0,
    tvlToken1: 0,
    volumeUsd: 0,
    feesUsd: 0,
    txCount: 0,
    createdAt: 0,
    ...over,
  } as PoolStats;
}

function lensWith(pools: number[], positionFee = 500): LensReader {
  return {
    async managerConfig() {
      return {
        pools: pools.map((fee) => ({ key: key(fee), sqrtPriceX96: 0n, liquidity: 0n })),
      } as unknown as ManagerConfig;
    },
    async positions() {
      return [
        { salt: SALT, key: key(positionFee), tickLower: -60, tickUpper: 60, liquidity: 717932n },
      ] as unknown as readonly PositionView[];
    },
  };
}

describe("rankPools", () => {
  it("ranks by fee APR over the last complete day, best first", async () => {
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500, 3000]),
      // days[0] is today and still filling; days[1] is the complete one the product headlines. The
      // 500-fee pool looks better on the partial day and worse on the complete one — if the ranking
      // used days[0] this test would invert.
      async stats(_chainId, poolId) {
        if (poolId === POOL_LOW) return stats({ fee: 500, tvlUsd: 1_000_000, days: [{ feesUsd: 900 }, { feesUsd: 100 }] });
        return stats({ fee: 3000, tvlUsd: 1_000_000, days: [{ feesUsd: 10 }, { feesUsd: 500 }] });
      },
    });
    expect(r.ranked.map((p) => p.fee)).toEqual([3000, 500]);
    expect(r.ranked[0].feeAprPct).toBeCloseTo((500 / 1_000_000) * 365 * 100);
    expect(r.unranked).toEqual([]);
  });

  it("separates pools it could not score, with a reason, instead of dropping or zeroing them", async () => {
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500, 3000]),
      async stats(_chainId, poolId) {
        if (poolId === POOL_LOW) return stats({ fee: 500, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 100 }] });
        return null; // no analytics source for this chain
      },
    });
    expect(r.ranked).toHaveLength(1);
    expect(r.unranked).toEqual([
      { poolId: POOL_HIGH, reason: "stats lookup failed: not listed by the Uniswap gateway; subgraph: not configured" },
    ]);
  });

  // task_155: the index's own USD TVL is no longer taken; a pool our prices cannot value is not ranked.
  it("does not rank a pool whose TVL could not be valued, and says which token had no price", async () => {
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500, 3000]),
      async stats(_chainId, poolId) {
        if (poolId === POOL_LOW) return stats({ fee: 500, tvlUsd: undefined, unpriced: ["RYY"], days: [{ feesUsd: 0 }, { feesUsd: 100 }] });
        return stats({ fee: 3000, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 500 }] });
      },
    });
    expect(r.ranked.map((p) => p.fee)).toEqual([3000]);
    expect(r.unranked).toEqual([
      { poolId: POOL_LOW, reason: "not listed by the Uniswap gateway; subgraph: TVL not valued: no USD price for RYY" },
    ]);
  });

  it("does not let one pool's failure lose the rest of the ranking", async () => {
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500, 3000]),
      async stats(_chainId, poolId) {
        if (poolId === POOL_LOW) throw new Error("subgraph 502");
        return stats({ fee: 3000, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 500 }] });
      },
    });
    expect(r.ranked.map((p) => p.fee)).toEqual([3000]);
    expect(r.unranked[0].reason).toMatch(/subgraph 502/);
  });
});

// task_190: the gateway is the primary source, the subgraph only a reserve for pools it does not list.
describe("rankPools: gateway first, subgraph as reserve", () => {
  const row = (tvlUsd: number | undefined, aprPct: number | undefined): GatewayPoolFacts => ({
    tvlUsd,
    aprPct,
    symbol0: "USDC",
    symbol1: "USDT",
  });
  const neverStats = vi.fn(async () => {
    throw new Error("subgraph must not be asked");
  });

  it("ranks on the gateway's 24h APR and TVL without a single subgraph call", async () => {
    neverStats.mockClear();
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500, 3000]),
      gateway: async () => ({ [POOL_LOW.toLowerCase()]: row(2_000_000, 4.2), [POOL_HIGH.toLowerCase()]: row(500_000, 12.5) }),
      stats: neverStats,
    });
    expect(neverStats).not.toHaveBeenCalled();
    expect(r.unranked).toEqual([]);
    expect(r.ranked.map((p) => [p.fee, p.feeAprPct, p.tvlUsd, p.aprSource])).toEqual([
      [3000, 12.5, 500_000, "gateway"],
      [500, 4.2, 2_000_000, "gateway"],
    ]);
    // No multi-day figure travels with the ranking.
    expect(Object.keys(r.ranked[0])).not.toContain("avgPct");
  });

  it("takes the tick from the lens's live price, not from any source", async () => {
    const lens = lensWith([3000]);
    const cfg = await lens.managerConfig(42161, MANAGER);
    const sqrt = getSqrtRatioAtTick(-201_234);
    const r = await rankPools(42161, MANAGER, {
      lens: { ...lens, managerConfig: async () => ({ ...cfg, pools: cfg.pools.map((p) => ({ ...p, sqrtPriceX96: sqrt })) }) },
      gateway: async () => ({ [POOL_HIGH.toLowerCase()]: row(1_000_000, 10) }),
    });
    expect(r.ranked[0].tick).toBe(-201_234);
  });

  it("asks the subgraph only for the pool the gateway does not list", async () => {
    const asked: string[] = [];
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500, 3000]),
      gateway: async () => ({ [POOL_HIGH.toLowerCase()]: row(1_000_000, 9) }),
      async stats(_c, poolId) {
        asked.push(poolId);
        return stats({ fee: 500, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 100 }] });
      },
    });
    expect(asked).toEqual([POOL_LOW]);
    expect(r.ranked.map((p) => [p.fee, p.aprSource])).toEqual([
      [3000, "gateway"],
      [500, "subgraph"],
    ]);
    expect(r.ranked[1].feeAprPct).toBeCloseTo((100 / 1_000_000) * 365 * 100);
  });

  it("falls back to the subgraph for a gateway row with no TVL", async () => {
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500]),
      gateway: async () => ({ [POOL_LOW.toLowerCase()]: row(0, undefined) }),
      stats: async () => null,
    });
    expect(r.unranked).toEqual([
      { poolId: POOL_LOW, reason: "stats lookup failed: gateway lists it with no TVL; subgraph: not configured" },
    ]);
  });

  it("falls back to the subgraph for every pool when the gateway fails", async () => {
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500, 3000]),
      gateway: async () => {
        throw new Error("explore gateway 503");
      },
      stats: async () => stats({ fee: 500, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 100 }] }),
    });
    expect(r.ranked.map((p) => p.aprSource)).toEqual(["subgraph", "subgraph"]);
  });

  it("leaves pools unranked with both reasons when the gateway and the subgraph both fail", async () => {
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500, 3000]),
      gateway: async () => {
        throw new Error("explore gateway 503");
      },
      stats: async () => {
        throw new Error("auth error: payment required for subsequent requests for this API key");
      },
    });
    expect(r.ranked).toEqual([]);
    expect(r.unranked.map((u) => u.reason)).toEqual([
      "stats lookup failed: gateway: explore gateway 503; subgraph: auth error: payment required for subsequent requests for this API key",
      "stats lookup failed: gateway: explore gateway 503; subgraph: auth error: payment required for subsequent requests for this API key",
    ]);
  });

  it("names a pool the gateway did not list when the subgraph fails too", async () => {
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500]),
      gateway: async () => ({}),
      stats: async () => {
        throw new Error("payment required");
      },
    });
    expect(r.unranked[0].reason).toBe("stats lookup failed: not listed by the Uniswap gateway; subgraph: payment required");
  });

  it("keeps the old reason on a chain the gateway does not serve", async () => {
    const r = await rankPools(1301, MANAGER, { lens: lensWith([500]), stats: async () => null });
    expect(r.unranked).toEqual([{ poolId: POOL_LOW, reason: "no pool statistics source for this chain" }]);
  });

  it("suggests a move on gateway numbers alone, centred on the destination's live tick", async () => {
    const lens = lensWith([500, 3000], 500);
    const cfg = await lens.managerConfig(42161, MANAGER);
    const sqrt = getSqrtRatioAtTick(600);
    const s = await suggestMove(42161, MANAGER, SALT, {
      lens: { ...lens, managerConfig: async () => ({ ...cfg, pools: cfg.pools.map((p) => ({ ...p, sqrtPriceX96: sqrt })) }) },
      gateway: async () => ({ [POOL_LOW.toLowerCase()]: row(1_000_000, 2), [POOL_HIGH.toLowerCase()]: row(1_000_000, 8) }),
      stats: neverStats,
    });
    expect(s.move).toMatchObject({ toPoolId: POOL_HIGH, feeAprPct: 8, gainPct: 6, tickLower: 600 - 6000, tickUpper: 600 + 6000 });
  });

  it("holds rather than centre a range on tick 0 when the destination's price is unknown", async () => {
    const s = await suggestMove(42161, MANAGER, SALT, {
      lens: lensWith([500, 3000], 500),
      gateway: async () => ({ [POOL_LOW.toLowerCase()]: row(1_000_000, 2), [POOL_HIGH.toLowerCase()]: row(1_000_000, 8) }),
    });
    expect(s.move).toBeUndefined();
    expect(s.holdReason).toMatch(/live price could not be read/);
  });
});

describe("rankingGatewayStats", () => {
  it("rejects with a timeout when the gateway hangs past the budget", async () => {
    await expect(rankingGatewayStats(130, () => new Promise(() => {}), 10)).rejects.toThrow(/timed out/);
  });
});

describe("suggestMove", () => {
  const goodAndBad = async (_chainId: number, poolId: string) =>
    poolId === POOL_LOW
      ? stats({ fee: 500, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 10 }] }) // ~0.365%
      : stats({ fee: 3000, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 500 }] }); // ~18.25%

  it("suggests the better pool, in numbers, with the whole position", async () => {
    const s = await suggestMove(42161, MANAGER, SALT, { lens: lensWith([500, 3000], 500), stats: goodAndBad });
    expect(s.move?.toPoolId).toBe(POOL_HIGH);
    expect(s.move?.liquidityToPull).toBe("717932");
    expect(s.move?.gainPct).toBeGreaterThan(17);
    // Aligned to the destination's spacing and centred on its live tick — the same helper the UI uses,
    // so a suggestion and a hand-picked default cannot disagree about what "default" means.
    // Math.abs because a negative multiple of the spacing gives -0, which Object.is separates from 0.
    expect(Math.abs(s.move!.tickLower % 60)).toBe(0);
    expect(Math.abs(s.move!.tickUpper % 60)).toBe(0);
    expect(s.move!.tickLower).toBeLessThan(120);
    expect(s.move!.tickUpper).toBeGreaterThan(120);
  });

  // The output is advice, not a transaction. Nothing in it may be directly signable.
  it("never returns anything that resembles calldata", async () => {
    const s = await suggestMove(42161, MANAGER, SALT, { lens: lensWith([500, 3000], 500), stats: goodAndBad });
    const text = JSON.stringify(s);
    expect(text).not.toMatch(/"(data|calldata|to|value|abi|functionName)"\s*:/);
    expect(s.caveats.length).toBeGreaterThan(0);
  });

  it("holds when the position is already in the best pool", async () => {
    const s = await suggestMove(42161, MANAGER, SALT, { lens: lensWith([500, 3000], 3000), stats: goodAndBad });
    expect(s.move).toBeUndefined();
    expect(s.holdReason).toMatch(/already in the best/);
  });

  it("holds when the advantage is under the threshold", async () => {
    const s = await suggestMove(42161, MANAGER, SALT, {
      lens: lensWith([500, 3000], 500),
      async stats(_c, poolId) {
        return poolId === POOL_LOW
          ? stats({ fee: 500, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 100 }] })
          : stats({ fee: 3000, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 101 }] });
      },
    });
    expect(s.move).toBeUndefined();
    expect(s.holdReason).toMatch(/threshold/);
  });

  // Comparing against an assumed zero would make every unmeasurable pool look worth leaving — which is
  // exactly backwards, since not knowing what you have is a reason to stay put.
  it("holds when the current pool cannot be scored, rather than assuming it earns nothing", async () => {
    const s = await suggestMove(42161, MANAGER, SALT, {
      lens: lensWith([500, 3000], 500),
      async stats(_c, poolId) {
        return poolId === POOL_LOW ? null : stats({ fee: 3000, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 500 }] });
      },
    });
    expect(s.move).toBeUndefined();
    expect(s.holdReason).toMatch(/could not be scored/);
  });

  it("refuses a salt the manager does not have open", async () => {
    await expect(
      suggestMove(42161, MANAGER, "0x" + "11".repeat(32) as Hex, { lens: lensWith([500, 3000]), stats: goodAndBad }),
    ).rejects.toThrow(/No open position/);
  });

  // The pool paying best is not necessarily one this position can reach. A move re-deploys what the
  // position frees, so a destination sharing no currency with it can only ever owe a token the manager
  // does not hold — and suggesting it is how a proposal that cannot be executed gets built.
  describe("only pools this position can be moved into", () => {
    const F0 = "0x1111111111111111111111111111111111111111" as Address;
    const F1 = "0x2222222222222222222222222222222222222222" as Address;
    const HOOKS = "0x0000000000000000000000000000000000000000" as Address;
    const foreign = { currency0: F0, currency1: F1, fee: 3000, tickSpacing: 60, hooks: HOOKS };
    // Shares USDT with the position's pool, in the other slot.
    const shared = { currency0: F1, currency1: C1, fee: 3000, tickSpacing: 60, hooks: HOOKS };

    const lensWithOther = (other: typeof foreign): LensReader => ({
      async managerConfig() {
        return {
          pools: [key(500), other].map((k) => ({ key: k, sqrtPriceX96: 0n, liquidity: 0n })),
        } as unknown as ManagerConfig;
      },
      async positions() {
        return [
          { salt: SALT, key: key(500), tickLower: -60, tickUpper: 60, liquidity: 717932n },
        ] as unknown as readonly PositionView[];
      },
    });

    const poorHereRichThere = async (_c: number, poolId: string) =>
      poolId === POOL_LOW
        ? stats({ fee: 500, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 10 }] })
        : stats({ fee: 3000, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 500 }] });

    it("holds when the best-paying pool trades neither of the position's currencies", async () => {
      const s = await suggestMove(42161, MANAGER, SALT, { lens: lensWithOther(foreign), stats: poorHereRichThere });
      expect(s.move).toBeUndefined();
      expect(s.holdReason).toMatch(/shares no currency/);
      // The ranking still shows it. The number is real; it is the move that is impossible.
      expect(s.ranking.ranked[0].poolId).toBe(poolIdOf(foreign));
    });

    it("suggests a better pool that shares one currency, whichever slot it sits in", async () => {
      const s = await suggestMove(42161, MANAGER, SALT, { lens: lensWithOther(shared), stats: poorHereRichThere });
      expect(s.move?.toPoolId).toBe(poolIdOf(shared));
    });

    // task_058: a v2.2 manager can bridge through another of its own pools. USDC/F0 connects the
    // position's USDC to the foreign pool's F0.
    describe("on a manager that can bridge (v2.2)", () => {
      const connector = { currency0: F0, currency1: C0, fee: 500, tickSpacing: 60, hooks: HOOKS };
      const Q96 = 1n << 96n;
      const lensBridging = (pools: (typeof foreign)[], bridge: boolean): LensReader => ({
        async managerConfig() {
          return { pools: pools.map((k) => ({ key: k, sqrtPriceX96: Q96, liquidity: 10n ** 18n })) } as unknown as ManagerConfig;
        },
        async positions() {
          return [
            { salt: SALT, key: key(500), tickLower: -60, tickUpper: 60, liquidity: 717932n, amount0: 10n, amount1: 10n, sqrtPriceX96: Q96 },
          ] as unknown as readonly PositionView[];
        },
        async moveSupport() {
          return { move: true, bridge };
        },
      });
      const stats3 = async (_c: number, poolId: string) =>
        poolId === poolIdOf(foreign)
          ? stats({ fee: 3000, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 500 }] })
          : stats({ fee: 500, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 10 }] });

      it("suggests a pool with no shared currency and names the bridge", async () => {
        const s = await suggestMove(42161, MANAGER, SALT, { lens: lensBridging([key(500), foreign, connector], true), stats: stats3 });
        expect(s.move?.toPoolId).toBe(poolIdOf(foreign));
        expect(s.move?.bridge).toEqual({ poolId: poolIdOf(connector), sell: C0, buy: F0 });
        expect(s.caveats.some((c) => /bridges/.test(c))).toBe(true);
      });

      it("holds when no pool connects the two, and says so", async () => {
        const s = await suggestMove(42161, MANAGER, SALT, { lens: lensBridging([key(500), foreign], true), stats: stats3 });
        expect(s.move).toBeUndefined();
        expect(s.holdReason).toMatch(/connects the two/);
      });

      it("names the bridge for the side a sharing pool does not trade (task_336)", async () => {
        // Position C0/C1 → F0/C0, which shares C0 and pays best. C1 is not traded there; the source
        // pool itself sells it for C0 after the pull — the WETH/USDC → ETH/USDC case.
        const shared = { currency0: F0, currency1: C0, fee: 3000, tickSpacing: 60, hooks: HOOKS };
        const statsShared = async (_c: number, poolId: string) =>
          poolId === poolIdOf(shared)
            ? stats({ fee: 3000, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 500 }] })
            : stats({ fee: 500, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 10 }] });
        const s = await suggestMove(42161, MANAGER, SALT, { lens: lensBridging([key(500), shared], true), stats: statsShared });
        expect(s.move?.toPoolId).toBe(poolIdOf(shared));
        expect(s.move?.bridge).toEqual({ poolId: poolIdOf(key(500)), sell: C1, buy: C0 });
      });

      it("holds on an older manager even with a connecting pool", async () => {
        const s = await suggestMove(42161, MANAGER, SALT, { lens: lensBridging([key(500), foreign, connector], false), stats: stats3 });
        expect(s.move?.toPoolId).not.toBe(poolIdOf(foreign));
        expect(s.move?.bridge).toBeUndefined();
      });
    });
  });
});

// hygiene 35.1: a refused or hung gateway price map must not take the whole ranking with it.
describe("rankingPrices", () => {
  it("passes the gateway's map through", async () => {
    await expect(rankingPrices(42161, async () => ({ "0xa": 1 }))).resolves.toEqual({ "0xa": 1 });
  });
  it("answers an empty map when the gateway refuses", async () => {
    await expect(rankingPrices(42161, async () => Promise.reject(new Error("explore gateway 502")))).resolves.toEqual({});
  });
  it("answers an empty map when the gateway hangs past the budget", async () => {
    await expect(rankingPrices(42161, () => new Promise(() => {}), 20)).resolves.toEqual({});
  });
});

// task_219: a frozen gateway (ExploreStats on Arbitrum since 2026-10-20 09:11:37Z) is named as such.
describe("rankPools / suggestMove on a frozen gateway", () => {
  const FROZEN_AT = Date.parse("2026-10-20T09:11:37Z");
  const FRESH_AT = Date.now() - 10 * 60_000;
  // What fetchGatewayPoolAprs returns for a frozen snapshot: TVL kept, APR withheld.
  const frozenRow = (tvlUsd: number): GatewayPoolFacts => ({ tvlUsd, aprPct: undefined, aprStale: true, dataAt: FROZEN_AT, symbol0: "USDC", symbol1: "USDT" });
  const freshRow = (tvlUsd: number, aprPct: number): GatewayPoolFacts => ({ tvlUsd, aprPct, dataAt: FRESH_AT, symbol0: "USDC", symbol1: "USDT" });
  const frozen = async () => ({ [POOL_LOW.toLowerCase()]: frozenRow(2_000_000), [POOL_HIGH.toLowerCase()]: frozenRow(500_000) });
  const reserve = async (_c: number, poolId: string) =>
    poolId === POOL_LOW
      ? stats({ fee: 500, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 10 }] })
      : stats({ fee: 3000, tvlUsd: 1_000_000, days: [{ feesUsd: 0 }, { feesUsd: 500 }] });
  const lensLive = (positionFee = 500): LensReader => {
    const lens = lensWith([500, 3000], positionFee);
    return {
      ...lens,
      managerConfig: async (c, m) => {
        const cfg = await lens.managerConfig(c, m);
        return { ...cfg, pools: cfg.pools.map((p) => ({ ...p, sqrtPriceX96: getSqrtRatioAtTick(600) })) };
      },
    };
  };

  it("names a frozen snapshot as the reason, not 'no TVL'", async () => {
    const r = await rankPools(42161, MANAGER, { lens: lensWith([500, 3000]), gateway: frozen, stats: async () => null });
    expect(r.ranked).toEqual([]);
    for (const u of r.unranked) {
      expect(u.reason).toBe("stats lookup failed: gateway data frozen since 2026-10-20T09:11:37.000Z; subgraph: not configured");
      expect(u.reason).not.toMatch(/no TVL/);
    }
    expect(r.gatewayStale).toBe(true);
    expect(r.gatewayDataAt).toBe("2026-10-20T09:11:37.000Z");
    expect(r.caveats?.[0]).toMatch(/stale.*frozen since 2026-10-20T09:11:37/);
  });

  it("ranks on the reserve and marks its TVL as valued from the frozen snapshot", async () => {
    const r = await rankPools(42161, MANAGER, { lens: lensWith([500, 3000]), gateway: frozen, stats: reserve });
    expect(r.ranked.map((p) => [p.fee, p.aprSource, p.tvlStale])).toEqual([
      [3000, "subgraph", true],
      [500, "subgraph", true],
    ]);
    expect(r.gatewayStale).toBe(true);
    expect(r.caveats).toHaveLength(1);
  });

  it("holds instead of suggesting a move, and says the gateway is frozen", async () => {
    const s = await suggestMove(42161, MANAGER, SALT, { lens: lensLive(500), gateway: frozen, stats: reserve });
    expect(s.move).toBeUndefined();
    expect(s.holdReason).toMatch(/^gateway data frozen since 2026-10-20T09:11:37\.000Z/);
    expect(s.caveats.some((c) => /frozen since/.test(c))).toBe(true);
  });

  it("holds with the frozen reason when nothing could be scored besides", async () => {
    const s = await suggestMove(42161, MANAGER, SALT, { lens: lensLive(500), gateway: frozen, stats: async () => null });
    expect(s.move).toBeUndefined();
    expect(s.ranking.unranked.map((u) => u.reason)).not.toContain(expect.stringMatching(/no TVL/));
  });

  it("keeps the fresh behaviour: no stale flag, no extra caveat, a move suggested", async () => {
    const r = await rankPools(42161, MANAGER, {
      lens: lensWith([500, 3000]),
      gateway: async () => ({ [POOL_LOW.toLowerCase()]: freshRow(1_000_000, 2), [POOL_HIGH.toLowerCase()]: freshRow(1_000_000, 8) }),
    });
    expect(r.gatewayStale).toBe(false);
    expect(r.gatewayDataAt).toBe(new Date(FRESH_AT).toISOString());
    expect(r.caveats).toBeUndefined();
    expect(r.ranked.every((p) => p.tvlStale === undefined)).toBe(true);

    const s = await suggestMove(42161, MANAGER, SALT, {
      lens: lensLive(500),
      gateway: async () => ({ [POOL_LOW.toLowerCase()]: freshRow(1_000_000, 2), [POOL_HIGH.toLowerCase()]: freshRow(1_000_000, 8) }),
    });
    expect(s.move).toMatchObject({ toPoolId: POOL_HIGH, gainPct: 6 });
    expect(s.caveats.some((c) => /frozen/.test(c))).toBe(false);
  });

  it("still suggests a move ranked wholly on the subgraph when the gateway is not stale", async () => {
    const s = await suggestMove(42161, MANAGER, SALT, { lens: lensLive(500), gateway: async () => ({}), stats: reserve });
    expect(s.ranking.gatewayStale).toBeUndefined();
    expect(s.move?.toPoolId).toBe(POOL_HIGH);
  });
});

