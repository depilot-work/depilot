import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import liveShelf from "@/lib/data/__fixtures__/think-tank-shelf-live.json";
import { parseFeed, type ShelfStrategy } from "@/lib/data/thinkTank";
import { getStrategyTemplate } from "@/lib/data/thinkTankManager";
import {
  findBySlug,
  isStrategyTemplate,
  offerBlocker,
  parseManagerTemplate,
  strategySlug,
  templateCandidates,
  templateMajor,
  templateName,
  type StrategyTemplate,
} from "./strategyTemplate";

// task_225. The fixtures are the factory's real manager.json files of 2026-11-06, one per strategy of the
// live shelf fixture, named by slug — the same files the visual suite reads under NEXT_PUBLIC_E2E=1.

const DIR = join(__dirname, "data", "__fixtures__", "think-tank-managers");
const parsed = parseFeed(liveShelf);
if (!parsed.ok) throw new Error("shelf fixture does not parse");
const STRATEGIES = parsed.shelf.strategies;
const NOW = Date.parse("2026-11-06T12:00:00Z");

const template = (slug: string) => JSON.parse(readFileSync(join(DIR, `${slug}.json`), "utf8")) as Record<string, unknown>;
const strategy = (slug: string) => findBySlug(STRATEGIES, slug) as ShelfStrategy;
const okTemplate = (raw: unknown, s: ShelfStrategy): StrategyTemplate => {
  const out = parseManagerTemplate(raw, s);
  if (!out.ok) throw new Error(out.reason);
  return out.template;
};

const BTC_ETH = "btc-volatility-range-3sigma--wbtc-usdc-3000-ethereum";
const ETH_BASE = "static-range-no-recenter--eth-usdc-3000-base";

describe("strategySlug", () => {
  it("drops the factory prefix and keeps the URL-safe rest", () => {
    expect(strategySlug("think-tank/btc-volatility-range-3sigma--wbtc-usdc-3000-ethereum")).toBe(BTC_ETH);
    expect(strategySlug("other/x y")).toBe("other-x-y");
  });

  it("names every fixture, and every slug finds its strategy", () => {
    const files = readdirSync(DIR).map((f) => f.replace(/\.json$/, "")).sort();
    expect(STRATEGIES.map((s) => strategySlug(s.id)).sort()).toEqual(files);
    for (const s of STRATEGIES) expect(findBySlug(STRATEGIES, strategySlug(s.id))?.id).toBe(s.id);
    expect(findBySlug(STRATEGIES, "nope")).toBeUndefined();
  });
});

describe("templateMajor", () => {
  it("reads the major and nothing else", () => {
    expect(templateMajor("think-tank.manager-template/1")).toBe(1);
    expect(templateMajor("think-tank.manager-template/1.4")).toBe(1);
    expect(templateMajor("think-tank.shelf/1")).toBeNull();
    expect(templateMajor(1)).toBeNull();
  });
});

describe("parseManagerTemplate — the factory's real files", () => {
  it("accepts all seven, on their own networks, as Volatile with one hookless pool", () => {
    for (const s of STRATEGIES) {
      const t = okTemplate(template(strategySlug(s.id)), s);
      expect(t.chainId).toBe(s.chain_id);
      expect(t.product).toBe("volatile");
      expect(t.pools).toHaveLength(1);
      expect(t.pools[0].poolId).toBe(s.pools[0].pool_id);
      expect(t.pools[0].key.hooks).toBe("0x0000000000000000000000000000000000000000");
    }
  });

  it("carries symbols in currency order, the operator and the width hint", () => {
    const btc = okTemplate(template(BTC_ETH), strategy(BTC_ETH));
    expect(btc.pools[0]).toMatchObject({ symbol0: "WBTC", symbol1: "USDC", widthTicks: null, allocationShare: 1 });
    expect(btc.pools[0].key).toMatchObject({ fee: 3000, tickSpacing: 60 });
    expect(btc.operator).toEqual({ required: true, actions: ["recenter"] });

    const eth = okTemplate(template(ETH_BASE), strategy(ETH_BASE));
    expect(eth.pools[0].key.currency0).toBe("0x0000000000000000000000000000000000000000");
    expect(eth.pools[0]).toMatchObject({ symbol0: "ETH", symbol1: "USDC", widthTicks: 1200 });
    expect(eth.operator).toEqual({ required: false, actions: [] });
  });
});

describe("parseManagerTemplate — fails closed", () => {
  const s = strategy(BTC_ETH);
  const base = () => template(BTC_ETH);
  const pool = (raw: Record<string, unknown>) => (raw.pools as Record<string, unknown>[])[0];
  const key = (raw: Record<string, unknown>) => pool(raw).pool_key as Record<string, unknown>;
  const reason = (raw: unknown, st: ShelfStrategy = s) => {
    const out = parseManagerTemplate(raw, st);
    return out.ok ? "accepted" : out.reason;
  };

  it("an unknown schema or a non-object", () => {
    expect(reason(null)).toMatch(/not a JSON object/);
    expect(reason({ ...base(), schema: "think-tank.manager-template/2" })).toMatch(/Unknown manager template schema/);
  });

  it("another network or manager type than the shelf says", () => {
    expect(reason({ ...base(), chain_id: 8453 })).toMatch(/different network/);
    expect(reason({ ...base(), manager_type: "stable" })).toMatch(/different manager type/);
  });

  it("an oracle type that is not the manager type's", () => {
    expect(reason({ ...base(), oracle_type: 3000 })).toMatch(/not one unisafe can create/);
    expect(reason({ ...base(), oracle_type: 3002 })).toMatch(/not one unisafe can create/);
  });

  it("a network unisafe is not deployed on", () => {
    expect(reason({ ...base(), chain_id: 10 }, { ...s, chain_id: 10 })).toMatch(/cannot create this kind of manager/);
  });

  it("a pool id that is not its key's, or a pool the shelf does not list", () => {
    const wrongId = base();
    pool(wrongId).pool_id = `0x${"ab".repeat(32)}`;
    expect(reason(wrongId)).toMatch(/does not match its pool key/);

    // A real, self-consistent pool — just not this strategy's.
    const swapped = base();
    swapped.pools = template(ETH_BASE).pools;
    expect(reason(swapped)).toMatch(/pools differ from the strategy's/);

    const twice = base();
    twice.pools = [pool(twice), pool(twice)];
    expect(reason(twice)).toMatch(/lists a pool twice/);
  });

  it("a hook, a bad address, an unsorted key, a bad fee", () => {
    const hooked = base();
    key(hooked).hooks = "0x0000000000000000000000000000000000000040";
    expect(reason(hooked)).toMatch(/has a hook/);

    const bad = base();
    key(bad).currency0 = "0x123";
    expect(reason(bad)).toMatch(/invalid address/);

    const unsorted = base();
    [key(unsorted).currency0, key(unsorted).currency1] = [key(unsorted).currency1, key(unsorted).currency0];
    expect(reason(unsorted)).toMatch(/not in currency order/);

    const fee = base();
    key(fee).fee = 3000.5;
    expect(reason(fee)).toMatch(/invalid fee or tick spacing/);

    const empty = base();
    empty.pools = [];
    expect(reason(empty)).toMatch(/lists no pools/);
  });
});

describe("offerBlocker", () => {
  const s = strategy(BTC_ETH);
  it("lets a running, unexpired release with a template through", () => {
    expect(offerBlocker(s, NOW)).toBeNull();
  });
  it("blocks a stopped run, an expired release and a missing template", () => {
    expect(offerBlocker({ ...s, paper: s.paper && { ...s.paper, verdict: "stop" } }, NOW)).toMatch(/stopped/);
    expect(offerBlocker({ ...s, expires_at: "2026-11-01T00:00:00Z" }, NOW)).toMatch(/expired/);
    expect(offerBlocker({ ...s, links: { ...s.links, manager_template: null } }, NOW)).toMatch(/not published a manager template/);
  });
});

describe("the wizard's side", () => {
  const t = okTemplate(template(BTC_ETH), strategy(BTC_ETH));

  it("templateCandidates gives discovery-shaped pools", () => {
    expect(templateCandidates(t)).toEqual([
      { poolId: t.pools[0].poolId, ...t.pools[0].key, symbol0: "WBTC", symbol1: "USDC" },
    ]);
  });

  it("templateName fits bytes32, or falls back to the pair, or blank", () => {
    expect(templateName(t)).toBe("WBTC/USDC Think Tank");
    expect(templateName({ ...t, pair: "LONGTOKENAAA/LONGTOKENBB" })).toBe("LONGTOKENAAA/LONGTOKENBB");
    expect(templateName({ ...t, pair: "X".repeat(40) })).toBe("");
  });

  it("isStrategyTemplate round-trips JSON and rejects a stub", () => {
    expect(isStrategyTemplate(JSON.parse(JSON.stringify(t)))).toBe(true);
    expect(isStrategyTemplate({ ...t, pools: [] })).toBe(false);
    expect(isStrategyTemplate({ slug: "x" })).toBe(false);
  });
});

describe("getStrategyTemplate", () => {
  const s = strategy(BTC_ETH);
  const json = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

  it("reads manager_template and checks it", async () => {
    const fetchImpl = json(template(BTC_ETH));
    const out = await getStrategyTemplate(s, { fetchImpl, now: NOW });
    expect(out.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(s.links.manager_template, expect.anything());
  });

  it("an HTTP error or a throw is a reason, not an exception", async () => {
    expect(await getStrategyTemplate(s, { fetchImpl: json({}, 404), now: NOW })).toEqual({
      ok: false,
      reason: "The factory's manager template did not load (HTTP 404).",
    });
    const boom = vi.fn(async () => {
      throw new Error("down");
    });
    expect((await getStrategyTemplate(s, { fetchImpl: boom, now: NOW })).ok).toBe(false);
  });

  it("does not fetch a stopped strategy's template", async () => {
    const fetchImpl = json(template(BTC_ETH));
    const out = await getStrategyTemplate({ ...s, paper: s.paper && { ...s.paper, verdict: "stop" } }, { fetchImpl, now: NOW });
    expect(out.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
