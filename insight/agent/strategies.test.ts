import { describe, expect, it } from "vitest";
import { hashStrategy } from "../watch/strategies.js";
import { AgentInputError } from "./errors.js";
import { BASE_STRATEGY, fakeFetch, shelfFixture, shelfRoutes } from "./fixtures.js";
import { getStrategy, listStrategies } from "./strategies.js";

/** task_249: list_strategies / get_strategy over the app's real shelf and template fixtures. */

const enc = new TextEncoder();
const RULES = enc.encode(JSON.stringify({ id: BASE_STRATEGY, actions: ["notify"], signals: {} }));
const MD = enc.encode("# Static range\n\nNever recenters.\n");

function setup(opts: { sha?: string } = {}) {
  const shelf = shelfFixture();
  const s = shelf.strategies.find((x) => x.id === BASE_STRATEGY)!;
  s.links.agent_strategy_sha256 = opts.sha ?? hashStrategy(RULES, MD);
  const routes = shelfRoutes(shelf);
  routes[s.links.agent_strategy] = RULES;
  routes[s.links.agent_strategy.replace(/strategy\.json$/, "STRATEGY.md")] = MD;
  const now = Date.parse(shelf.generated_at);
  return { ...fakeFetch(routes), now };
}

describe("list_strategies", () => {
  it("lists the shelf with what an agent needs to choose", async () => {
    const { fetch, now } = setup();
    const r = await listStrategies({ fetchImpl: fetch, now, publicBase: "https://unisafe.envelop.is" });
    expect(r.fresh).toBe("ok");
    expect(r.strategies.length).toBe(7);
    const s = r.strategies.find((x) => x.id === BASE_STRATEGY)!;
    expect(s).toMatchObject({
      slug: "static-range-no-recenter--eth-usdc-3000-base",
      chainId: 8453,
      product: "volatile",
      blocked: null,
      links: { app: "https://unisafe.envelop.is/strategies/static-range-no-recenter--eth-usdc-3000-base" },
    });
    expect(s.pools[0].poolId).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("says why a strategy may not be started", async () => {
    const { fetch, now } = setup();
    const r = await listStrategies({ fetchImpl: fetch, now: Date.parse("2028-01-01T00:00:00Z"), publicBase: "https://x" });
    expect(r.strategies.every((s) => s.blocked && /expired/.test(s.blocked))).toBe(true);
    void now;
  });
});

describe("get_strategy", () => {
  it("returns the rules only when they hash to the shelf's sha256", async () => {
    const { fetch, now } = setup();
    const r = await getStrategy("static-range-no-recenter--eth-usdc-3000-base", { fetchImpl: fetch, now, publicBase: "https://x" });
    expect(r.rules.ok).toBe(true);
    if (r.rules.ok) {
      expect(r.rules.sha256).toBe(hashStrategy(RULES, MD));
      expect(r.rules.strategyMd).toContain("Never recenters");
    }
    expect(r.actions).toEqual(["notify"]);
    expect(r.template).toMatchObject({ ok: true, chainId: 8453, product: "volatile" });
    expect(r.next.join(" ")).toContain("prepare_create_manager");
  });

  it("refuses rules that do not hash to the shelf's sha256, and returns none of their content", async () => {
    const { fetch, now } = setup({ sha: "0".repeat(64) });
    const r = await getStrategy(BASE_STRATEGY, { fetchImpl: fetch, now, publicBase: "https://x" });
    expect(r.rules.ok).toBe(false);
    if (!r.rules.ok) expect(r.rules.reason).toMatch(/hash to .* the shelf says 0{64}/);
    expect(JSON.stringify(r)).not.toContain("Never recenters");
    expect(r.actions).toBeNull();
  });

  it("says so when the rules do not load", async () => {
    const { fetch, now } = setup();
    const shelf = shelfFixture();
    const routes = shelfRoutes(shelf); // no strategy.json route
    const r = await getStrategy(BASE_STRATEGY, { fetchImpl: fakeFetch(routes).fetch, now, publicBase: "https://x" });
    expect(r.rules).toMatchObject({ ok: false });
    void fetch;
  });

  it("is a 404 for a strategy not on the shelf", async () => {
    const { fetch, now } = setup();
    const e = await getStrategy("think-tank/nope", { fetchImpl: fetch, now, publicBase: "https://x" }).catch((x) => x);
    expect(e).toBeInstanceOf(AgentInputError);
    expect((e as AgentInputError).status).toBe(404);
  });
});
