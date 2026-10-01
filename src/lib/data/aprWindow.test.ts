import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolvePoolApr } from "./poolApr";
import { fetchHooklessPools } from "./pools";
import { poolIdOf } from "@/lib/planner/allocate";

// One pool, one number — across surfaces, not just across queries.
//
// task_075 added a test that both `poolDayData(first: N)` literals in pools.ts agree. That pins what
// we ASK for; it says nothing about what each surface then does with the answer, and task_083 changed
// exactly that. Three places turn daily fees into a percentage:
//
//   1. resolvePoolApr        — manager header, position cards, allocate rows, pool chips
//   2. fetchHooklessPools    — the create wizard's pool picker
//   3. the pool detail page  — computed inline, the one surface that does not call resolvePoolApr
//
// If those drift, a user comparing two screens sees two numbers for one pool. That is the confusion
// the window suffix was introduced to prevent (task_031) and the drift task_075 removed once already.

const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
const USDT = "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9";
// The real hash of the fixture key: since task_105 a subgraph row whose id does not reproduce from
// its fee/tickSpacing is recovered or dropped, so a placeholder id would never reach the assertions.
const POOL_ID = poolIdOf({
  currency0: USDC,
  currency1: USDT,
  fee: 100,
  tickSpacing: 1,
  hooks: "0x0000000000000000000000000000000000000000",
});
const UNICHAIN = 130; // has a V4 analytics subgraph configured

// Today (partial, deliberately small) first, then thirteen complete days.
const DAYS_USD = [17, 100, 90, 110, 100, 100, 95, 105, 100, 100, 100, 100, 100, 100];
const TVL = 1_000_000;

function mockSubgraph(
  dayRows: { feesUSD: string; date?: string }[] = DAYS_USD.map((feesUSD) => ({ feesUSD: String(feesUSD) })),
  indexedAt?: number,
) {
  vi.stubEnv("THEGRAPH_API_KEY", "k");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: {
          ...(indexedAt ? { _meta: { block: { number: 1, timestamp: indexedAt } } } : {}),
          pools: [
            {
              id: POOL_ID,
              feeTier: "100",
              tickSpacing: "1",
              hooks: "0x0000000000000000000000000000000000000000",
              totalValueLockedUSD: String(TVL),
              // Since task_126 the shelf values the amounts itself: $1 each, half the TVL per side.
              totalValueLockedToken0: String(TVL / 2),
              totalValueLockedToken1: String(TVL / 2),
              token0: { id: USDC, symbol: "USDC", decimals: "6" },
              token1: { id: USDT, symbol: "USDT", decimals: "6" },
              poolDayData: dayRows,
            },
          ],
        },
      }),
    })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("fee APR window, across surfaces", () => {
  it("the wizard and the position card answer the same for one pool", async () => {
    mockSubgraph();
    const [candidate] = await fetchHooklessPools(UNICHAIN, { stableOnly: true, prices: { [USDC]: 1, [USDT]: 1 } });
    const apr = await resolvePoolApr(UNICHAIN, POOL_ID, { tvlUsd: TVL, days: DAYS_USD.map((feesUsd) => ({ feesUsd })) }, async () => ({}));

    expect(candidate.aprPct).toBeCloseTo(apr!.pct, 9);
    expect(candidate.aprWindowDays).toBe(apr!.windowDays);
    expect(candidate.aprAvgPct).toBeCloseTo(apr!.avgPct!, 9);
    expect(candidate.aprAvgWindowDays).toBe(apr!.avgWindowDays);
  });

  // task_156: by calendar days on every surface. A pool quiet for a year returns its last 14 rows from
  // 2025; both the wizard and the position card must say 0 / 0 over 14 days, not that year-old mean.
  it("the wizard and the position card agree on a pool whose rows are a year old", async () => {
    const NOW = 1_790_812_683; // 2026-10-01
    const rows = DAYS_USD.map((fees, i) => ({ date: NOW - (415 + i) * 86_400, feesUsd: fees }));
    mockSubgraph(
      rows.map((r) => ({ date: String(r.date), feesUSD: String(r.feesUsd) })),
      NOW,
    );
    const [candidate] = await fetchHooklessPools(UNICHAIN, { stableOnly: true, prices: { [USDC]: 1, [USDT]: 1 } });
    const apr = await resolvePoolApr(UNICHAIN, POOL_ID, { tvlUsd: TVL, days: rows, indexedAt: NOW }, async () => ({}));

    expect([candidate.aprPct, candidate.aprAvgPct, candidate.aprAvgWindowDays]).toEqual([0, 0, 14]);
    expect([apr!.pct, apr!.avgPct, apr!.avgWindowDays]).toEqual([0, 0, 14]);
  });

  it("that number is the last complete day, not today and not the mean", async () => {
    mockSubgraph();
    const [candidate] = await fetchHooklessPools(UNICHAIN, { stableOnly: true, prices: { [USDC]: 1, [USDT]: 1 } });

    const dayOnly = (100 / TVL) * 365 * 100;
    const mean = (DAYS_USD.reduce((s, v) => s + v, 0) / DAYS_USD.length / TVL) * 365 * 100;
    expect(candidate.aprPct).toBeCloseTo(dayOnly, 9);
    expect(candidate.aprAvgPct).toBeCloseTo(mean, 9);
    // The two must be genuinely different here, or this test would pass on a fixture that cannot
    // tell the change from the thing it replaced.
    expect(Math.abs(candidate.aprPct! - candidate.aprAvgPct!)).toBeGreaterThan(0.1);
  });

  it("the pool page builds its headline with the shared helper, not its own average", async () => {
    // Source check, in the manner of the task_075 window test: this surface computes inline instead
    // of calling resolvePoolApr, so nothing else can catch it drifting back to a 14-day headline.
    const src = await readFile(resolve(process.cwd(), "src/app/pool/[chainId]/[poolId]/page.tsx"), "utf8");
    // The third argument is the index's clock (task_121); the helper and its first two inputs are the invariant.
    expect(src).toMatch(/const feeApr = feeAprLast24h\(pool\.days, pool\.tvlUsd, pool\.indexedAt\)/);
    expect(src).toMatch(/aprWindowSuffix\(1\)/);
    // And the fortnight by the same calendar helper as the shelf and resolvePoolApr (task_156).
    expect(src).toMatch(/feeAprWindowAvg\(pool\.days, pool\.tvlUsd, pool\.indexedAt\)/);
  });
});
