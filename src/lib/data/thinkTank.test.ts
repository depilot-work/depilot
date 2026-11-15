import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./__fixtures__/think-tank-shelf.json";
import catalog from "./__fixtures__/think-tank-catalog.json";
import liveShelf from "./__fixtures__/think-tank-shelf-live.json";
import {
  compareStrategies,
  getShelf,
  isEarly,
  isFeaturable,
  paperFeeApr,
  parseArchived,
  parseCatalog,
  parseFeed,
  parseShelf,
  releaseMajor,
  pickFeatured,
  resetShelfCache,
  schemaMajor,
  shelfAgeHours,
  shelfFreshness,
  type ShelfStrategy,
} from "./thinkTank";
import { THINK_TANK_SHELF_URL_DEFAULT, thinkTankShelfUrl } from "@config/thinkTank";

// Two fixtures. think-tank-catalog.json is the factory's real catalog.json of 2026-11-04 11:53Z — what
// production reads. think-tank-shelf.json is the `think-tank.shelf/1` contract task_223 first specified
// (never published; still accepted) and drives the selection and freshness cases below.
// The shelf fixture is the factory's seven paper strategies of 2026-11-04 (titles, playbooks, backtests from
// the catalogue's snapshot.json). snapshot.json carries no paper results, so the `paper` blocks are
// illustrative — shaped to cover a `stop` verdict, early (< 7 d) Fee APR and a price out of range.

const GEN = Date.parse(fixture.generated_at);
const H = 3_600_000;

const parsed = () => {
  const r = parseShelf(fixture);
  if (!r.ok) throw new Error(r.error);
  return r.shelf;
};

/** The same strategies a week further into paper: none of them early any more. */
const aged = (xs: ShelfStrategy[], days = 7) => xs.map((s) => ({ ...s, stage: { ...s.stage, days: s.stage.days + days } }));

function strategy(over: Partial<ShelfStrategy> & { id: string }): ShelfStrategy {
  const base = parsed().strategies[0];
  return { ...base, ...over, stage: { ...base.stage, ...over.stage }, paper: over.paper === undefined ? base.paper : over.paper };
}

const respond = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));

afterEach(() => {
  resetShelfCache();
  vi.restoreAllMocks();
});

describe("parseShelf", () => {
  it("reads the fixture whole, with the fields later stages need", () => {
    const shelf = parsed();
    expect(shelf.strategies).toHaveLength(7);
    expect(shelf.generatedAt).toBe(GEN);
    expect(shelf.catalogUrl).toBe("https://uniswapv4-lp-strategies-bff4ee.gitlab.io/");
    const arb = shelf.strategies.find((s) => s.chain_id === 42161)!;
    expect(arb.id).toBe("think-tank/eth-usdc-fee500-wide-recenter--eth-usdc-fee-500-ts-10");
    expect(arb.manager_type).toBe("volatile");
    expect(arb.stage).toMatchObject({ name: "paper", days: 7.1, horizon_days: 30 });
    expect(arb.paper).toMatchObject({ fee_apr_pct: 29.2, in_range: true, verdict: "hold" });
    expect(arb.backtest?.holdout_days).toBe(45);
    expect(arb.playbook[0].when).toBe("At start");
    expect(arb.links.manager_template).toMatch(/manager\.json/);
    expect(arb.links.agent_strategy_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses an unknown major schema instead of guessing", () => {
    expect(parseShelf({ ...fixture, schema: "think-tank.shelf/2" })).toEqual({ ok: false, error: "unsupported schema think-tank.shelf/2" });
    expect(parseShelf({ ...fixture, schema: "something-else/1" }).ok).toBe(false);
    expect(parseShelf({ ...fixture, schema: undefined }).ok).toBe(false);
  });

  it("accepts a minor version of the same major", () => {
    expect(schemaMajor("think-tank.shelf/1.3")).toBe(1);
    expect(parseShelf({ ...fixture, schema: "think-tank.shelf/1.3" }).ok).toBe(true);
  });

  it("rejects a feed without a clock or a list", () => {
    expect(parseShelf({ ...fixture, generated_at: "yesterday" })).toEqual({ ok: false, error: "no generated_at" });
    expect(parseShelf({ ...fixture, strategies: {} })).toEqual({ ok: false, error: "no strategies[]" });
    expect(parseShelf(null).ok).toBe(false);
    expect(parseShelf([]).ok).toBe(false);
  });

  it("drops a broken entry and a duplicate id, keeps the rest", () => {
    const [a, b] = fixture.strategies;
    const r = parseShelf({ ...fixture, strategies: [a, { ...b, manager_type: "degen" }, { ...a }, { id: "x" }, "nope"] });
    expect(r.ok && r.shelf.strategies.map((s) => s.id)).toEqual([a.id]);
  });

  it("keeps a strategy whose paper has not started", () => {
    const r = parseShelf({ ...fixture, strategies: [{ ...fixture.strategies[0], paper: null }] });
    expect(r.ok && r.shelf.strategies[0].paper).toBeNull();
  });
});

describe("parseCatalog — what the factory publishes", () => {
  const SITE = "https://uniswapv4-lp-strategies-bff4ee.gitlab.io/";
  const live = () => {
    const r = parseCatalog(catalog, `${SITE}catalog.json`);
    if (!r.ok) throw new Error(r.error);
    return r.shelf;
  };
  const arb = () => live().strategies.find((s) => s.chain_id === 42161)!;

  it("reads every active release with its live paper metrics", () => {
    const shelf = live();
    expect(shelf.strategies).toHaveLength(7);
    expect(shelf.generatedAt).toBe(Date.parse("2026-11-04T11:53:47.201Z"));
    expect(shelf.catalogUrl).toBe(SITE);
    const s = arb();
    expect(s).toMatchObject({
      id: "think-tank/eth-usdc-fee500-wide-recenter--eth-usdc-fee-500-ts-10",
      pair: "ETH/USDC",
      fee: 500,
      manager_type: "volatile",
      stage: { name: "paper", days: 4.166, horizon_days: 30 },
    });
    expect(s.paper).toMatchObject({ return_pct: 1.7461, in_range: true, price_lower: 2028.44, price_upper: 2480, verdict: "hold" });
    expect(s.paper!.fee_apr_pct).toBeCloseTo((s.paper!.fees_pct! * 365) / 4.166, 6);
    expect(s.backtest).toMatchObject({ horizon: "30d", holdout_days: 45, capital_usd: 100 });
    expect(s.pools[0].pool_id).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("links the dashboard card and the files stages 2 and 4 need", () => {
    const s = arb();
    expect(s.links.card).toBe(`${SITE}eth-usdc-fee500-wide-recenter--eth-usdc-fee-500-ts-10.html`);
    expect(s.links.manager_template).toBe(
      "https://gitlab.com/ai-solutions-pipelines/uniswapv4-lp-strategies/-/raw/main/strategies/eth-usdc-fee500-wide-recenter/eth-usdc-fee-500-ts-10/manager.json",
    );
    expect(s.links.agent_strategy).toMatch(/\/envelop\/strategy\.json$/);
    expect(s.links.agent_strategy_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("leaves archived releases and foreign majors off the shelf", () => {
    const [a, b, c] = catalog.releases;
    const r = parseCatalog({ ...catalog, releases: [a, { ...b, status: "archived" }, { ...c, schema: "think-tank.release/2" }, null] });
    expect(r.ok && r.shelf.strategies.map((s) => s.id)).toEqual([a.envelop.id]);
    expect(releaseMajor("think-tank.release/1.4")).toBe(1);
    expect(releaseMajor("think-tank.shelf/1")).toBeNull();
  });

  it("reads archived releases on request, marked, the latest per id (task_266)", () => {
    const [a, b] = catalog.releases;
    const note = { at: "2026-11-12T13:23:47Z", reason: "breached", detail: "NAV drawdown 10.233% exceeded the 10.0% limit" };
    const older = { ...b, status: "archived", released_at: "2026-10-01T00:00:00Z", archived: note };
    const newer = { ...b, status: "archived", released_at: "2026-10-28T07:59:17Z", version: "1.0.1", archived: note };
    const got = parseArchived({ ...catalog, releases: [a, older, newer, { ...a, status: "draft" }, null] }, `${SITE}catalog.json`);
    expect(got.map((s) => s.id)).toEqual([b.envelop.id]);
    expect(got[0]).toMatchObject({ version: "1.0.1", archived: note });
    expect(got[0].links.manager_template).toMatch(/\/manager\.json$/);
    expect(parseArchived("x")).toEqual([]);
    // Never on the shelf itself.
    const shelf = parseCatalog({ ...catalog, releases: [newer] });
    expect(shelf.ok && shelf.shelf.strategies).toEqual([]);
  });

  it("counts days from the stage start when paper has no metrics yet", () => {
    const [a] = catalog.releases;
    const r = parseCatalog({ ...catalog, releases: [{ ...a, paper: null }] });
    const s = r.ok ? r.shelf.strategies[0] : null;
    expect(s?.paper).toBeNull();
    expect(s?.stage.days).toBeCloseTo((Date.parse(catalog.generated_at) - Date.parse(a.stage.since)) / 86_400_000, 6);
  });

  it("refuses a catalogue without a clock or a list", () => {
    expect(parseCatalog({ releases: [] })).toEqual({ ok: false, error: "no generated_at" });
    expect(parseCatalog({ generated_at: catalog.generated_at })).toEqual({ ok: false, error: "no releases[]" });
    expect(parseCatalog("x").ok).toBe(false);
  });

  it("computes Fee APR as the dashboard does, and none without days", () => {
    expect(paperFeeApr(0.33, 4)).toBeCloseTo(30.1125);
    expect(paperFeeApr(0.33, 0)).toBeNull();
    expect(paperFeeApr(null, 4)).toBeNull();
  });

  it("puts every network on the row while every run is still early, highest paper Fee APR first", () => {
    const all = live().strategies;
    expect(all.every(isEarly)).toBe(true);
    const row = pickFeatured(all, 4);
    expect(new Set(row.map((s) => s.chain_id))).toEqual(new Set(all.filter(isFeaturable).map((s) => s.chain_id)));
    expect(row).toHaveLength(Math.min(4, all.filter(isFeaturable).length));
    expect([...row].sort(compareStrategies)).toEqual(row);
  });

  it("keeps each pool's token addresses for the real logos", () => {
    const base = live().strategies.find((s) => s.chain_id === 8453 && s.pair === "ETH/USDC")!;
    expect(base.pools[0].tokens).toEqual([
      { symbol: "ETH", address: "0x0000000000000000000000000000000000000000" },
      { symbol: "USDC", address: expect.stringMatching(/^0x833589fcd6edb6e08f4c7c32d4f71b54bda02913$/i) },
    ]);
  });

  it("tells the two feed shapes apart", () => {
    expect(parseFeed(catalog).ok && parseFeed(catalog)).toMatchObject({ shelf: { schema: "think-tank.catalog" } });
    expect(parseFeed(fixture)).toMatchObject({ ok: true, shelf: { schema: "think-tank.shelf/1" } });
  });
});

describe("freshness", () => {
  it("ok up to 2 h, stale up to 24 h, hidden after", () => {
    expect(shelfFreshness(GEN, GEN + 2 * H)).toBe("ok");
    expect(shelfFreshness(GEN, GEN + 2 * H + 1)).toBe("stale");
    expect(shelfFreshness(GEN, GEN + 24 * H)).toBe("stale");
    expect(shelfFreshness(GEN, GEN + 24 * H + 1)).toBe("hidden");
  });

  it("treats a clock slightly ahead as fresh", () => {
    expect(shelfFreshness(GEN + 60_000, GEN)).toBe("ok");
    expect(shelfAgeHours(GEN + 60_000, GEN)).toBe(0);
    expect(shelfAgeHours(GEN, GEN + 5.9 * H)).toBe(5);
  });
});

describe("pickFeatured", () => {
  it("gives every network a slot, then fills the row with runs past day 7 before early ones (task_251)", () => {
    const st = (days: number) => ({ name: "paper", days }) as ShelfStrategy["stage"];
    const pp = (apr: number) => ({ ...parsed().strategies[0].paper!, verdict: "continue", fee_apr_pct: apr });
    const base1 = strategy({ id: "base-mature-1", chain_id: 8453, stage: st(12), paper: pp(30) });
    const base2 = strategy({ id: "base-mature-2", chain_id: 8453, stage: st(9), paper: pp(20) });
    const baseEarly = strategy({ id: "base-early", chain_id: 8453, stage: st(2), paper: pp(150) });
    const uni = strategy({ id: "uni-mature", chain_id: 130, stage: st(13), paper: pp(10) });
    const ethEarly = strategy({ id: "eth-early", chain_id: 1, stage: st(3), paper: pp(90) });
    const ethEarly2 = strategy({ id: "eth-early-2", chain_id: 1, stage: st(1), paper: pp(60) });
    const ids = pickFeatured([ethEarly2, baseEarly, uni, base2, ethEarly, base1]).map((s) => s.id);
    // Ethereum has only early runs and still gets its slot; the free one goes to Base's second mature run,
    // not to the early runs with the bigger APR.
    expect(ids).toEqual(["base-mature-1", "base-mature-2", "uni-mature", "eth-early"]);
  });

  it("keeps the best network leads when there are more networks than slots", () => {
    const st = { name: "paper", days: 10 } as ShelfStrategy["stage"];
    const pp = (apr: number) => ({ ...parsed().strategies[0].paper!, verdict: "continue", fee_apr_pct: apr });
    const xs = [1, 10, 130, 8453, 42161].map((c, i) => strategy({ id: `c${c}`, chain_id: c, stage: st, paper: pp(10 * (i + 1)) }));
    expect(pickFeatured(xs, 3).map((s) => s.id)).toEqual(["c42161", "c8453", "c130"]);
  });

  it("falls back to early runs while fewer than two are past day 7, mature first", () => {
    // Arbitrum is the only one past day 7: alone it is no row, so the early ones fill it, after it.
    const ids = pickFeatured(parsed().strategies, 3).map((s) => s.chain_id + ":" + s.paper?.fee_apr_pct);
    expect(ids[0]).toBe("42161:29.2");
    expect(ids).toHaveLength(3);
    expect(pickFeatured(parsed().strategies, 99).slice(1).every(isEarly)).toBe(true);
  });

  it("puts the furthest stage first, then paper Fee APR", () => {
    const ids = pickFeatured(aged(parsed().strategies), 3).map((s) => s.chain_id + ":" + s.paper?.fee_apr_pct);
    // The Base 41.7 % one is `stop` and never shows.
    expect(ids).toEqual(["8453:36.8", "42161:29.2", "130:21.4"]);
  });

  it("never features a paper strategy the factory says to stop", () => {
    const all = pickFeatured(aged(parsed().strategies), 99);
    expect(all).toHaveLength(6);
    expect(all.some((s) => s.paper?.verdict === "stop")).toBe(false);
  });

  it("ranks small/full above paper and ignores stages that are not on the shelf", () => {
    const paper = strategy({ id: "p", stage: { name: "paper", days: 20 } as ShelfStrategy["stage"] });
    const full = strategy({ id: "f", stage: { name: "full", days: 1 } as ShelfStrategy["stage"], paper: null });
    const backtest = strategy({ id: "b", stage: { name: "backtest", days: 0 } as ShelfStrategy["stage"] });
    expect(pickFeatured([paper, backtest, full]).map((s) => s.id)).toEqual(["f", "p"]);
  });

  it("breaks an APR tie with the backtest return", () => {
    const stage = { name: "paper", days: 10 } as ShelfStrategy["stage"];
    const base = parsed().strategies[0];
    const a = strategy({ id: "a", stage, backtest: { ...base.backtest!, return_pct: 1 } });
    const b = strategy({ id: "b", stage, backtest: { ...base.backtest!, return_pct: 3 } });
    expect([a, b].sort(compareStrategies).map((s) => s.id)).toEqual(["b", "a"]);
  });

  it("shows even a single strategy, and nothing only when none qualifies", () => {
    const [one] = aged(parsed().strategies.filter((s) => s.paper?.verdict !== "stop"));
    const stopped = strategy({ id: "s", paper: { ...one.paper!, verdict: "stop" } });
    expect(pickFeatured([one]).map((s) => s.id)).toEqual([one.id]);
    expect(pickFeatured([one, stopped]).map((s) => s.id)).toEqual([one.id]);
    expect(pickFeatured([stopped])).toEqual([]);
    expect(pickFeatured([])).toEqual([]);
  });

  it("calls paper Fee APR early before day 7", () => {
    expect(isEarly(strategy({ id: "e", stage: { name: "paper", days: 6.9 } as ShelfStrategy["stage"] }))).toBe(true);
    expect(isEarly(strategy({ id: "n", stage: { name: "paper", days: 7 } as ShelfStrategy["stage"] }))).toBe(false);
    expect(isEarly(strategy({ id: "s", stage: { name: "small", days: 1 } as ShelfStrategy["stage"] }))).toBe(false);
  });
});

describe("getShelf", () => {
  it("serves a fresh feed and asks the configured URL", async () => {
    const fetchImpl = respond(fixture);
    const r = await getShelf({ fetchImpl, now: GEN + H, env: {} });
    expect(r.fresh).toBe("ok");
    expect(r.strategies).toHaveLength(7);
    expect(r.generatedAt).toBe(GEN);
    expect((fetchImpl.mock.calls[0] as unknown[])[0]).toBe(THINK_TANK_SHELF_URL_DEFAULT);
  });

  it("takes THINK_TANK_SHELF_URL over the default", async () => {
    expect(thinkTankShelfUrl({ THINK_TANK_SHELF_URL: "http://local/shelf.json" })).toBe("http://local/shelf.json");
    const fetchImpl = respond(fixture);
    await getShelf({ fetchImpl, now: GEN, env: { THINK_TANK_SHELF_URL: "http://local/shelf.json" } });
    expect((fetchImpl.mock.calls[0] as unknown[])[0]).toBe("http://local/shelf.json");
  });

  it("marks an old feed stale, and hides one over a day old", async () => {
    expect((await getShelf({ fetchImpl: respond(fixture), now: GEN + 5 * H, env: {} })).fresh).toBe("stale");
    const old = await getShelf({ fetchImpl: respond(fixture), now: GEN + 25 * H, env: {} });
    expect(old.fresh).toBe("hidden");
  });

  it("hides the shelf when there has never been a feed", async () => {
    const r = await getShelf({ fetchImpl: respond("not found", 404), now: GEN, env: {} });
    expect(r).toMatchObject({ strategies: [], generatedAt: null, fresh: "hidden", error: "HTTP 404" });
    const thrown = await getShelf({ fetchImpl: vi.fn(async () => Promise.reject(new TypeError("boom"))), now: GEN, env: {} });
    expect(thrown).toMatchObject({ fresh: "hidden", error: "TypeError" });
  });

  it("hides a feed of an unknown major schema", async () => {
    const r = await getShelf({ fetchImpl: respond({ ...fixture, schema: "think-tank.shelf/2" }), now: GEN, env: {} });
    expect(r.fresh).toBe("hidden");
    expect(r.strategies).toEqual([]);
  });

  it("falls back to the last good answer, judged on its own clock", async () => {
    await getShelf({ fetchImpl: respond(fixture), now: GEN, env: {} });
    const down = await getShelf({ fetchImpl: respond("bad gateway", 502), now: GEN + 3 * H, env: {} });
    expect(down).toMatchObject({ fresh: "stale", generatedAt: GEN, error: "HTTP 502" });
    expect(down.strategies).toHaveLength(7);
    const gone = await getShelf({ fetchImpl: respond("bad gateway", 502), now: GEN + 30 * H, env: {} });
    expect(gone.fresh).toBe("hidden");
  });

  it("reads the fixture, stamped now, in the visual suite's build", async () => {
    vi.stubEnv("NEXT_PUBLIC_E2E", "1");
    try {
      const fetchImpl = vi.fn();
      const r = await getShelf({ fetchImpl, now: GEN + 100 * H });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(r).toMatchObject({ fresh: "ok", generatedAt: GEN + 100 * H });
      expect(r.strategies.map((s) => s.id)).toEqual(catalog.releases.map((x) => x.envelop.id));
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

// The factory's real shelf.json of 2026-11-04 14:07Z — the default source since that day. Same
// strategies and figures as the catalogue it is built from, plus the backtest's window stats.
describe("the published shelf.json", () => {
  const r = parseFeed(liveShelf, THINK_TANK_SHELF_URL_DEFAULT);
  const shelf = () => {
    if (!r.ok) throw new Error(r.error);
    return r.shelf;
  };

  it("is the default source and parses whole", () => {
    expect(THINK_TANK_SHELF_URL_DEFAULT).toMatch(/\/shelf\.json$/);
    expect(shelf()).toMatchObject({ schema: "think-tank.shelf/1", catalogUrl: "https://uniswapv4-lp-strategies-bff4ee.gitlab.io/" });
    expect(shelf().strategies).toHaveLength(7);
  });

  it("carries token addresses, links and the backtest's window stats", () => {
    const btc = shelf().strategies.find((s) => s.id === "think-tank/btc-volatility-range-3sigma--wbtc-usdc-3000-ethereum")!;
    expect(btc.pools[0].tokens.map((t) => t.symbol)).toEqual(["WBTC", "USDC"]);
    expect(btc.links.manager_template).toBeTruthy();
    expect(btc.backtest).toMatchObject({ beats_hodl_share: 1, holdout_days: 45 });
    expect(btc.backtest?.worst_drawdown_pct).toBeCloseTo(1.7986);
  });

  it("fills the row of four with every network on it, today and once a week has passed", () => {
    for (const xs of [shelf().strategies, aged(shelf().strategies)]) {
      const row = pickFeatured(xs);
      expect(row).toHaveLength(4);
      expect(new Set(row.map((s) => s.chain_id))).toEqual(new Set(xs.filter(isFeaturable).map((s) => s.chain_id)));
    }
  });
});
